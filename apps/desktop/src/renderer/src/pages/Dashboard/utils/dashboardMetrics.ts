import { calendarDaysRemaining } from '../../../lib/stockRules.js';
import { batchStatus, summarizeStock } from '../../../inventory/stock.js';
import type { Product, ProductBatch } from '../../../inventory/types.js';
import type { SaleRecord } from '../../../inventory/types.js';

/**
 * Dashboard figures. Sales figures come from the sample sales; inventory figures (value, low stock,
 * expiry) come from the shared inventory, so stock received or adjusted shows here at once.
 * Expenses and operating profit are out of scope.
 */

export type DashboardPeriod = 'today' | 'thisMonth';

export interface DateRange {
  start: Date;
  end: Date;
}

export interface DashboardKpis {
  revenue: number;
  transactions: number;
  costOfGoodsSold: number;
  /** Revenue minus the recorded cost of the units sold. */
  grossProfit: number;
  /** Gross profit as a percentage of revenue; 0 when there is no revenue. */
  grossMargin: number;
}

export interface BestSellingProduct {
  productId: string;
  name: string;
  quantitySold: number;
  revenue: number;
}

export interface LowStockItem {
  id: string;
  name: string;
  code: string;
  available: number;
  reorderLevel: number;
  critical: boolean;
}

export interface ExpiryItem {
  id: string;
  productName: string;
  batchNumber: string;
  quantity: number;
  expiryDate: string;
  daysRemaining: number;
  state: 'expired' | 'critical' | 'approaching';
}

export interface AttentionItem {
  id: string;
  kind: 'expired' | 'expiring' | 'low-stock' | 'backup';
  /** 'danger' cannot be sold or is nearly out; 'warning' needs action soon; 'notice' is for planning. */
  severity: 'danger' | 'warning' | 'notice';
  title: string;
  detail: string;
  status: string;
}

/** Today runs from midnight to now; this month from the 1st to now. */
export function resolveDateRange(period: DashboardPeriod, now: Date): DateRange {
  const start = period === 'today'
    ? new Date(now.getFullYear(), now.getMonth(), now.getDate())
    : new Date(now.getFullYear(), now.getMonth(), 1);
  return { start, end: now };
}

function isWithinRange(value: string, range: DateRange): boolean {
  const time = new Date(value).getTime();
  return time >= range.start.getTime() && time <= range.end.getTime();
}

function completedIn(sales: SaleRecord[], range: DateRange): SaleRecord[] {
  return sales.filter((sale) => sale.status === 'Completed' && isWithinRange(sale.soldAt, range));
}

export function calculateDashboardKpis(allSales: SaleRecord[], range: DateRange): DashboardKpis {
  const sales = completedIn(allSales, range);
  const revenue = sales.reduce((total, sale) => total + sale.totalAmount, 0);
  const costOfGoodsSold = sales.reduce((total, sale) => total + sale.lines.reduce((cost, line) => cost + line.quantity * line.unitCost, 0), 0);
  const grossProfit = revenue - costOfGoodsSold;

  return {
    revenue,
    transactions: sales.length,
    costOfGoodsSold,
    grossProfit,
    grossMargin: revenue === 0 ? 0 : (grossProfit / revenue) * 100,
  };
}

/** Sellable stock valued at the cost of the batch it came from. */
export function inventoryValue(products: Product[], batches: ProductBatch[], now: Date): number {
  return Math.round(products.reduce((total, product) => total + summarizeStock(product, batches, now).value, 0) * 100) / 100;
}

export function getBestSellingProducts(allSales: SaleRecord[], products: Product[], range: DateRange, limit = 5): BestSellingProduct[] {
  const names = new Map(products.map((product) => [product.id, product.name]));
  const totals = new Map<string, { quantitySold: number; revenue: number }>();

  for (const sale of completedIn(allSales, range)) {
    for (const line of sale.lines) {
      const current = totals.get(line.productId) ?? { quantitySold: 0, revenue: 0 };
      totals.set(line.productId, {
        quantitySold: current.quantitySold + line.quantity,
        revenue: current.revenue + line.quantity * line.unitPrice,
      });
    }
  }

  return [...totals.entries()]
    .map(([productId, total]) => ({ productId, name: names.get(productId) ?? 'Unknown product', ...total }))
    .sort((left, right) => right.quantitySold - left.quantitySold)
    .slice(0, limit);
}

