import { alertBand, buildBatchRows, type ExpiryAlertBand, type ExpiryStatus } from '../../../inventory/batches.js';
import { fromPesewas, toPesewas } from '../../../inventory/sales.js';
import { summarizeStock, type StockStatus } from '../../../inventory/stock.js';
import {
  MOVEMENT_TYPES,
  type MovementType,
  type PaymentMethod,
  type Product,
  type ProductBatch,
  type SaleLine,
  type SaleRecord,
  type StockMovement,
} from '../../../inventory/types.js';
import { dayInRange, type DateRange } from '../../../lib/dateRange.js';
import { toIsoDate } from '../../../lib/format.js';
import { buildInventoryRows, summarizeInventory, type InventoryRow } from '../../Stock/utils/inventoryQuery.js';
import { saleDay, summarizeSales } from '../../Sales/utils/salesQuery.js';
import { soldItemName } from '../../../inventory/packaging.js';

/**
 * Report figures, worked out from the same shared records every other module uses: sales from the POS and
 * Sales history, products, batches and the stock ledger. Nothing here is stored or copied.
 *
 * Money is added up in whole pesewas. Revenue counts completed sales only, each sale once.
 * Cost of goods sold comes only from the batches a sale was actually allocated, at the cost recorded for each
 * batch. A sale without recorded batch allocations has no known cost: it counts towards revenue but is left out
 * of cost and profit, and the report says how much revenue that is, rather than guessing a cost.
 */

/* ---------- Sales ---------- */

export interface SalesReportFilter {
  range: DateRange;
  method: PaymentMethod | 'all';
  /** Restricts the report to one product's lines. */
  productId: string | 'all';
}

/** One completed sale as the report counts it (only the filtered product's lines when a product is chosen). */
export interface SaleFact {
  sale: SaleRecord;
  day: string;
  lines: SaleLine[];
  units: number;
  revenue: number;
  /** Null when any counted line has no recorded batch cost. */
  cogs: number | null;
}

/**
 * Cost of one sale line from its batch allocations, at each batch's recorded cost. Null when the line has no
 * allocations, or they do not account for every unit sold: its true cost is not known.
 */
export function lineCost(line: SaleLine): number | null {
  const allocated = line.allocations.reduce((total, allocation) => total + allocation.quantity, 0);
  if (line.allocations.length === 0 || allocated !== line.quantity) return null;
  return fromPesewas(line.allocations.reduce((total, allocation) => total + toPesewas(allocation.unitCost) * allocation.quantity, 0));
}

export function saleFacts(sales: SaleRecord[], filter: SalesReportFilter): SaleFact[] {
  const facts: SaleFact[] = [];
  for (const sale of sales) {
    // Only completed sales are revenue; pending, cancelled and refunded sales never count.
    if (sale.status !== 'Completed') continue;
    const day = saleDay(sale);
    if (!dayInRange(day, filter.range)) continue;
    if (filter.method !== 'all' && sale.paymentMethod !== filter.method) continue;
    const lines = filter.productId === 'all' ? sale.lines : sale.lines.filter((line) => line.productId === filter.productId);
    if (lines.length === 0) continue;
    const costs = lines.map(lineCost);
    facts.push({
      sale,
      day,
      lines,
      units: lines.reduce((total, line) => total + line.quantity, 0),
      // The whole sale's total, or the chosen product's line totals.
      revenue: filter.productId === 'all' ? sale.totalAmount : fromPesewas(lines.reduce((total, line) => total + toPesewas(line.lineTotal), 0)),
      cogs: costs.some((cost) => cost === null) ? null : fromPesewas(costs.reduce<number>((total, cost) => total + toPesewas(cost ?? 0), 0)),
    });
  }
  return facts;
}

export interface SalesReportSummary {
  revenue: number;
  transactions: number;
  /** Revenue ÷ transactions; 0 when there are none. */
  average: number;
  units: number;
  /** Sales whose batch costs are recorded, and the figures for them alone. */
  costed: { transactions: number; revenue: number; cogs: number; grossProfit: number; margin: number | null };
  /** Sales without recorded batch costs: in revenue, not in cost or profit. */
  uncosted: { transactions: number; revenue: number };
}

