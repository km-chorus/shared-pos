import type {
  ApiFailure, DashboardSummaryDto, PaymentsReportDto, ProductSalesRowDto, SalesPeriodRowDto,
} from '@pos/shared-types';
import type { DailyPaymentRow, DailySalesRow, LowSalesRow, PaymentMethodRow, ProductSalesRow } from '../pages/Reports/utils/reports.js';
import type { ReportQuery } from '../pages/Reports/utils/reportQuery.js';
import type { ApiResult } from './productsApi.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's report and dashboard API: typed calls through window.pos.reports and window.pos.dashboard,
 * and adapters from the service's figures to the row shapes the report tables, chart and CSV exports use.
 * Every figure is worked out by the service from the database; the page only displays it.
 */

type Params = Record<string, string | number | undefined>;
const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Reports are only available inside the desktop app.' };

async function call<T>(run: (pos: Window['pos']) => Promise<{ success: true; data: T } | ApiFailure>): Promise<ApiResult<T>> {
  const pos = typeof window !== 'undefined' ? window.pos : undefined;
  if (!pos?.reports || !pos.dashboard) return { ok: false, failure: NO_BRIDGE };
  const result = await run(pos);
  if (result.success) return { ok: true, data: result.data };
  if (result.code === 'UNAUTHENTICATED') notifySessionEnded();
  return { ok: false, failure: result };
}

export const reportsApi = {
  sales: (params: Params) => call((pos) => pos.reports.sales(params)),
  transactions: (params: Params) => call((pos) => pos.reports.transactions(params)),
  products: (params: Params) => call((pos) => pos.reports.products(params)),
  payments: (params: Params) => call((pos) => pos.reports.payments(params)),
  financial: (params: Params) => call((pos) => pos.reports.financial(params)),
  inventory: (params: Params) => call((pos) => pos.reports.inventory(params)),
  movements: (params: Params) => call((pos) => pos.reports.movements(params)),
  expiry: () => call((pos) => pos.reports.expiry({})),
  performance: (params: Params) => call((pos) => pos.reports.performance(params)),
  dashboard: () => call<DashboardSummaryDto>((pos) => pos.dashboard.summary()),
  overview: (days: number) => call((pos) => pos.dashboard.overview({ days })),
};

/** Paged report lists are loaded a page at a time up to this many rows (the tables page and export them). */
export const REPORT_ROW_LIMIT = 5_000;

/** Every page of a paged report, up to REPORT_ROW_LIMIT rows. */
export async function loadAllPages<R extends { items: unknown[]; meta: { totalPages: number } }>(fetchPage: (page: number) => Promise<ApiResult<R>>): Promise<ApiResult<{ first: R; items: R['items']; truncated: boolean }>> {
  const items: R['items'] = [];
  let first: R | null = null;
  for (let page = 1; ; page += 1) {
    const result = await fetchPage(page);
    if (!result.ok) return result;
    first ??= result.data;
    items.push(...result.data.items);
    if (page >= result.data.meta.totalPages) return { ok: true, data: { first, items, truncated: false } };
    if (items.length >= REPORT_ROW_LIMIT) return { ok: true, data: { first, items, truncated: true } };
  }
}

/* ---------- Filters ---------- */

/** The report page's filters as service parameters. The service resolves the dates for the business date. */
export function reportParams(query: ReportQuery, use: { method?: boolean; product?: boolean } = {}): Params {
  return {
    range: query.preset,
    ...(query.preset === 'custom' ? { from: query.from || undefined, to: query.to || undefined } : {}),
    ...(use.method && query.method !== 'all' ? { method: query.method === 'Cash' ? 'cash' : 'momo' } : {}),
    ...(use.product && query.productId !== 'all' ? { productId: query.productId } : {}),
  };
}

/* ---------- Adapters to the report tables' rows ---------- */

const n = (value: string) => Number(value);

/** Periods as the chart and the period table show them (a month row is dated its first day). */
export function periodRows(periods: SalesPeriodRowDto[]): DailySalesRow[] {
  return periods.map((row) => ({
    day: row.period.length === 7 ? `${row.period}-01` : row.period,
    transactions: row.transactions, units: row.units, revenue: n(row.netSales), cogs: n(row.cogs), grossProfit: n(row.grossProfit),
  }));
}

export function productRows(rows: ProductSalesRowDto[]): ProductSalesRow[] {
  return rows.map((row) => ({ productId: row.productId, name: row.name, sku: row.sku, quantity: row.units, revenue: n(row.netSales), transactions: row.transactions, share: row.share }));
}

export function slowRows(rows: Array<ProductSalesRowDto & { available: number }>, unsold: Array<{ productId: string; name: string; sku: string; available: number }>): LowSalesRow[] {
  return [
    ...unsold.map((row) => ({ productId: row.productId, name: row.name, sku: row.sku, quantity: 0, revenue: 0, available: row.available })),
    ...rows.map((row) => ({ productId: row.productId, name: row.name, sku: row.sku, quantity: row.units, revenue: n(row.netSales), available: row.available })),
  ];
}

export function paymentRows(report: PaymentsReportDto): { methods: PaymentMethodRow[]; days: DailyPaymentRow[] } {
  return {
    methods: report.methods.map((row) => ({
      method: row.method === 'cash' ? 'Cash' : 'Mobile Money', transactions: row.transactions, amount: n(row.amount), share: row.share,
      average: row.transactions === 0 ? 0 : Math.round((n(row.amount) / row.transactions) * 100) / 100,
    })),
    days: report.days.map((row) => ({ day: row.day, cash: n(row.cash), cashCount: row.cashTransactions, momo: n(row.momo), momoCount: row.momoTransactions })),
  };
}

/** Percentage change from `before` to `now`, one decimal; null when there was nothing before. */
export function change(now: number, before: number): number | null {
  if (before === 0) return null;
  return Math.round(((now - before) / Math.abs(before)) * 1000) / 10;
}
