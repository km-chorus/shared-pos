import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, ShopSettingsDto } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/** Shop settings channels: read and save. The API validates every field; this only checks the shape and size. */
export const SETTINGS_CHANNELS = ['settings:get', 'settings:save'] as const;

const MAX_BODY_CHARS = 480_000;
const body = z.object({ business: z.record(z.string().max(40), z.unknown()), app: z.record(z.string().max(40), z.unknown()) }).strict()
  .refine((value) => JSON.stringify(value).length <= MAX_BODY_CHARS, 'Too large');

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

export function registerSettingsIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const call = async <T>(path: string, init: { method?: 'GET' | 'PUT'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  ipc.handle('settings:get', async (event: IpcMainInvokeEvent) => (isTrustedSender(event) ? call<ShopSettingsDto>('/settings') : refused()));
  ipc.handle('settings:save', async (event: IpcMainInvokeEvent, input: unknown) => {
    if (!isTrustedSender(event)) return refused();
    const parsed = body.safeParse(input);
    return parsed.success ? call<ShopSettingsDto>('/settings', { method: 'PUT', body: parsed.data }) : refused();
  });
}