/** Active products whose sellable stock is at or below their reorder level, emptiest first. */
export function getLowStock(products: Product[], batches: ProductBatch[], now: Date): LowStockItem[] {
  return products
    .filter((product) => product.status === 'active')
    .map((product) => ({ product, stock: summarizeStock(product, batches, now) }))
    .filter(({ stock }) => stock.lowStock)
    .map(({ product, stock }) => ({
      id: product.id,
      name: product.name,
      code: product.sku,
      available: stock.available,
      reorderLevel: product.reorderLevel,
      critical: stock.available <= Math.floor(product.reorderLevel / 2),
    }))
    .sort((left, right) => left.available / Math.max(left.reorderLevel, 1) - right.available / Math.max(right.reorderLevel, 1));
}

/** Batches with stock that are expired or inside the near-expiry horizon, earliest expiry first (FEFO order). */
export function getExpiryRunway(products: Product[], batches: ProductBatch[], now: Date): ExpiryItem[] {
  const names = new Map(products.map((product) => [product.id, product.name]));
  const states = { expired: 'expired', 'expires-soon': 'critical', approaching: 'approaching' } as const;
  return batches
    .flatMap((batch) => {
      const status = batchStatus(batch, now);
      if (!batch.expiryDate || !(status in states)) return [];
      return [{
        id: batch.id,
        productName: names.get(batch.productId) ?? 'Unknown product',
        batchNumber: batch.batchNumber ?? '—',
        quantity: batch.quantity,
        expiryDate: batch.expiryDate,
        daysRemaining: calendarDaysRemaining(batch.expiryDate, now),
        state: states[status as keyof typeof states],
      }];
    })
    .sort((left, right) => left.daysRemaining - right.daysRemaining);
}

/**
 * One list of everything in stock that needs a decision, most urgent first:
 * expired batches, batches inside the critical window, nearly-empty products, low products, then later expiries.
 */
export function getAttentionItems(expiry: ExpiryItem[], lowStock: LowStockItem[]): AttentionItem[] {
  const rank = (item: AttentionItem, order: number) => ({ item, order });
  const ranked = [
    ...expiry.map((batch) => {
      const days = Math.abs(batch.daysRemaining);
      const item: AttentionItem = {
        id: batch.id,
        kind: batch.state === 'expired' ? 'expired' : 'expiring',
        severity: batch.state === 'expired' ? 'danger' : batch.state === 'critical' ? 'warning' : 'notice',
        title: batch.productName,
        detail: `Batch ${batch.batchNumber} · ${batch.quantity} units`,
        status: batch.state === 'expired'
          ? `Expired ${days} ${days === 1 ? 'day' : 'days'} ago`
          : batch.daysRemaining === 0 ? 'Expires today' : `Expires in ${days} ${days === 1 ? 'day' : 'days'}`,
      };
      return rank(item, batch.state === 'expired' ? 0 : batch.state === 'critical' ? 1 : 4);
    }),
    ...lowStock.map((product) => rank({
      id: product.id,
      kind: 'low-stock',
      severity: product.critical ? 'danger' : 'warning',
      title: product.name,
      detail: `${product.code} · reorder at ${product.reorderLevel}`,
      status: `${product.available} left`,
    }, product.critical ? 2 : 3)),
  ];
  return ranked.sort((left, right) => left.order - right.order).map(({ item }) => item);
}

/** A backup older than this many days is shown under Needs attention. */
export const BACKUP_STALE_DAYS = 3;

/**
 * The backup line for Needs attention, or null when backups are fine. Backups only run once a recovery password is
 * set (Settings › Backup); an owner who never opens that page would otherwise have no copy of the shop's records.
 */
export function backupAttention(status: { keyReady: boolean; lastSuccess: { createdAt: string } | null; lastFailure: { at: string } | null } | null, now: Date): AttentionItem | null {
  if (!status) return null;
  const base = { id: 'backup', kind: 'backup' as const };
  if (!status.keyReady) return { ...base, severity: 'danger', title: 'Backups are off', detail: 'Set a recovery password in Settings', status: 'Set up' };
  const last = status.lastSuccess ? new Date(status.lastSuccess.createdAt) : null;
  if (status.lastFailure && (!last || new Date(status.lastFailure.at) > last)) return { ...base, severity: 'danger', title: 'The last backup failed', detail: 'See Settings › Backup', status: 'Check' };
  if (!last) return { ...base, severity: 'warning', title: 'No backup yet', detail: 'Back up from Settings', status: 'Back up' };
  const days = Math.floor((now.getTime() - last.getTime()) / 86_400_000);
  if (days >= BACKUP_STALE_DAYS) return { ...base, severity: 'warning', title: `No backup for ${days} days`, detail: 'Back up from Settings', status: 'Back up' };
  return null;
}
