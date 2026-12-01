import { Prisma, type PrismaClient } from '@pos/database';
import { sqlDay } from '../../database/sql.js';
import type {
  DashboardFigureDto, DashboardSummaryDto, ExpiryReportDto, FinancialReportDto, InventoryReportDto, MovementReportDto, PaymentsReportDto, ProductPerformanceDto,
  ProductSalesDto, ReportPreset, ReportRangeDto, SaleTransactionsDto, SalesFiguresDto, SalesOverviewDto, SalesReportDto,
} from '@pos/shared-types';
import type { BatchService } from '../batches/batches.service.js';
import { addDays, daysBetween } from '../batches/expiry.js';
import { defaultGrouping, periodKeys, previousRange, rangeInstants, resolveRange } from './range.js';
import * as repository from './reports.repository.js';
import type { InventoryQuery, MovementQuery, PerformanceQuery, ProductSalesQuery, RangeQuery, SalesQuery, TransactionsQuery } from './reports.schemas.js';

/**
 * Dashboard and reports. Every figure is worked out here from the database (the screens only display
 * it), for the business date and time zone, from the records as they were charged and costed:
 * - Gross sales: sales before discounts. Discounts: as recorded on each sale (none yet: no discount policy).
 * - Net sales: gross sales − discounts, what customers paid for. Collected: confirmed payments.
 * - Outstanding: net sales − collected (0 while every sale is paid in full at the till).
 * - Cost of goods sold: each unit at the cost of the batch it came from (sale_item_allocations).
 * - Gross profit: net sales − cost of goods sold. Revenue is never reported as profit.
 * Only completed sales count. No figure is cached, so nothing shown can be out of date.
 */

interface ReportsServiceOptions {
  database: () => Promise<PrismaClient>;
  batches: BatchService;
  now?: () => Date;
}

const EMPTY_FIGURES: SalesFiguresDto = repository.figures(undefined);

export class ReportsService {
  private readonly now: () => Date;