export function summarizeSalesReport(facts: SaleFact[]): SalesReportSummary {
  let revenue = 0; let units = 0; let costedRevenue = 0; let cogs = 0; let costedCount = 0; let uncostedRevenue = 0;
  for (const fact of facts) {
    const amount = toPesewas(fact.revenue);
    revenue += amount;
    units += fact.units;
    if (fact.cogs === null) uncostedRevenue += amount;
    else { costedCount += 1; costedRevenue += amount; cogs += toPesewas(fact.cogs); }
  }
  const grossProfit = costedRevenue - cogs;
  return {
    revenue: fromPesewas(revenue),
    transactions: facts.length,
    average: facts.length === 0 ? 0 : fromPesewas(Math.round(revenue / facts.length)),
    units,
    costed: {
      transactions: costedCount,
      revenue: fromPesewas(costedRevenue),
      cogs: fromPesewas(cogs),
      grossProfit: fromPesewas(grossProfit),
      margin: costedRevenue === 0 ? null : Math.round((grossProfit / costedRevenue) * 1000) / 10,
    },
    uncosted: { transactions: facts.length - costedCount, revenue: fromPesewas(uncostedRevenue) },
  };
}

export interface DailySalesRow {
  day: string;
  transactions: number;
  units: number;
  revenue: number;
  /** Null unless every sale that day has recorded batch costs. */
  cogs: number | null;
  grossProfit: number | null;
}

function* daysBetween(from: string, to: string): Generator<string> {
  const [year, month, day] = from.split('-').map(Number);
  for (let date = new Date(year!, month! - 1, day!); toIsoDate(date) <= to; date.setDate(date.getDate() + 1)) yield toIsoDate(date);
}

/** One row per calendar day of the range, quiet days included, oldest first. */
export function dailySales(facts: SaleFact[], range: DateRange, now: Date): DailySalesRow[] {
  const today = toIsoDate(now);
  const from = range.from || facts.reduce((min, fact) => (fact.day < min ? fact.day : min), today);
  const to = range.to && range.to < today ? range.to : today;
  const byDay = new Map<string, SaleFact[]>();
  for (const fact of facts) byDay.set(fact.day, [...(byDay.get(fact.day) ?? []), fact]);
  return [...daysBetween(from, to)].map((day) => {
    const summary = summarizeSalesReport(byDay.get(day) ?? []);
    const allCosted = summary.uncosted.transactions === 0;
    return {
      day,
      transactions: summary.transactions,
      units: summary.units,
      revenue: summary.revenue,
      cogs: allCosted ? summary.costed.cogs : null,
      grossProfit: allCosted ? summary.costed.grossProfit : null,
    };
  });
}

/* ---------- Product performance ---------- */

export interface ProductSalesRow {
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  revenue: number;
  transactions: number;
  /** Share of the revenue in the report, as a percentage to one decimal place. */
  share: number;
}

/** Every product that sold in the facts, by revenue then quantity. Names and SKUs are as sold. */
export function productSales(facts: SaleFact[]): ProductSalesRow[] {
  const totals = new Map<string, { name: string; sku: string; quantity: number; pesewas: number; sales: Set<string> }>();
  let all = 0;
  for (const fact of facts) {
    for (const line of fact.lines) {
      const current = totals.get(line.productId) ?? { name: soldItemName(line), sku: line.sku, quantity: 0, pesewas: 0, sales: new Set<string>() };
      current.quantity += line.quantity;
      current.pesewas += toPesewas(line.lineTotal);
      current.sales.add(fact.sale.id);
      totals.set(line.productId, current);
      all += toPesewas(line.lineTotal);
    }
  }
  return [...totals.entries()]
    .map(([productId, total]) => ({
      productId,
      name: total.name,
      sku: total.sku,
      quantity: total.quantity,
      revenue: fromPesewas(total.pesewas),
      transactions: total.sales.size,
      share: all === 0 ? 0 : Math.round((total.pesewas / all) * 1000) / 10,
    }))
    .sort((left, right) => right.revenue - left.revenue || right.quantity - left.quantity || left.name.localeCompare(right.name));
}

