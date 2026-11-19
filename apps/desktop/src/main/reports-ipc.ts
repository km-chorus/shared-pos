import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';

/**
 * Report and dashboard channels: read-only, one fixed channel per API route. The page sends filters only;
 * every figure is worked out by the API from the database.
 */
export const REPORT_CHANNELS = [
  'reports:sales', 'reports:transactions', 'reports:products', 'reports:payments', 'reports:financial', 'reports:inventory',
  'reports:movements', 'reports:expiry', 'reports:performance', 'dashboard:summary', 'dashboard:overview', 'dashboard:top-products',
] as const;

const ROUTES: Record<(typeof REPORT_CHANNELS)[number], string> = {
  'reports:sales': '/reports/sales',
  'reports:transactions': '/reports/sales/transactions',
  'reports:products': '/reports/sales/products',
  'reports:payments': '/reports/sales/payments',
  'reports:financial': '/reports/financial',
  'reports:inventory': '/reports/inventory',
  'reports:movements': '/reports/inventory/movements',
  'reports:expiry': '/reports/inventory/expiry',
  'reports:performance': '/reports/products/performance',
  'dashboard:summary': '/dashboard/summary',
  'dashboard:overview': '/dashboard/sales-overview',
  'dashboard:top-products': '/dashboard/top-products',
};

const params = z.record(z.string().max(40), z.union([z.string().max(100), z.number().finite()]).optional()).refine((value) => Object.keys(value).length <= 12);
const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

function queryString(values: Record<string, string | number | undefined>): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(values)) if (value !== undefined && value !== '') query.set(key, String(value));
  return query.size > 0 ? `?${query}` : '';
}

export function registerReportsIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean): void {
  for (const channel of REPORT_CHANNELS) {
    ipc.handle(channel, async (event, input: unknown): Promise<ApiResponse<unknown>> => {
      if (!isTrustedSender(event)) return refused();
      const parsed = params.safeParse(input ?? {});
      if (!parsed.success) return refused();
      if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
      const result = await api.request(`${ROUTES[channel]}${queryString(parsed.data)}`, { withSession: true });
      if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
      return result;
    });
  }
}
