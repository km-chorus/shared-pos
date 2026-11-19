import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, CompleteSaleResult, SaleDto, SaleListResult } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * Sales channels: complete a sale, list sales, read one. The page sends what is sold and how it was paid;
 * prices, costs, batches, receipt numbers and the cashier are worked out by the API.
 */
export const SALES_CHANNELS = ['sales:complete', 'sales:list', 'sales:get'] as const;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const params = z.record(z.string().max(40), z.union([z.string().max(200), z.number().finite()]).optional()).refine((value) => Object.keys(value).length <= 12);
const saleBody = z
  .object({
    clientRequestId: uuid,
    lines: z.array(z.object({ productId: uuid, quantity: z.number().int().min(1).max(100_000) }).strict()).min(1).max(100),
    payment: z.record(z.string().max(30), z.union([z.string().max(64), z.boolean(), z.null()])).refine((value) => Object.keys(value).length <= 4),
    expectedTotal: z.string().max(20),
  })
  .strict();

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

function queryString(values: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') query.set(key, String(value));
  return query.size > 0 ? `?${query}` : '';
}

export function registerSalesIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const call = async <T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  const handle = (channel: (typeof SALES_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown>>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };

  handle('sales:complete', async (body) => {
    const parsed = saleBody.safeParse(body);
    return parsed.success ? call<CompleteSaleResult>('/sales', { method: 'POST', body: parsed.data }) : refused();
  });
  handle('sales:list', async (input) => {
    const parsed = params.safeParse(input ?? {});
    return parsed.success ? call<SaleListResult>(`/sales${queryString(parsed.data)}`) : refused();
  });
  handle('sales:get', async (id) => {
    const parsed = uuid.safeParse(id);
    return parsed.success ? call<SaleDto>(`/sales/${parsed.data}`) : refused();
  });
}
