import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, ProductDto, ProductListResult } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * Product channels for the renderer. Like the auth channels, each is fixed and maps to one API route;
 * there is no way for the page to choose a URL, a method or a database. Main checks the sender and the
 * shape of the arguments, adds the owner's session (held only here), and the API applies the real rules.
 */
export const PRODUCT_CHANNELS = ['products:list', 'products:get', 'products:create', 'products:update', 'products:set-status'] as const;

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
const listParams = z.record(z.string().max(40), scalar.optional()).refine((value) => Object.keys(value).length <= 12);
/** A product body: a plain object of plain values, small enough to be a product. The API checks every field. */
const body = z
  .record(z.string().max(40), z.union([scalar, z.null(), z.object({ amount: z.union([z.string().max(20), z.number().finite()]), unit: z.string().max(4) }).strict()]))
  .refine((value) => Object.keys(value).length <= 60 && JSON.stringify(value).length <= 32_000);
const status = z.enum(['active', 'inactive']);

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

export function registerProductIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  // An ended session (idle, expired, revoked) means the token is useless: forget it.
  const call = async <T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };

  const handle = (channel: (typeof PRODUCT_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown>>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };

  handle('products:list', async (params) => {
    const parsed = listParams.safeParse(params ?? {});
    if (!parsed.success) return refused();
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.data)) if (value !== undefined && value !== '') query.set(key, String(value));
    return call<ProductListResult>(`/products${query.size > 0 ? `?${query}` : ''}`);
  });

  handle('products:get', async (productId) => {
    const parsed = id.safeParse(productId);
    return parsed.success ? call<ProductDto>(`/products/${parsed.data}`) : refused();
  });

  handle('products:create', async (input) => {
    const parsed = body.safeParse(input);
    return parsed.success ? call<ProductDto>('/products', { method: 'POST', body: parsed.data }) : refused();
  });

  handle('products:update', async (productId, changes) => {
    const parsedId = id.safeParse(productId);
    const parsedBody = body.safeParse(changes);
    return parsedId.success && parsedBody.success ? call<ProductDto>(`/products/${parsedId.data}`, { method: 'PATCH', body: parsedBody.data }) : refused();
  });

  handle('products:set-status', async (productId, next) => {
    const parsedId = id.safeParse(productId);
    const parsedStatus = status.safeParse(next);
    return parsedId.success && parsedStatus.success ? call<ProductDto>(`/products/${parsedId.data}/status`, { method: 'PATCH', body: { status: parsedStatus.data } }) : refused();
  });
}
