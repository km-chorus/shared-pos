import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { AdjustResult, ApiFailure, ApiResponse, BatchDto, InventoryOverview, MovementDto, PageMeta, ProductStockDto, ReceiveResult } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * Inventory channels for the renderer: one fixed channel per API route, sender-checked, arguments
 * shape-checked here and fully validated by the API. Stock can only change through receive and adjust;
 * the page never sends a balance, a movement or an id it made up for anything but the target it picked.
 */
export const INVENTORY_CHANNELS = ['inventory:overview', 'inventory:product', 'inventory:movements', 'inventory:movement', 'inventory:batches', 'inventory:receive', 'inventory:adjust'] as const;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const scalar = z.union([z.string().max(300), z.number().finite(), z.boolean(), z.null()]);
const params = z.record(z.string().max(40), z.union([z.string().max(200), z.number().finite()]).optional()).refine((value) => Object.keys(value).length <= 12);
const flat = z.record(z.string().max(40), scalar).refine((value) => Object.keys(value).length <= 20);
const receiveBody = z
  .object({ lines: z.array(flat).min(1).max(100) })
  .catchall(scalar)
  .refine((value) => Object.keys(value).length <= 10 && JSON.stringify(value).length <= 64_000);

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

function queryString(values: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') query.set(key, String(value));
  return query.size > 0 ? `?${query}` : '';
}

export function registerInventoryIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const call = async <T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  const handle = (channel: (typeof INVENTORY_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown>>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };
  const withParams = <T>(path: string) => async (input: unknown) => {
    const parsed = params.safeParse(input ?? {});
    return parsed.success ? call<T>(`${path}${queryString(parsed.data)}`) : refused();
  };

  handle('inventory:overview', withParams<InventoryOverview>('/inventory'));
  handle('inventory:movements', withParams<{ items: MovementDto[]; meta: PageMeta }>('/inventory/movements'));
  handle('inventory:batches', withParams<{ items: BatchDto[]; meta: PageMeta }>('/inventory/batches'));

  handle('inventory:product', async (productId) => {
    const parsed = uuid.safeParse(productId);
    return parsed.success ? call<ProductStockDto>(`/inventory/products/${parsed.data}`) : refused();
  });
  handle('inventory:movement', async (id) => {
    const parsed = uuid.safeParse(id);
    return parsed.success ? call<MovementDto>(`/inventory/movements/${parsed.data}`) : refused();
  });
  handle('inventory:receive', async (body) => {
    const parsed = receiveBody.safeParse(body);
    return parsed.success ? call<ReceiveResult>('/inventory/receive', { method: 'POST', body: parsed.data }) : refused();
  });
  handle('inventory:adjust', async (body) => {
    const parsed = flat.safeParse(body);
    return parsed.success ? call<AdjustResult>('/inventory/adjustments', { method: 'POST', body: parsed.data }) : refused();
  });
}
