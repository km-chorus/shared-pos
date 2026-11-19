import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type {
  AdjustResult, ApiFailure, ApiResponse, BatchDetailsResult, BatchListResult, BatchMovementsResult, BatchSettingsDto, BatchSummaryDto, ExpiryReportDto, FefoPlanDto, ProductBatchesDto,
} from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * Batch and expiry channels: one fixed channel per API route, sender-checked, arguments shape-checked
 * here and fully validated by the API. Batch quantities never change through an edit: only through
 * the batch adjustment (a stock movement), and new batches only through receiving.
 */
export const BATCH_CHANNELS = [
  'batches:list', 'batches:summary', 'batches:expiry', 'batches:get', 'batches:movements', 'batches:product',
  'batches:create', 'batches:update', 'batches:adjust', 'batches:allocate', 'batches:settings', 'batches:save-settings',
] as const;

const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const scalar = z.union([z.string().max(300), z.number().finite(), z.boolean(), z.null()]);
const params = z.record(z.string().max(40), z.union([z.string().max(200), z.number().finite(), z.boolean()]).optional()).refine((value) => Object.keys(value).length <= 16);
const flat = z.record(z.string().max(40), scalar).refine((value) => Object.keys(value).length <= 20);
const settingsBody = z.object({ warningDays: z.array(z.number().int()).min(1).max(4) }).strict();

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

function queryString(values: Record<string, string | number | boolean | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') query.set(key, String(value));
  return query.size > 0 ? `?${query}` : '';
}

export function registerBatchIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  const call = async <T>(path: string, init: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  const handle = (channel: (typeof BATCH_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown>>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };
  const byId = <T>(build: (id: string) => string) => async (id: unknown, input?: unknown) => {
    const parsed = uuid.safeParse(id);
    if (!parsed.success) return refused();
    const query = params.safeParse(input ?? {});
    return query.success ? call<T>(`${build(parsed.data)}${queryString(query.data)}`) : refused();
  };

  handle('batches:list', async (input) => {
    const parsed = params.safeParse(input ?? {});
    return parsed.success ? call<BatchListResult>(`/batches${queryString(parsed.data)}`) : refused();
  });
  handle('batches:summary', async () => call<BatchSummaryDto>('/batches/summary'));
  handle('batches:expiry', async () => call<ExpiryReportDto>('/batches/expiry'));
  handle('batches:settings', async () => call<BatchSettingsDto>('/batches/settings'));
  handle('batches:get', byId<BatchDetailsResult>((id) => `/batches/${id}`));
  handle('batches:movements', byId<BatchMovementsResult>((id) => `/batches/${id}/movements`));
  handle('batches:product', byId<ProductBatchesDto>((id) => `/batches/products/${id}`));

  handle('batches:create', async (body) => {
    const parsed = flat.safeParse(body);
    return parsed.success ? call<BatchDetailsResult>('/batches', { method: 'POST', body: parsed.data }) : refused();
  });
  handle('batches:update', async (id, body) => {
    const target = uuid.safeParse(id);
    const parsed = flat.safeParse(body);
    return target.success && parsed.success ? call<BatchDetailsResult>(`/batches/${target.data}`, { method: 'PUT', body: parsed.data }) : refused();
  });
  handle('batches:adjust', async (id, body) => {
    const target = uuid.safeParse(id);
    const parsed = flat.safeParse(body);
    return target.success && parsed.success ? call<AdjustResult>(`/batches/${target.data}/adjustments`, { method: 'POST', body: parsed.data }) : refused();
  });
  handle('batches:allocate', async (body) => {
    const parsed = z.object({ productId: uuid, quantity: z.number().int().min(1).max(1_000_000) }).strict().safeParse(body);
    return parsed.success ? call<FefoPlanDto>('/batches/allocate', { method: 'POST', body: parsed.data }) : refused();
  });
  handle('batches:save-settings', async (body) => {
    const parsed = settingsBody.safeParse(body);
    return parsed.success ? call<BatchSettingsDto>('/batches/settings', { method: 'PUT', body: parsed.data }) : refused();
  });
}
