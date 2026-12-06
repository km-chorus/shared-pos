import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, StaffAccountDto } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * Staff accounts (Settings › Staff accounts): the owner lists, adds, renames, disables or enables attendants and
 * sets a new password for one who forgot theirs. The API allows all of this to the owner only; main checks the
 * sender and the shape of the arguments, and never sees or keeps a password beyond passing it on.
 */
export const STAFF_CHANNELS = ['staff:list', 'staff:create', 'staff:update', 'staff:reset-password'] as const;

const text = (max: number) => z.string().max(max);
const id = z.string().uuid();
const createInput = z.object({ username: text(64), displayName: text(120), password: text(128) }).strict();
const updateInput = z.object({ id, changes: z.object({ displayName: text(120).optional(), status: z.enum(['active', 'disabled']).optional() }).strict() }).strict();
const resetInput = z.object({ id, password: text(128) }).strict();

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

export function registerStaffIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const call = async <T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  const handle = (channel: (typeof STAFF_CHANNELS)[number], handler: (input: unknown) => Promise<ApiResponse<unknown>>) => {
    ipc.handle(channel, async (event: IpcMainInvokeEvent, input: unknown) => (isTrustedSender(event) ? handler(input) : refused()));
  };
  handle('staff:list', () => call<StaffAccountDto[]>('/staff'));
  handle('staff:create', async (input) => {
    const parsed = createInput.safeParse(input);
    return parsed.success ? call<StaffAccountDto>('/staff', { method: 'POST', body: parsed.data }) : refused();
  });
  handle('staff:update', async (input) => {
    const parsed = updateInput.safeParse(input);
    return parsed.success ? call<StaffAccountDto>(`/staff/${parsed.data.id}`, { method: 'PATCH', body: parsed.data.changes }) : refused();
  });
  handle('staff:reset-password', async (input) => {
    const parsed = resetInput.safeParse(input);
    return parsed.success ? call<StaffAccountDto>(`/staff/${parsed.data.id}/password`, { method: 'POST', body: { password: parsed.data.password } }) : refused();
  });
}