export const topByQuantity = (rows: ProductSalesRow[], limit = 10) =>
  [...rows].sort((left, right) => right.quantity - left.quantity || right.revenue - left.revenue || left.name.localeCompare(right.name)).slice(0, limit);
export const topByRevenue = (rows: ProductSalesRow[], limit = 10) => rows.slice(0, limit);

export interface LowSalesRow {
  productId: string;
  name: string;
  sku: string;
  quantity: number;
  revenue: number;
  /** Sellable units on hand now. */
  available: number;
}

/**
 * Active products that sold least in the period, including those that did not sell at all, slowest first.
 * Products with nothing sellable on hand are left out: they could not have sold.
 */
export function lowSales(rows: ProductSalesRow[], products: Product[], batches: ProductBatch[], now: Date, limit = 10): LowSalesRow[] {
  const sold = new Map(rows.map((row) => [row.productId, row]));
  return products
    .filter((product) => product.status === 'active')
    .map((product) => ({
      productId: product.id,
      name: product.name,
      sku: product.sku,
      quantity: sold.get(product.id)?.quantity ?? 0,
      revenue: sold.get(product.id)?.revenue ?? 0,
      available: summarizeStock(product, batches, now).available,
    }))
    .filter((row) => row.available > 0)
    .sort((left, right) => left.quantity - right.quantity || left.revenue - right.revenue || left.name.localeCompare(right.name))
    .slice(0, limit);
}

/* ---------- Inventory ---------- */

export interface InventoryReport {
  rows: InventoryRow[];
  summary: ReturnType<typeof summarizeInventory>;
  activeProducts: number;
  /** Units held in expired batches: not sellable and not valued. */
  expiredUnits: number;
}

/** Stock Management's own figures: sellable units and value exclude expired and empty batches. */
export function inventoryReport(products: Product[], batches: ProductBatch[], movements: StockMovement[], now: Date): InventoryReport {
  const rows = buildInventoryRows(products, batches, movements, now);
  return {
    rows,
    summary: summarizeInventory(rows),
    activeProducts: products.filter((product) => product.status === 'active').length,
    expiredUnits: rows.reduce((total, row) => total + row.stock.expiredQuantity, 0),
  };
}

export function filterInventoryRows(rows: InventoryRow[], filter: { productId: string | 'all'; stockStatus: StockStatus | 'all' }): InventoryRow[] {
  return rows.filter((row) => (filter.productId === 'all' || row.product.id === filter.productId) && (filter.stockStatus === 'all' || row.status === filter.stockStatus));
}

export interface MovementSummaryRow {
  type: MovementType;
  label: string;
  entries: number;
  quantityIn: number;
  quantityOut: number;
  net: number;
}

/** Ledger entries in the period, by movement type, in the ledger's own order of types. Every type is listed. */
export function movementSummary(movements: StockMovement[], range: DateRange, productId: string | 'all' = 'all'): MovementSummaryRow[] {
  const rows = new Map((Object.keys(MOVEMENT_TYPES) as MovementType[]).map((type) => [type, { type, label: MOVEMENT_TYPES[type], entries: 0, quantityIn: 0, quantityOut: 0, net: 0 }]));
  for (const movement of movements) {
    if (productId !== 'all' && movement.productId !== productId) continue;
    if (!dayInRange(toIsoDate(new Date(movement.at)), range)) continue;
    const row = rows.get(movement.type)!;
    row.entries += 1;
    row.quantityIn += movement.quantityIn;
    row.quantityOut += movement.quantityOut;
    row.net += movement.quantityIn - movement.quantityOut;
  }
  return [...rows.values()];
}

