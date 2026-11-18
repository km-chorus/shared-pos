import { toCsv } from '../../../lib/csv.js';
import { toIsoDate } from '../../../lib/format.js';
import type { DateRange } from '../../../lib/dateRange.js';
import { fromPesewas, toPesewas } from '../../../inventory/sales.js';
import { isPaymentMethod, paymentMethodLabel, type PaymentMethod, type RecordedPaymentMethod, type SaleRecord, type SaleStatus } from '../../../inventory/types.js';

/**
 * Sales History: date ranges, filters, sorting, summary figures and CSV export.
 * Everything reads the shared sale records as they were saved: amounts, prices and batches
 * come from the record, never from today's catalogue.
 */

export { DATE_PRESETS, resolveDateRange, type DatePreset, type DateRange } from '../../../lib/dateRange.js';

/** The local calendar day a sale happened on. */
export function saleDay(sale: Pick<SaleRecord, 'soldAt'>): string {
  return toIsoDate(new Date(sale.soldAt));
}

export function inDateRange(sale: SaleRecord, range: DateRange): boolean {
  const day = saleDay(sale);
  return (!range.from || day >= range.from) && (!range.to || day <= range.to);
}

export interface SalesFilter {
  search: string;
  range: DateRange;
  /** Cash or Mobile Money; a retired method only to find records that already carry one. */
  method: RecordedPaymentMethod | 'all';
  status: SaleStatus | 'all';
}

/** Search matches the receipt number or any product name or SKU on the sale. */
export function filterSales(sales: SaleRecord[], filter: SalesFilter): SaleRecord[] {
  const term = filter.search.trim().toLowerCase().replace(/\s+/g, ' ');
  return sales.filter((sale) => {
    if (!inDateRange(sale, filter.range)) return false;
    if (filter.method !== 'all' && sale.paymentMethod !== filter.method) return false;
    if (filter.status !== 'all' && sale.status !== filter.status) return false;
    if (!term) return true;
    return [sale.receiptNumber, ...sale.lines.flatMap((line) => [line.productName, line.sku])].join(' ').toLowerCase().includes(term);
  });
}

export const totalQuantity = (sale: SaleRecord) => sale.lines.reduce((total, line) => total + line.quantity, 0);

/** "Paracetamol 500mg Tablets", or "Paracetamol 500mg Tablets + 2 more" for several products. */
export function itemsLabel(sale: SaleRecord): string {
  const first = sale.lines[0]?.productName ?? 'No items';
  return sale.lines.length > 1 ? `${first} + ${sale.lines.length - 1} more` : first;
}

export interface MethodTotal {
  amount: number;
  count: number;
}

export interface SalesSummary {
  revenue: number;
  transactions: number;
  /** Revenue ÷ transactions; 0 when there are none. */
  average: number;
  /** Cash and Mobile Money: the only accepted methods. */
  byMethod: Record<PaymentMethod, MethodTotal>;
  /**
   * Completed sales recorded with a method the store no longer accepts (Card, Other). Kept in revenue
   * because the money was taken, and shown separately rather than merged into Cash or Mobile Money.
   * Zero in current data.
   */
  retired: MethodTotal;
}

/** Takings for a set of sales. Only completed sales count: pending, cancelled and refunded ones never do. */
export function summarizeSales(sales: SaleRecord[]): SalesSummary {
  const methods: Record<PaymentMethod, { pesewas: number; count: number }> = {
    Cash: { pesewas: 0, count: 0 }, 'Mobile Money': { pesewas: 0, count: 0 },
  };
  const retired = { pesewas: 0, count: 0 };
  let revenue = 0;
  let transactions = 0;
  for (const sale of sales) {
    if (sale.status !== 'Completed') continue;
    const amount = toPesewas(sale.totalAmount);
    revenue += amount;
    transactions += 1;
    const bucket = isPaymentMethod(sale.paymentMethod) ? methods[sale.paymentMethod] : retired;
    bucket.pesewas += amount;
    bucket.count += 1;
  }
  const byMethod = Object.fromEntries(Object.entries(methods).map(([method, total]) => [method, { amount: fromPesewas(total.pesewas), count: total.count }])) as Record<PaymentMethod, MethodTotal>;
  return {
    revenue: fromPesewas(revenue),
    transactions,
    average: transactions === 0 ? 0 : fromPesewas(Math.round(revenue / transactions)),
    byMethod,
    retired: { amount: fromPesewas(retired.pesewas), count: retired.count },
  };
}

export type SalesSortKey = 'receipt' | 'soldAt' | 'items' | 'quantity' | 'subtotal' | 'discount' | 'total' | 'method' | 'status';
export type SortDirection = 'asc' | 'desc';

export function sortSales(sales: SaleRecord[], key: SalesSortKey, direction: SortDirection): SaleRecord[] {
  const factor = direction === 'asc' ? 1 : -1;
  const value = (sale: SaleRecord): string | number => {
    switch (key) {
      case 'receipt': return sale.receiptNumber;
      case 'soldAt': return sale.soldAt;
      case 'items': return itemsLabel(sale).toLowerCase();
      case 'quantity': return totalQuantity(sale);
      case 'subtotal': return sale.subtotal;
      case 'discount': return sale.discount;
      case 'total': return sale.totalAmount;
      case 'method': return sale.paymentMethod;
      case 'status': return sale.status;
    }
  };
  return [...sales].sort((left, right) => {
    const a = value(left);
    const b = value(right);
    const order = typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b));
    // Ties fall back to newest first, so the order is always stable.
    return order !== 0 ? order * factor : right.soldAt.localeCompare(left.soldAt);
  });
}

const CSV_HEADERS = [
  'Sale reference', 'Date', 'Time', 'Items sold', 'Quantity', 'Subtotal (GHS)', 'Discount (GHS)', 'Total (GHS)',
  'Payment method', 'Amount received (GHS)', 'Change (GHS)', 'Status',
];

const timeFormatter = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false });

/** One row per sale, in the order given; items are listed by name with quantities. Only sale data is exported. */
export function salesToCsv(sales: SaleRecord[]): string {
  return toCsv(CSV_HEADERS, sales.map((sale) => [
    sale.receiptNumber,
    saleDay(sale),
    timeFormatter.format(new Date(sale.soldAt)),
    sale.lines.map((line) => `${soldItemName(line)} × ${line.quantity}`).join('; '),
    totalQuantity(sale),
    sale.subtotal.toFixed(2),
    sale.discount.toFixed(2),
    sale.totalAmount.toFixed(2),
    paymentMethodLabel(sale.paymentMethod, sale.paymentNote),
    sale.amountReceived.toFixed(2),
    sale.changeGiven.toFixed(2),
    sale.status,
  ]));
}

export type { ExportScope } from '../../../lib/csv.js';
import type { ExportScope } from '../../../lib/csv.js';
import { soldItemName } from '../../../inventory/packaging.js';

/** The records each export option covers. "filtered" is exactly what the table shows, in the same order. */
export function salesForExport(scope: ExportScope, all: SaleRecord[], range: DateRange, filteredSorted: SaleRecord[]): SaleRecord[] {
  switch (scope) {
    case 'filtered': return filteredSorted;
    case 'range': return sortSales(all.filter((sale) => inDateRange(sale, range)), 'soldAt', 'desc');
    case 'all': return sortSales(all, 'soldAt', 'desc');
  }
}
