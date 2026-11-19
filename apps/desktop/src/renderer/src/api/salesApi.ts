import type { ApiFailure, CompleteSaleResult, SaleDto, SaleListResult } from '@pos/shared-types';
import type { CartLine, PaymentInput } from '../inventory/sales.js';
import type { SaleRecord, SaleStatus } from '../inventory/types.js';
import type { ApiResult } from './productsApi.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's sales API: typed calls through window.pos.sales, and the mapping from the service's sales
 * to the screens' SaleRecord. The service prices, allocates batches and records the sale; the page sends
 * only what is sold, how it was paid and the total it showed (so a price change is caught, not charged).
 */

type Bridge = Window['pos']['sales'];
const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Sales can only be recorded inside the desktop app.' };

async function call<T>(run: (bridge: Bridge) => Promise<{ success: true; data: T } | ApiFailure>): Promise<ApiResult<T>> {
  const bridge = typeof window !== 'undefined' ? window.pos?.sales : undefined;
  if (!bridge) return { ok: false, failure: NO_BRIDGE };
  const result = await run(bridge);
  if (result.success) return { ok: true, data: result.data };
  if (result.code === 'UNAUTHENTICATED') notifySessionEnded();
  return { ok: false, failure: result };
}

/** The request body for one checkout. */
export function saleBody(cart: CartLine[], payment: PaymentInput, clientRequestId: string, expectedTotal: number) {
  return {
    clientRequestId,
    lines: cart.map((line) => ({ productId: line.productId, quantity: line.quantity })),
    payment: payment.method === 'Cash'
      ? { method: 'cash', amountReceived: payment.amountReceived.trim().replace(/,/g, '') }
      : { method: 'momo', confirmed: payment.confirmed === true, reference: payment.reference.trim() || null },
    expectedTotal: expectedTotal.toFixed(2),
  };
}

export const salesApi = {
  complete: (cart: CartLine[], payment: PaymentInput, clientRequestId: string, expectedTotal: number) =>
    call<CompleteSaleResult>((bridge) => bridge.complete(saleBody(cart, payment, clientRequestId, expectedTotal))),
  list: (params: { from?: string; to?: string; method?: string; status?: string; search?: string; page?: number; pageSize?: number }) => call<SaleListResult>((bridge) => bridge.list(params)),
  get: (id: string) => call<SaleDto>((bridge) => bridge.get(id)),
};

const STATUS: Record<SaleDto['status'], SaleStatus> = { completed: 'Completed', pending: 'Pending', cancelled: 'Cancelled', refunded: 'Refunded' };

/** A service sale as the screens' SaleRecord. Each sale item (one product at one price) is one line. */
export function saleFromDto(dto: SaleDto): SaleRecord {
  return {
    id: dto.id,
    receiptNumber: dto.receiptNumber,
    soldAt: dto.soldAt,
    lines: dto.items.map((item) => ({
      productId: item.productId,
      productName: item.productName,
      sku: item.sku,
      packaging: item.packaging,
      quantity: item.quantity,
      unitPrice: Number(item.unitPrice),
      unitCost: Number(item.unitCost),
      lineTotal: Number(item.lineTotal),
      allocations: item.allocations.map((allocation) => ({ batchId: allocation.batchId, batchNumber: allocation.batchNumber, expiryDate: allocation.expiryDate, quantity: allocation.quantity, unitCost: Number(allocation.unitCost) })),
    })),
    subtotal: Number(dto.subtotal),
    discount: Number(dto.discountTotal),
    totalAmount: Number(dto.totalAmount),
    paymentMethod: dto.payment?.method === 'momo' ? 'Mobile Money' : 'Cash',
    amountReceived: Number(dto.amountReceived),
    changeGiven: Number(dto.changeGiven),
    paymentReference: dto.payment?.reference ?? null,
    paymentNote: null,
    cashier: dto.cashier?.displayName ?? 'Store owner',
    status: STATUS[dto.status],
  };
}

/** Sales are loaded newest first in bounded pages; above this, loading stops and says so. */
export const SALES_LOAD_LIMIT = 5_000;

/** The most recent sales, oldest first as the screens expect, for Sales History, the Dashboard and Reports. */
export async function loadSales(): Promise<ApiResult<{ sales: SaleRecord[]; truncated: boolean }>> {
  const sales: SaleRecord[] = [];
  for (let page = 1; ; page += 1) {
    const result = await salesApi.list({ page, pageSize: 100 });
    if (!result.ok) return result;
    sales.push(...result.data.items.map(saleFromDto));
    if (page >= result.data.meta.totalPages) return { ok: true, data: { sales: sales.reverse(), truncated: false } };
    if (sales.length >= SALES_LOAD_LIMIT) return { ok: true, data: { sales: sales.reverse(), truncated: true } };
  }
}
