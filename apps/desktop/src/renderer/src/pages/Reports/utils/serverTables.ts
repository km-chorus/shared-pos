import type { BatchDetailDto, InventoryProductRowDto, MovementReportRowDto, ProductSalesRowDto, SaleTransactionRowDto } from '@pos/shared-types';
import type { ReportColumn } from './reportTables.js';

/**
 * Columns for tables filled straight from the service's report rows. As with every report table, the screen
 * and the CSV export read the same values, so an export holds exactly what the table shows.
 */

const n = (value: string) => Number(value);
const METHOD: Record<string, string> = { cash: 'Cash', momo: 'Mobile Money' };

export const transactionRowColumns: Array<ReportColumn<SaleTransactionRowDto>> = [
  { key: 'receipt', label: 'Sale reference', kind: 'code', value: (row) => row.receiptNumber, link: (row) => `/sales/${row.id}` },
  { key: 'soldAt', label: 'Date and time', kind: 'datetime', value: (row) => row.soldAt },
  { key: 'units', label: 'Units', kind: 'int', value: (row) => row.units },
  { key: 'method', label: 'Payment', kind: 'text', value: (row) => (row.method ? METHOD[row.method]! : '—') },
  { key: 'gross', label: 'Gross sales', kind: 'money', value: (row) => n(row.grossSales) },
  { key: 'discount', label: 'Discount', kind: 'money', value: (row) => n(row.discounts) },
  { key: 'revenue', label: 'Net sales', kind: 'money', value: (row) => n(row.netSales) },
  { key: 'cogs', label: 'Cost of goods sold', kind: 'money', value: (row) => n(row.cogs) },
  { key: 'profit', label: 'Gross profit', kind: 'money', value: (row) => n(row.grossProfit) },
];

export const productPerformanceColumns: Array<ReportColumn<ProductSalesRowDto>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => (row.status === 'inactive' ? `${row.name} (inactive)` : row.name), link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.sku },
  { key: 'quantity', label: 'Quantity sold', kind: 'int', value: (row) => row.units },
  { key: 'transactions', label: 'Sales', kind: 'int', value: (row) => row.transactions },
  { key: 'revenue', label: 'Net sales', kind: 'money', value: (row) => n(row.netSales) },
  { key: 'cogs', label: 'Cost of goods sold', kind: 'money', value: (row) => n(row.cogs) },
  { key: 'profit', label: 'Gross profit', kind: 'money', value: (row) => n(row.grossProfit) },
  { key: 'margin', label: 'Margin', kind: 'percent', value: (row) => row.margin },
  { key: 'share', label: 'Share of sales', kind: 'percent', value: (row) => row.share },
];

const STOCK_STATUS: Record<InventoryProductRowDto['stockStatus'], string> = { 'in-stock': 'In stock', 'low-stock': 'Low stock', 'out-of-stock': 'Out of stock' };

export const inventoryRowColumns: Array<ReportColumn<InventoryProductRowDto>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => (row.status === 'inactive' ? `${row.name} (inactive)` : row.name), link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.sku },
  { key: 'available', label: 'Sellable units', kind: 'int', value: (row) => row.available },
  { key: 'expired', label: 'Expired units held', kind: 'int', value: (row) => row.expired },
  { key: 'restricted', label: 'Quarantined or recalled', kind: 'int', value: (row) => row.restricted },
  { key: 'reorder', label: 'Reorder level', kind: 'int', value: (row) => row.reorderLevel },
  { key: 'value', label: 'Value at cost', kind: 'money', value: (row) => n(row.value) },
  { key: 'status', label: 'Stock status', kind: 'text', value: (row) => STOCK_STATUS[row.stockStatus] },
];

export const movementRowColumns: Array<ReportColumn<MovementReportRowDto>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => row.name, link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.sku },
  { key: 'received', label: 'Received', kind: 'int', value: (row) => row.received },
  { key: 'adjustedIn', label: 'Adjusted up', kind: 'int', value: (row) => row.adjustedIn },
  { key: 'adjustedOut', label: 'Adjusted down', kind: 'int', value: (row) => row.adjustedOut },
  { key: 'sold', label: 'Sold', kind: 'int', value: (row) => row.sold },
  { key: 'net', label: 'Net change', kind: 'int', value: (row) => row.net },
];

/** "Expired 3 days ago", "Expires today", "12 days left". */
export function daysText(days: number): string {
  if (days < 0) return `Expired ${-days} ${days === -1 ? 'day' : 'days'} ago`;
  if (days === 0) return 'Expires today';
  return `${days} ${days === 1 ? 'day' : 'days'} left`;
}

export const expiryRowColumns: Array<ReportColumn<BatchDetailDto>> = [
  { key: 'name', label: 'Product', kind: 'text', value: (row) => row.product.name, link: (row) => `/products/${row.productId}` },
  { key: 'sku', label: 'SKU', kind: 'code', value: (row) => row.product.sku },
  { key: 'batch', label: 'Batch number', kind: 'code', value: (row) => row.batchNumber ?? 'Untracked', link: (row) => `/batches/${row.id}` },
  { key: 'quantity', label: 'Remaining quantity', kind: 'int', value: (row) => row.quantityRemaining },
  { key: 'expiry', label: 'Expiry date', kind: 'date', value: (row) => row.expiryDate },
  { key: 'status', label: 'Expiry status', kind: 'text', value: (row) => `${daysText(row.expiry.daysRemaining ?? 0)}${row.status === 'active' ? '' : ` · ${row.status}`}` },
  { key: 'value', label: 'Value at cost', kind: 'money', value: (row) => n(row.value) },
];