  constructor(private readonly options: ReportsServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private async setup(query: RangeQuery) {
    const db = await this.options.database();
    const context = await this.options.batches.businessContext(db);
    const range = resolveRange(query.range, context.today, context.timeZone, query);
    return { db, context, range, filter: { ...rangeInstants(range), method: query.method, productId: query.productId } as repository.SalesFilter };
  }

  async sales(query: SalesQuery): Promise<SalesReportDto> {
    const { db, range, filter } = await this.setup(query);
    const groupBy = query.groupBy ?? defaultGrouping(range);
    const [summary, periods] = await Promise.all([repository.salesSummary(db, filter), repository.salesByPeriod(db, filter, groupBy)]);
    return { range, groupBy, summary, periods: periodKeys(range, groupBy).map((period) => ({ period, ...(periods.get(period) ?? EMPTY_FIGURES) })) };
  }

  async transactions(query: TransactionsQuery): Promise<SaleTransactionsDto> {
    const { db, range, filter } = await this.setup(query);
    const { items, total } = await repository.saleTransactions(db, filter, query.page, query.pageSize);
    return { range, items, meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) } };
  }

  async productSales(query: ProductSalesQuery): Promise<ProductSalesDto> {
    const { db, range, filter } = await this.setup({ ...query, productId: undefined });
    const result = await repository.productSales(db, filter, query.sort, query.page, query.pageSize);
    return { range, totals: result.totals, items: result.items, meta: { page: query.page, pageSize: query.pageSize, total: result.total, totalPages: Math.max(1, Math.ceil(result.total / query.pageSize)) } };
  }

  async payments(query: RangeQuery): Promise<PaymentsReportDto> {
    const { db, range, filter } = await this.setup({ ...query, method: undefined, productId: undefined });
    const result = await repository.paymentsByMethod(db, filter);
    const total = result.methods.reduce((sum, row) => sum.plus(row.amount), new Prisma.Decimal(0));
    const methods = (['cash', 'momo'] as const).map((method) => {
      const row = result.methods.find((item) => item.method === method);
      const amount = row?.amount ?? new Prisma.Decimal(0);
      return { method, transactions: row?.transactions ?? 0, amount: amount.toFixed(2), share: total.isZero() ? 0 : amount.dividedBy(total).times(100).toDecimalPlaces(1).toNumber() };
    });
    return {
      range, methods,
      totals: { transactions: methods.reduce((sum, row) => sum + row.transactions, 0), amount: total.toFixed(2) },
      days: periodKeys(range, 'day').map((day) => ({ day, ...(result.days.get(day) ?? { cash: '0.00', momo: '0.00', cashTransactions: 0, momoTransactions: 0 }) })),
    };
  }

  async financial(query: RangeQuery): Promise<FinancialReportDto> {
    const { db, context, range, filter } = await this.setup({ ...query, method: undefined, productId: undefined });
    const before = previousRange(range);
    const [current, previous, stock] = await Promise.all([
      repository.salesSummary(db, filter),
      repository.salesSummary(db, { ...filter, ...rangeInstants({ ...before, timeZone: range.timeZone }) }),
      repository.inventoryReport(db, context.today, { page: 1, pageSize: 1 }),
    ]);
    return {
      range, current, previous, previousRange: before,
      stock: { valuationMethod: repository.VALUATION_METHOD, sellableValue: stock.summary.value, expiredValue: stock.summary.expiredValue, restrictedValue: stock.summary.restrictedValue },
    };
  }

  async inventory(query: InventoryQuery): Promise<InventoryReportDto> {
    const db = await this.options.database();
    const { today } = await this.options.batches.businessContext(db);
    const result = await repository.inventoryReport(db, today, query);
    return { valuationMethod: repository.VALUATION_METHOD, summary: result.summary, items: result.items, meta: { page: query.page, pageSize: query.pageSize, total: result.total, totalPages: Math.max(1, Math.ceil(result.total / query.pageSize)) } };
  }

  async movements(query: MovementQuery): Promise<MovementReportDto> {
    const { db, range } = await this.setup({ ...query, method: undefined });
    const result = await repository.movementReport(db, rangeInstants(range), query);
    return { range, totals: result.totals, items: result.items, meta: { page: query.page, pageSize: query.pageSize, total: result.total, totalPages: Math.max(1, Math.ceil(result.total / query.pageSize)) } };
  }

  /** Expired and expiring stock: the batch service's expiry report (one rule for expiry everywhere). */
  async expiry(): Promise<ExpiryReportDto> {
    return this.options.batches.expiryReport();
  }

  async performance(query: PerformanceQuery): Promise<ProductPerformanceDto> {
    const { db, context, range, filter } = await this.setup({ ...query, productId: undefined });
    const top = (sort: 'quantity' | 'revenue' | 'profit') => repository.productSales(db, filter, sort, 1, query.limit).then((result) => result.items);
    const [byQuantity, byRevenue, byProfit, slow, none, trend] = await Promise.all([
      top('quantity'), top('revenue'), top('profit'),
      repository.slowMoving(db, filter, context.today, query.limit),
      repository.noSales(db, filter, context.today, 50),
      query.productId ? repository.salesByPeriod(db, { ...filter, productId: query.productId }, 'day') : Promise.resolve(null),
    ]);
    return {
      range, topByQuantity: byQuantity, topByRevenue: byRevenue, topByProfit: byProfit, slowMoving: slow, noSales: none,
      trend: trend ? periodKeys(range, 'day').map((day) => ({ day, units: trend.get(day)?.units ?? 0, netSales: trend.get(day)?.netSales ?? '0.00' })) : null,
    };
  }

  /* ---------- Dashboard ---------- */

  async dashboard(): Promise<DashboardSummaryDto> {
    const db = await this.options.database();
    const context = await this.options.batches.businessContext(db);
    const presets: Array<[keyof DashboardSummaryDto['sales'], ReportPreset]> = [['today', 'today'], ['yesterday', 'yesterday'], ['thisWeek', 'thisWeek'], ['lastWeek', 'lastWeek'], ['thisMonth', 'thisMonth'], ['lastMonth', 'lastMonth']];
    const filterFor = (preset: ReportPreset) => rangeInstants(resolveRange(preset, context.today, context.timeZone));
    const horizon = Math.max(...context.warningDays);
    const [figures, todayPayments, outstanding, lastSale, stock, activeProducts, batchSummary, lowStock, expiring, expiringProducts] = await Promise.all([
      Promise.all(presets.map(([, preset]) => repository.salesSummary(db, filterFor(preset)))),
      repository.paymentsByMethod(db, filterFor('today')),
      db.$queryRaw<Array<{ outstanding: unknown }>>`
        SELECT (SELECT COALESCE(SUM(s.totalAmount), 0) FROM sales s WHERE s.status = 'COMPLETED')
          - CAST((SELECT COALESCE(SUM(p.amount), 0) FROM payments p JOIN sales s2 ON s2.id = p.saleId WHERE s2.status = 'COMPLETED' AND p.status = 'CONFIRMED') AS REAL) AS outstanding`,
      db.sale.findFirst({ where: { status: 'COMPLETED' }, orderBy: [{ soldAt: 'desc' }, { receiptNumber: 'desc' }], select: { id: true, receiptNumber: true, soldAt: true, totalAmount: true } }),
      repository.inventoryReport(db, context.today, { page: 1, pageSize: 1 }),
      db.product.count({ where: { status: 'ACTIVE' } }),
      this.options.batches.summary(),
      repository.lowStockList(db, context.today, 8),
      db.productBatch.findMany({
        where: { quantityRemaining: { gt: 0 }, expiryDate: { not: null, lte: new Date(`${addDays(context.today, horizon)}T00:00:00.000Z`) } },
        include: { product: { select: { name: true } } }, orderBy: [{ expiryDate: 'asc' }, { id: 'asc' }], take: 8,
      }),
      db.$queryRaw<Array<{ total: unknown }>>`SELECT COUNT(DISTINCT b.productId) AS total FROM product_batches b
        WHERE b.quantityRemaining > 0 AND b.expiryDate >= ${sqlDay(context.today)} AND b.expiryDate <= ${sqlDay(addDays(context.today, horizon))}`,
    ]);
    const short = (value: SalesFiguresDto): DashboardFigureDto => ({ netSales: value.netSales, transactions: value.transactions, grossProfit: value.grossProfit, units: value.units });
    const sales = Object.fromEntries(presets.map(([key], index) => [key, short(figures[index]!)])) as DashboardSummaryDto['sales'];
    const paid = (method: 'cash' | 'momo') => (todayPayments.methods.find((row) => row.method === method)?.amount ?? new Prisma.Decimal(0)).toFixed(2);
    return {
      today: context.today,
      asOf: this.now().toISOString(),
      sales,
      todayByMethod: { cash: paid('cash'), momo: paid('momo') },
      outstanding: repository.money(outstanding[0]?.outstanding),
      lastSale: lastSale ? { id: lastSale.id, receiptNumber: lastSale.receiptNumber, soldAt: lastSale.soldAt.toISOString(), totalAmount: lastSale.totalAmount.toFixed(2) } : null,
      inventory: {
        totalProducts: activeProducts, inStock: Math.max(0, activeProducts - stock.summary.outOfStock), onHand: stock.summary.onHand, available: stock.summary.available, value: stock.summary.value,
        lowStock: stock.summary.lowStock, outOfStock: stock.summary.outOfStock, expiredBatches: batchSummary.byState.expired, expiringBatches: batchSummary.byState.expiring,
        expiringProducts: repository.num(expiringProducts[0]?.total), horizonDays: horizon,
      },
      lowStock,
      expiring: expiring.map((batch) => {
        const expiryDate = batch.expiryDate!.toISOString().slice(0, 10);
        return { batchId: batch.id, productName: batch.product.name, batchNumber: batch.batchNumber, quantity: batch.quantityRemaining, expiryDate, daysRemaining: daysBetween(context.today, expiryDate) };
      }),
    };
  }

  /** Net sales, gross profit and transactions per day for the last `days` days (today included). */
  async salesOverview(days: number): Promise<SalesOverviewDto> {
    const db = await this.options.database();
    const context = await this.options.batches.businessContext(db);
    const range: ReportRangeDto = { preset: 'custom', from: addDays(context.today, -(days - 1)), to: context.today, today: context.today, timeZone: context.timeZone };
    const periods = await repository.salesByPeriod(db, rangeInstants(range), 'day');
    return {
      range,
      days: periodKeys(range, 'day').map((day) => {
        const value = periods.get(day) ?? EMPTY_FIGURES;
        return { day, netSales: value.netSales, grossProfit: value.grossProfit, transactions: value.transactions };
      }),
    };
  }

  async topProducts(query: { days: number; limit: number; sort: 'quantity' | 'revenue' | 'profit' }) {
    const db = await this.options.database();
    const context = await this.options.batches.businessContext(db);
    const range: ReportRangeDto = { preset: 'custom', from: addDays(context.today, -(query.days - 1)), to: context.today, today: context.today, timeZone: context.timeZone };
    const result = await repository.productSales(db, rangeInstants(range), query.sort, 1, query.limit);
    return { range, items: result.items };
  }
}
