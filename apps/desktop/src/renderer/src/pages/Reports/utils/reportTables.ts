import { EXPIRY_STATUS_LABELS, expiryAlertBands } from '../../../inventory/batches.js';
import { STOCK_STATUS_LABELS } from '../../../inventory/stock.js';
import { paymentMethodLabel } from '../../../inventory/types.js';
import { toCsv } from '../../../lib/csv.js';
import { formatCalendarDate, formatDateTime, formatGhc } from '../../../lib/format.js';
import type { InventoryRow } from '../../Stock/utils/inventoryQuery.js';
import type {
  DailyPaymentRow,
  DailySalesRow,
  ExpiryReportRow,
  LowSalesRow,
  MovementSummaryRow,
  PaymentMethodRow,
  ProductSalesRow,
  SaleFact,
} from './reports.js';
import { soldItemName } from '../../../inventory/packaging.js';

/**
 * Every report table is declared once, here. The screen and the CSV export read the same column values,
 * so an export always holds exactly what the table shows: same rows, same order, same figures.
 * Amounts are exported as plain numbers in GHS (two decimals) so spreadsheets can add them up.
 */

export type CellKind = 'text' | 'code' | 'money' | 'int' | 'percent' | 'date' | 'datetime';
export type CellValue = string | number | null;

export interface ReportColumn<T> {
  key: string;
  label: string;
  kind: CellKind;
  value: (row: T) => CellValue;
  /** Shown and exported when the value is null, for example "Not recorded". */
  missing?: string;
  /** Opens a related record from the cell. */
  link?: (row: T) => string | null;
}

export const MISSING_COST = 'Not recorded';

export function displayValue<T>(column: ReportColumn<T>, row: T): string {
  const value = column.value(row);
  if (value === null) return column.missing ?? '—';
  switch (column.kind) {
    case 'money': return formatGhc(Number(value));
    case 'int': return Number(value).toLocaleString('en-GH');
    case 'percent': return `${Number(value).toFixed(1)}%`;
    case 'date': return formatCalendarDate(String(value));
    case 'datetime': return formatDateTime(String(value));
    default: return String(value);
  }
}

export function csvValue<T>(column: ReportColumn<T>, row: T): CellValue {
  const value = column.value(row);
  if (value === null) return column.missing ?? '';
  switch (column.kind) {
    case 'money': return Number(value).toFixed(2);
    case 'percent': return Number(value).toFixed(1);
    case 'datetime': return formatDateTime(String(value));
    default: return value;
  }
}

const csvHeader = (column: ReportColumn<never>) => (column.kind === 'money' ? `${column.label} (GHS)` : column.kind === 'percent' ? `${column.label} (%)` : column.label);

export function tableToCsv<T>(columns: Array<ReportColumn<T>>, rows: T[]): string {
  return toCsv(columns.map((column) => csvHeader(column as ReportColumn<never>)), rows.map((row) => columns.map((column) => csvValue(column, row))));
}

/* ---------- Sales ---------- */

export const dailySalesColumns: Array<ReportColumn<DailySalesRow>> = [
  { key: 'day', label: 'Date', kind: 'date', value: (row) => row.day },
  { key: 'transactions', label: 'Transactions', kind: 'int', value: (row) => row.transactions },
  { key: 'units', label: 'Units sold', kind: 'int', value: (row) => row.units },
  { key: 'revenue', label: 'Revenue', kind: 'money', value: (row) => row.revenue },
  { key: 'cogs', label: 'Cost of goods sold', kind: 'money', value: (row) => (row.transactions === 0 ? 0 : row.cogs), missing: MISSING_COST },
  { key: 'profit', label: 'Gross profit', kind: 'money', value: (row) => (row.transactions === 0 ? 0 : row.grossProfit), missing: MISSING_COST },
];

export const transactionColumns: Array<ReportColumn<SaleFact>> = [
  { key: 'receipt', label: 'Sale reference', kind: 'code', value: (fact) => fact.sale.receiptNumber, link: (fact) => `/sales/${fact.sale.id}` },
  { key: 'soldAt', label: 'Date and time', kind: 'datetime', value: (fact) => fact.sale.soldAt },
  { key: 'items', label: 'Items', kind: 'text', value: (fact) => fact.lines.map((line) => `${soldItemName(line)} × ${line.quantity}`).join('; ') },
  { key: 'units', label: 'Units', kind: 'int', value: (fact) => fact.units },
  { key: 'method', label: 'Payment', kind: 'text', value: (fact) => paymentMethodLabel(fact.sale.paymentMethod, fact.sale.paymentNote) },
  { key: 'revenue', label: 'Revenue', kind: 'money', value: (fact) => fact.revenue },
  { key: 'cogs', label: 'Cost of goods sold', kind: 'money', value: (fact) => fact.cogs, missing: MISSING_COST },
  { key: 'profit', label: 'Gross profit', kind: 'money', value: (fact) => (fact.cogs === null ? null : Math.round((fact.revenue - fact.cogs) * 100) / 100), missing: MISSING_COST },
];

