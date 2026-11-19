import type { AdjustResult, ApiFailure, BatchDetailDto, BatchDetailsResult, BatchListResult, BatchMovementsResult, BatchSettingsDto, BatchSummaryDto, ExpiryReportDto, ExpiryState, FefoPlanDto, ProductBatchesDto } from '@pos/shared-types';
import type { BatchOverview, BatchRow, BatchSortKey, ExpiryStatus } from '../inventory/batches.js';
import type { Product } from '../inventory/types.js';
import { batchFromDto } from './inventoryApi.js';
import type { ApiResult } from './productsApi.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's batch API: typed calls through window.pos.batches, and the mapping from the service's
 * results to the screens' existing row types. Expiry status, days remaining, warning bands and the FEFO
 * order all come from the service, worked out for the business date, never from this computer's clock.
 */

type Bridge = Window['pos']['batches'];
const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Batches can only be loaded inside the desktop app.' };

async function call<T>(run: (bridge: Bridge) => Promise<{ success: true; data: T } | ApiFailure>): Promise<ApiResult<T>> {
  const bridge = typeof window !== 'undefined' ? window.pos?.batches : undefined;
  if (!bridge) return { ok: false, failure: NO_BRIDGE };
  const result = await run(bridge);
  if (result.success) return { ok: true, data: result.data };
  if (result.code === 'UNAUTHENTICATED') notifySessionEnded();
  return { ok: false, failure: result };
}

export interface BatchListParams {
  search?: string | undefined;
  productId?: string | undefined;
  state?: ExpiryState | undefined;
  status?: 'active' | 'quarantined' | 'recalled' | undefined;
  expiringWithin?: number | undefined;
  includeEmpty?: boolean | undefined;
  dateField?: 'expiry' | 'received' | undefined;
  from?: string | undefined;
  to?: string | undefined;
  sort?: string | undefined;
  direction?: 'asc' | 'desc' | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

export interface BatchEdit {
  version: number;
  reason: string;
  batchNumber?: string;
  manufactureDate?: string | null;
  expiryDate?: string | null;
  sellingPrice?: string | null;
  supplierName?: string | null;
  status?: 'active' | 'quarantined' | 'recalled';
}

const clean = <T extends object>(value: T) => Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined && item !== '')) as Record<string, string | number>;

export const batchesApi = {
  list: (params: BatchListParams) => call<BatchListResult>((bridge) => bridge.list(clean({ ...params, includeEmpty: params.includeEmpty ? 'true' : undefined }))),
  summary: () => call<BatchSummaryDto>((bridge) => bridge.summary()),
  expiry: () => call<ExpiryReportDto>((bridge) => bridge.expiry()),
  get: (id: string) => call<BatchDetailsResult>((bridge) => bridge.get(id)),
  movements: (id: string, page = 1, pageSize = 200) => call<BatchMovementsResult>((bridge) => bridge.movements(id, { page, pageSize })),
  forProduct: (productId: string) => call<ProductBatchesDto>((bridge) => bridge.forProduct(productId)),
  update: (id: string, edit: BatchEdit) => call<BatchDetailsResult>((bridge) => bridge.update(id, Object.fromEntries(Object.entries(edit).filter(([, value]) => value !== undefined)) as Record<string, string | number | null>)),
  adjust: (id: string, body: { adjustmentType: string; direction: 'increase' | 'decrease'; quantity: number; reason: string; date: string }) => call<AdjustResult>((bridge) => bridge.adjust(id, { ...body })),
  allocate: (productId: string, quantity: number) => call<FefoPlanDto>((bridge) => bridge.allocate(productId, quantity)),
  settings: () => call<BatchSettingsDto>((bridge) => bridge.settings()),
  saveSettings: (warningDays: number[]) => call<BatchSettingsDto>((bridge) => bridge.saveSettings(warningDays)),
};

/* ---------- Mapping to the screens' types ---------- */

const STATE_TO_STATUS: Record<ExpiryState, ExpiryStatus> = { expired: 'expired', expiring: 'expiring-soon', 'in-date': 'active', 'no-expiry': 'no-expiry' };
const STATUS_TO_STATE: Record<ExpiryStatus, ExpiryState> = { expired: 'expired', 'expiring-soon': 'expiring', active: 'in-date', 'no-expiry': 'no-expiry' };

export const expiryStatusOf = (state: ExpiryState): ExpiryStatus => STATE_TO_STATUS[state];

/** A service result as a row of the batch table and the alert lists. */
export function rowFromDetail(dto: BatchDetailDto, product: Product | undefined): BatchRow {
  return {
    batch: batchFromDto(dto),
    product,
    status: STATE_TO_STATUS[dto.expiry.state],
    daysToExpiry: dto.expiry.daysRemaining,
    available: dto.sellable,
    productName: dto.product.name,
    productSku: dto.product.sku,
    unit: dto.product.unit,
    unavailable: dto.unavailableReason,
  };
}

/** The summary cards' figures. */
export function overviewFromSummary(summary: BatchSummaryDto): BatchOverview {
  return {
    active: summary.byState['in-date'], expiringSoon: summary.byState.expiring, expired: summary.byState.expired, noExpiry: summary.byState['no-expiry'],
    totalUnits: summary.withStock.units, expiredUnits: summary.expired.units,
  };
}

const SORTS: Record<BatchSortKey, string> = {
  product: 'product', sku: 'sku', batchNumber: 'batchNumber', quantity: 'quantity', unitCost: 'unitCost',
  manufactureDate: 'manufactureDate', expiryDate: 'expiryDate', status: 'state', receivedAt: 'receivedAt',
};

export type BatchFilterStatus = ExpiryStatus | 'quarantined' | 'recalled' | 'all';

/** The Batch and expiry page's view settings as a service query. */
export function listParamsFor(query: { search: string; status: BatchFilterStatus; productId: string; dateField: 'expiry' | 'received'; from: string; to: string; includeEmpty: boolean; sortKey: BatchSortKey; sortDirection: 'asc' | 'desc'; page: number; pageSize: number }): BatchListParams {
  const held = query.status === 'quarantined' || query.status === 'recalled';
  return {
    search: query.search.trim() || undefined,
    productId: query.productId || undefined,
    ...(query.status === 'all' ? {} : held ? { status: query.status as 'quarantined' | 'recalled' } : { state: STATUS_TO_STATE[query.status as ExpiryStatus] }),
    dateField: query.dateField,
    from: query.from || undefined,
    to: query.to || undefined,
    includeEmpty: query.includeEmpty,
    sort: SORTS[query.sortKey],
    direction: query.sortDirection,
    page: query.page,
    pageSize: query.pageSize,
  };
}

export const BATCH_HOLD_LABELS: Record<'quarantined' | 'recalled', string> = { quarantined: 'Quarantined', recalled: 'Recalled' };

/** Why a batch can't be sold, in words. */
export function unavailableText(reason: BatchRow['unavailable']): string | null {
  switch (reason) {
    case 'expired': return 'Expired';
    case 'quarantined': return 'Quarantined';
    case 'recalled': return 'Recalled';
    case 'empty': return 'Used up';
    case 'product-inactive': return 'Product inactive';
    default: return null;
  }
}

/** Band headings for the alerts list, from the service's warning periods. */
export function bandTitle(band: { fromDays: number; withinDays: number }): { title: string; range: string } {
  return { title: `Expiring within ${band.withinDays} days`, range: band.fromDays === 0 ? `Today to ${band.withinDays} days` : `${band.fromDays} to ${band.withinDays} days` };
}
