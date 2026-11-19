import type { LucideIcon } from 'lucide-react';
import { CalendarClock, ChartColumn, PackageSearch, Trophy, Wallet } from 'lucide-react';
import { EXPIRY_ALERT_BAND_IDS, type ExpiryAlertBand } from '../../../inventory/batches.js';
import type { StockStatus } from '../../../inventory/stock.js';
import { isPaymentMethod, type PaymentMethod } from '../../../inventory/types.js';
import { DATE_PRESETS, resolveDateRange, type DatePreset, type DateRange } from '../../../lib/dateRange.js';
import { formatCalendarDate } from '../../../lib/format.js';

export type ReportId = 'sales' | 'products' | 'inventory' | 'expiry' | 'payments';
export type ReportFilterKind = 'date' | 'method' | 'product' | 'stock' | 'expiry';

export interface ReportDefinition {
  id: ReportId;
  title: string;
  tab: string;
  icon: LucideIcon;
  summary: string;
  filters: ReportFilterKind[];
}

/** The five report categories, in the order the owner sees them. */
export const REPORTS: ReportDefinition[] = [
  { id: 'sales', title: 'Sales report', tab: 'Sales', icon: ChartColumn, summary: 'Gross and net sales, discounts, amounts collected, cost of goods sold and gross profit over time.', filters: ['date', 'method', 'product'] },
  { id: 'products', title: 'Product performance', tab: 'Products', icon: Trophy, summary: 'Best sellers by quantity, sales and profit, slow-moving and unsold products, and each product’s share.', filters: ['date', 'method'] },
  { id: 'inventory', title: 'Inventory report', tab: 'Inventory', icon: PackageSearch, summary: 'Stock on hand, its value at batch cost, low and out-of-stock products and stock movements.', filters: ['date', 'product', 'stock'] },
  { id: 'expiry', title: 'Expiry report', tab: 'Expiry', icon: CalendarClock, summary: 'Expired batches and batches expiring within the warning periods set in Settings (7, 30, 60 and 90 days by default).', filters: ['product', 'expiry'] },
  { id: 'payments', title: 'Payment report', tab: 'Payments', icon: Wallet, summary: 'Cash and Mobile Money sales, transactions per method and each method’s share.', filters: ['date'] },
];

export const reportById = (id: string | undefined) => REPORTS.find((report) => report.id === id);

/** The ranges the reports offer, in this order. */
export const REPORT_PRESETS: DatePreset[] = ['today', 'yesterday', 'last7', 'last30', 'thisMonth', 'lastMonth', 'thisYear', 'custom'];
export const DEFAULT_REPORT_PRESET: DatePreset = 'last30';

const STOCK_FILTERS: StockStatus[] = ['in-stock', 'low-stock', 'out-of-stock'];
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export interface ReportQuery {
  preset: DatePreset;
  from: string;
  to: string;
  method: PaymentMethod | 'all';
  productId: string | 'all';
  stock: StockStatus | 'all';
  expiry: ExpiryAlertBand | 'all';
}

export function readReportQuery(params: URLSearchParams): ReportQuery {
  const preset = params.get('range') as DatePreset | null;
  const method = params.get('method');
  const stock = params.get('stock') as StockStatus | null;
  const expiry = params.get('expiry') as ExpiryAlertBand | null;
  const date = (key: string) => {
    const value = params.get(key) ?? '';
    return ISO_DATE.test(value) ? value : '';
  };
  return {
    preset: preset && REPORT_PRESETS.includes(preset) ? preset : DEFAULT_REPORT_PRESET,
    from: date('from'),
    to: date('to'),
    method: isPaymentMethod(method) ? method : 'all',
    productId: params.get('product') || 'all',
    stock: stock && STOCK_FILTERS.includes(stock) ? stock : 'all',
    expiry: expiry && EXPIRY_ALERT_BAND_IDS.includes(expiry) ? expiry : 'all',
  };
}

export function writeReportQuery(query: ReportQuery): URLSearchParams {
  const params = new URLSearchParams();
  if (query.preset !== DEFAULT_REPORT_PRESET) params.set('range', query.preset);
  if (query.preset === 'custom' && query.from) params.set('from', query.from);
  if (query.preset === 'custom' && query.to) params.set('to', query.to);
  if (query.method !== 'all') params.set('method', query.method);
  if (query.productId !== 'all') params.set('product', query.productId);
  if (query.stock !== 'all') params.set('stock', query.stock);
  if (query.expiry !== 'all') params.set('expiry', query.expiry);
  return params;
}

export function reportRange(query: ReportQuery, now: Date): DateRange {
  return resolveDateRange(query.preset, { from: query.from, to: query.to }, now);
}

export function rangeLabel(query: ReportQuery, range: DateRange): string {
  if (query.preset !== 'custom') return DATE_PRESETS[query.preset];
  if (range.from && range.to) return `${formatCalendarDate(range.from)} – ${formatCalendarDate(range.to)}`;
  if (range.from) return `From ${formatCalendarDate(range.from)}`;
  if (range.to) return `Up to ${formatCalendarDate(range.to)}`;
  return 'All dates';
}

/** "2026-10-17-to-2026-11-15", for file names. */
export function rangeSlug(range: DateRange, today: string): string {
  return `${range.from || 'start'}-to-${range.to || today}`;
}