/* ---------- Products ---------- */

export const productSalesColumns: Array<ReportColumn<ProductSalesRow>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => row.name, link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.sku },
  { key: 'quantity', label: 'Quantity sold', kind: 'int', value: (row) => row.quantity },
  { key: 'transactions', label: 'Sales', kind: 'int', value: (row) => row.transactions },
  { key: 'revenue', label: 'Revenue', kind: 'money', value: (row) => row.revenue },
  { key: 'share', label: 'Share of revenue', kind: 'percent', value: (row) => row.share },
];

export const lowSalesColumns: Array<ReportColumn<LowSalesRow>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => row.name, link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.sku },
  { key: 'quantity', label: 'Quantity sold', kind: 'int', value: (row) => row.quantity },
  { key: 'revenue', label: 'Revenue', kind: 'money', value: (row) => row.revenue },
  { key: 'available', label: 'Sellable on hand', kind: 'int', value: (row) => row.available },
];

/* ---------- Inventory ---------- */

export const inventoryColumns: Array<ReportColumn<InventoryRow>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => row.product.name, link: (row) => `/products/${row.product.id}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.product.sku },
  { key: 'available', label: 'Sellable units', kind: 'int', value: (row) => row.stock.available },
  { key: 'expired', label: 'Expired units held', kind: 'int', value: (row) => row.stock.expiredQuantity },
  { key: 'reorder', label: 'Reorder level', kind: 'int', value: (row) => row.product.reorderLevel },
  { key: 'value', label: 'Value at cost', kind: 'money', value: (row) => Math.round(row.stock.value * 100) / 100 },
  { key: 'status', label: 'Stock status', kind: 'text', value: (row) => STOCK_STATUS_LABELS[row.status] },
];

export const movementColumns: Array<ReportColumn<MovementSummaryRow>> = [
  { key: 'type', label: 'Movement', kind: 'text', value: (row) => row.label },
  { key: 'entries', label: 'Entries', kind: 'int', value: (row) => row.entries },
  { key: 'in', label: 'Units in', kind: 'int', value: (row) => row.quantityIn },
  { key: 'out', label: 'Units out', kind: 'int', value: (row) => row.quantityOut },
  { key: 'net', label: 'Net change', kind: 'int', value: (row) => row.net },
];

/* ---------- Expiry ---------- */


export function expiryStatusText(row: ExpiryReportRow): string {
  if (row.daysToExpiry < 0) return `${EXPIRY_STATUS_LABELS.expired} ${-row.daysToExpiry} ${row.daysToExpiry === -1 ? 'day' : 'days'} ago`;
  if (row.daysToExpiry === 0) return 'Expires today';
  return `${EXPIRY_STATUS_LABELS[row.status]}: ${row.daysToExpiry} ${row.daysToExpiry === 1 ? 'day' : 'days'} left`;
}

export const expiryColumns: Array<ReportColumn<ExpiryReportRow>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => row.name, link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.sku },
  { key: 'batch', label: 'Batch number', kind: 'code', value: (row) => row.batchNumber ?? 'Untracked', link: (row) => `/batches/${row.batchId}` },
  { key: 'quantity', label: 'Remaining quantity', kind: 'int', value: (row) => row.quantity },
  { key: 'expiry', label: 'Expiry date', kind: 'date', value: (row) => row.expiryDate },
  { key: 'band', label: 'Window', kind: 'text', value: (row) => expiryAlertBands().find((band) => band.band === row.band)!.short },
  { key: 'status', label: 'Expiry status', kind: 'text', value: expiryStatusText },
  { key: 'value', label: 'Value at cost', kind: 'money', value: (row) => row.value },
];

/* ---------- Payments ---------- */

export const paymentMethodColumns: Array<ReportColumn<PaymentMethodRow>> = [
  { key: 'method', label: 'Payment method', kind: 'text', value: (row) => (row.method === 'Mobile Money' ? 'Mobile Money (MoMo)' : row.method) },
  { key: 'transactions', label: 'Transactions', kind: 'int', value: (row) => row.transactions },
  { key: 'amount', label: 'Sales', kind: 'money', value: (row) => row.amount },
  { key: 'average', label: 'Average sale', kind: 'money', value: (row) => row.average },
  { key: 'share', label: 'Share of sales', kind: 'percent', value: (row) => row.share },
];

export const dailyPaymentColumns: Array<ReportColumn<DailyPaymentRow>> = [
  { key: 'day', label: 'Date', kind: 'date', value: (row) => row.day },
  { key: 'cashCount', label: 'Cash transactions', kind: 'int', value: (row) => row.cashCount },
  { key: 'cash', label: 'Cash sales', kind: 'money', value: (row) => row.cash },
  { key: 'momoCount', label: 'MoMo transactions', kind: 'int', value: (row) => row.momoCount },
  { key: 'momo', label: 'MoMo sales', kind: 'money', value: (row) => row.momo },
];