/* ---------- Expiry ---------- */

export interface ExpiryReportRow {
  batchId: string;
  productId: string;
  name: string;
  sku: string;
  batchNumber: string | null;
  quantity: number;
  expiryDate: string;
  daysToExpiry: number;
  band: ExpiryAlertBand;
  status: ExpiryStatus;
  /** Remaining units at the batch's recorded cost. */
  value: number;
}

/**
 * Batches still holding stock that have expired or expire within the outer warning window (90 days by default), worked out from today's date
 * with Batch & Expiry's own bands. Bands do not overlap; earliest expiry first.
 */
export function expiryReport(products: Product[], batches: ProductBatch[], now: Date): ExpiryReportRow[] {
  return buildBatchRows(batches, products, now)
    .flatMap((row) => {
      if (row.batch.quantity <= 0 || row.daysToExpiry === null || !row.batch.expiryDate) return [];
      const band = alertBand(row.daysToExpiry);
      if (!band) return [];
      return [{
        batchId: row.batch.id,
        productId: row.batch.productId,
        name: row.product?.name ?? 'Unknown product',
        sku: row.product?.sku ?? '—',
        batchNumber: row.batch.batchNumber,
        quantity: row.batch.quantity,
        expiryDate: row.batch.expiryDate,
        daysToExpiry: row.daysToExpiry,
        band,
        status: row.status,
        value: fromPesewas(toPesewas(row.batch.unitCost) * row.batch.quantity),
      }];
    })
    .sort((left, right) => left.daysToExpiry - right.daysToExpiry || left.name.localeCompare(right.name));
}

export function expiryBandCounts(rows: ExpiryReportRow[]): Record<ExpiryAlertBand, { batches: number; units: number; value: number }> {
  const counts = { expired: { batches: 0, units: 0, value: 0 }, 'within-30': { batches: 0, units: 0, value: 0 }, 'within-60': { batches: 0, units: 0, value: 0 }, 'within-90': { batches: 0, units: 0, value: 0 } };
  for (const row of rows) {
    const band = counts[row.band];
    band.batches += 1;
    band.units += row.quantity;
    band.value = fromPesewas(toPesewas(band.value) + toPesewas(row.value));
  }
  return counts;
}

/* ---------- Payments ---------- */

export interface PaymentMethodRow {
  method: PaymentMethod;
  transactions: number;
  amount: number;
  /** Share of revenue, as a percentage to one decimal place. */
  share: number;
  average: number;
}

/** Cash and Mobile Money, worked out with Sales history's own summary. */
export function paymentReport(facts: SaleFact[]): { rows: PaymentMethodRow[]; revenue: number; transactions: number; retired: { amount: number; count: number } } {
  const summary = summarizeSales(facts.map((fact) => fact.sale));
  const total = toPesewas(summary.revenue);
  const rows = (Object.keys(summary.byMethod) as PaymentMethod[]).map((method) => {
    const { amount, count } = summary.byMethod[method];
    return {
      method,
      transactions: count,
      amount,
      share: total === 0 ? 0 : Math.round((toPesewas(amount) / total) * 1000) / 10,
      average: count === 0 ? 0 : fromPesewas(Math.round(toPesewas(amount) / count)),
    };
  });
  return { rows, revenue: summary.revenue, transactions: summary.transactions, retired: summary.retired };
}

export interface DailyPaymentRow {
  day: string;
  cash: number;
  cashCount: number;
  momo: number;
  momoCount: number;
}

export function dailyPayments(facts: SaleFact[], range: DateRange, now: Date): DailyPaymentRow[] {
  return dailySales(facts, range, now).map(({ day }) => {
    const sales = facts.filter((fact) => fact.day === day).map((fact) => fact.sale);
    const { byMethod } = summarizeSales(sales);
    return { day, cash: byMethod.Cash.amount, cashCount: byMethod.Cash.count, momo: byMethod['Mobile Money'].amount, momoCount: byMethod['Mobile Money'].count };
  });
}

