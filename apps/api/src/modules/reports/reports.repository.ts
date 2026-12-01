import { Prisma, type PrismaClient } from '@pos/database';
import { localDay, sqlDay, toDate } from '../../database/sql.js';
import type { InventoryProductRowDto, MovementReportRowDto, ProductSalesRowDto, SalePaymentMethod, SalesFiguresDto, SaleTransactionRowDto } from '@pos/shared-types';

/**
 * Report queries. Every total is added up by SQLite from the recorded rows (money is stored to 4 decimal places
 * and each figure is rounded back to them on reading, so binary fractions never show): sales and their items as charged, each unit's batch cost from sale_item_allocations, payments as
 * confirmed, batches at their own cost, and the stock movement ledger. Nothing is priced at today's prices.
 * Raw SQL is Prisma's tagged template: every value is a bound parameter; the only spliced fragments
 * (grouping and ORDER BY) come from fixed lists in this file.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export interface SalesFilter {
  gte: Date;
  lt: Date;
  /** Business time zone's offset from UTC, for grouping by local day. */
  offsetMinutes: number;
  method?: SalePaymentMethod | undefined;
  productId?: string | undefined;
}

export const num = (value: unknown) => Number(value ?? 0);
/** A figure from SQLite: whole numbers may arrive as bigint, money as a binary fraction; rounded to the stored 4 places. */
export const dec = (value: unknown) => new Prisma.Decimal(typeof value === 'bigint' ? value.toString() : ((value ?? 0) as Prisma.Decimal.Value)).toDecimalPlaces(4);
export const money = (value: unknown) => dec(value).toFixed(2);
const isoDay = (value: unknown) => (value instanceof Date ? value.toISOString().slice(0, 10) : String(value ?? '').slice(0, 10));
const methodOf = (value: unknown): SalePaymentMethod | null => (value === 'CASH' ? 'cash' : value === 'MOMO' ? 'momo' : null);

/** Completed sales in the range (optionally paid by one method): the set every sales figure starts from. */
function salesInRange(alias: string, filter: SalesFilter): Prisma.Sql {
  const t = Prisma.raw(alias);
  const byMethod = filter.method ? Prisma.sql`AND EXISTS (SELECT 1 FROM payments pf WHERE pf.saleId = ${t}.id AND pf.method = ${filter.method === 'cash' ? 'CASH' : 'MOMO'})` : Prisma.empty;
  return Prisma.sql`${t}.status = 'COMPLETED' AND ${t}.soldAt >= ${filter.gte} AND ${t}.soldAt < ${filter.lt} ${byMethod}`;
}

/** Per sale item: the cost of its units at the cost of the batches they came from (range-limited). */
function itemCosts(filter: SalesFilter): Prisma.Sql {
  return Prisma.sql`SELECT a.saleItemId, CAST(SUM(a.quantity * a.unitCost) AS REAL) AS cost
    FROM sale_item_allocations a JOIN sale_items ia ON ia.id = a.saleItemId JOIN sales sa ON sa.id = ia.saleId
    WHERE ${salesInRange('sa', filter)} GROUP BY a.saleItemId`;
}

/**
 * One row per completed sale in the range: its figures as charged and its cost at batch cost. Built from
 * per-sale aggregates joined once (no per-row subqueries), so it stays fast on long histories.
 */
export function saleFacts(filter: SalesFilter): Prisma.Sql {
  const day = localDay(Prisma.sql`s.soldAt`, filter.offsetMinutes);
  const payments = Prisma.sql`SELECT p.saleId, MIN(p.method) AS method, CAST(SUM(CASE WHEN p.status = 'CONFIRMED' THEN p.amount ELSE 0 END) AS REAL) AS collected
    FROM payments p JOIN sales sp ON sp.id = p.saleId WHERE ${salesInRange('sp', filter)} GROUP BY p.saleId`;
  if (filter.productId) {
    // One product's lines only: its line totals are its sales (sales are paid in full, so also collected).
    return Prisma.sql`
      SELECT s.id, s.receiptNumber, s.soldAt, ${day} AS day, MIN(pm.method) AS method,
        CAST(SUM(i.lineTotal) AS REAL) AS grossSales, 0.0 AS discounts, CAST(SUM(i.lineTotal) AS REAL) AS netSales, CAST(SUM(i.lineTotal) AS REAL) AS collected,
        SUM(i.quantity) AS units, CAST(COALESCE(SUM(c.cost), 0) AS REAL) AS cogs
      FROM sales s
        JOIN sale_items i ON i.saleId = s.id AND i.productId = ${filter.productId}
        LEFT JOIN (${itemCosts(filter)}) AS c ON c.saleItemId = i.id
        LEFT JOIN (${payments}) AS pm ON pm.saleId = s.id
      WHERE ${salesInRange('s', filter)}
      GROUP BY s.id, s.receiptNumber, s.soldAt`;
  }
  const items = Prisma.sql`SELECT i.saleId, SUM(i.quantity) AS units, CAST(COALESCE(SUM(c.cost), 0) AS REAL) AS cogs
    FROM sale_items i JOIN sales si ON si.id = i.saleId LEFT JOIN (${itemCosts(filter)}) AS c ON c.saleItemId = i.id
    WHERE ${salesInRange('si', filter)} GROUP BY i.saleId`;
  return Prisma.sql`
    SELECT s.id, s.receiptNumber, s.soldAt, ${day} AS day, pm.method,
      s.subtotal AS grossSales, s.discountTotal AS discounts, s.totalAmount AS netSales,
      CAST(COALESCE(pm.collected, 0) AS REAL) AS collected, COALESCE(it.units, 0) AS units, CAST(COALESCE(it.cogs, 0) AS REAL) AS cogs
    FROM sales s
      LEFT JOIN (${payments}) AS pm ON pm.saleId = s.id
      LEFT JOIN (${items}) AS it ON it.saleId = s.id
    WHERE ${salesInRange('s', filter)}`;
}

const FIGURE_COLUMNS = Prisma.sql`COUNT(*) AS transactions, COALESCE(SUM(f.units), 0) AS units, CAST(COALESCE(SUM(f.grossSales), 0) AS REAL) AS grossSales,
  CAST(COALESCE(SUM(f.discounts), 0) AS REAL) AS discounts, CAST(COALESCE(SUM(f.netSales), 0) AS REAL) AS netSales, CAST(COALESCE(SUM(f.collected), 0) AS REAL) AS collected, CAST(COALESCE(SUM(f.cogs), 0) AS REAL) AS cogs`;

interface FigureRow { transactions: unknown; units: unknown; grossSales: unknown; discounts: unknown; netSales: unknown; collected: unknown; cogs: unknown }

export function figures(row: FigureRow | undefined): SalesFiguresDto {
  const transactions = num(row?.transactions);
  const net = dec(row?.netSales);
  const cogs = dec(row?.cogs);
  const profit = net.minus(cogs);
  return {
    transactions,
    units: num(row?.units),
    grossSales: money(row?.grossSales),
    discounts: money(row?.discounts),
    netSales: net.toFixed(2),
    collected: money(row?.collected),
    outstanding: net.minus(dec(row?.collected)).toFixed(2),
    cogs: cogs.toFixed(2),
    grossProfit: profit.toFixed(2),
    margin: net.isZero() ? null : profit.dividedBy(net).times(100).toDecimalPlaces(1).toNumber(),
    averageSale: transactions === 0 ? null : net.dividedBy(transactions).toFixed(2),
  };
}

export async function salesSummary(db: Db, filter: SalesFilter): Promise<SalesFiguresDto> {
  const rows = await db.$queryRaw<FigureRow[]>`SELECT ${FIGURE_COLUMNS} FROM (${saleFacts(filter)}) AS f`;
  return figures(rows[0]);
}

const PERIOD: Record<'day' | 'week' | 'month', Prisma.Sql> = {
  day: Prisma.sql`f.day`,
  // The Monday of the week: strftime('%w') counts from Sunday = 0.
  week: Prisma.sql`date(f.day, '-' || ((CAST(strftime('%w', f.day) AS INTEGER) + 6) % 7) || ' days')`,
  month: Prisma.sql`strftime('%Y-%m', f.day)`,
};

export async function salesByPeriod(db: Db, filter: SalesFilter, groupBy: 'day' | 'week' | 'month'): Promise<Map<string, SalesFiguresDto>> {
  const rows = await db.$queryRaw<Array<FigureRow & { period: string }>>`
    SELECT ${PERIOD[groupBy]} AS period, ${FIGURE_COLUMNS} FROM (${saleFacts(filter)}) AS f GROUP BY period`;
  return new Map(rows.map((row) => [String(row.period), figures(row)]));
}

export async function saleTransactions(db: Db, filter: SalesFilter, page: number, pageSize: number): Promise<{ items: SaleTransactionRowDto[]; total: number }> {
  const facts = saleFacts(filter);
  const [rows, counted] = await Promise.all([
    db.$queryRaw<Array<{ id: string; receiptNumber: string; soldAt: unknown; method: unknown; units: unknown; grossSales: unknown; discounts: unknown; netSales: unknown; cogs: unknown }>>`
      SELECT f.id, f.receiptNumber, f.soldAt, f.method, f.units, f.grossSales, f.discounts, f.netSales, f.cogs FROM (${facts}) AS f
      ORDER BY f.soldAt DESC, f.receiptNumber DESC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    db.$queryRaw<Array<{ total: unknown }>>`SELECT COUNT(*) AS total FROM (${facts}) AS f`,
  ]);
  return {
    items: rows.map((row) => ({
      id: row.id, receiptNumber: row.receiptNumber, soldAt: toDate(row.soldAt)!.toISOString(), method: methodOf(row.method), units: num(row.units),
      grossSales: money(row.grossSales), discounts: money(row.discounts), netSales: money(row.netSales), cogs: money(row.cogs), grossProfit: dec(row.netSales).minus(dec(row.cogs)).toFixed(2),
    })),
    total: num(counted[0]?.total),
  };
}

/* ---------- Payments ---------- */

export async function paymentsByMethod(db: Db, filter: SalesFilter) {
  const facts = saleFacts({ ...filter, productId: undefined });
  const [methods, days] = await Promise.all([
    db.$queryRaw<Array<{ method: unknown; transactions: unknown; amount: unknown }>>`
      SELECT f.method, COUNT(*) AS transactions, CAST(COALESCE(SUM(f.collected), 0) AS REAL) AS amount FROM (${facts}) AS f GROUP BY f.method`,
    db.$queryRaw<Array<{ day: unknown; cash: unknown; momo: unknown; cashTransactions: unknown; momoTransactions: unknown }>>`
      SELECT f.day AS day,
        CAST(COALESCE(SUM(CASE WHEN f.method = 'CASH' THEN f.collected ELSE 0 END), 0) AS REAL) AS cash,
        CAST(COALESCE(SUM(CASE WHEN f.method = 'MOMO' THEN f.collected ELSE 0 END), 0) AS REAL) AS momo,
        SUM(CASE WHEN f.method = 'CASH' THEN 1 ELSE 0 END) AS cashTransactions,
        SUM(CASE WHEN f.method = 'MOMO' THEN 1 ELSE 0 END) AS momoTransactions
      FROM (${facts}) AS f GROUP BY day`,
  ]);
  return {
    methods: methods.map((row) => ({ method: methodOf(row.method), transactions: num(row.transactions), amount: dec(row.amount) })),
    days: new Map(days.map((row) => [String(row.day), { cash: money(row.cash), momo: money(row.momo), cashTransactions: num(row.cashTransactions), momoTransactions: num(row.momoTransactions) }])),
  };
}

/* ---------- Products ---------- */

/** Sellable stock and its value per product, the same rule as the inventory screens and the till. */
function stockByProduct(today: string): Prisma.Sql {
  return Prisma.sql`SELECT b.productId,
      COALESCE(SUM(CASE WHEN b.status = 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}) THEN b.quantityRemaining ELSE 0 END), 0) AS available,
      CAST(COALESCE(SUM(CASE WHEN b.status = 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}) THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS value
    FROM product_batches b WHERE b.quantityRemaining > 0 GROUP BY b.productId`;
}

/** Sales per product in the range, at the prices charged and the batch costs of the units sold. */
function productSalesSql(filter: SalesFilter): Prisma.Sql {
  return Prisma.sql`
    SELECT i.productId, MAX(i.productName) AS name, MAX(i.sku) AS sku, MAX(i.packaging) AS packaging, MAX(p.status) AS status,
      COUNT(DISTINCT i.saleId) AS transactions, SUM(i.quantity) AS units, CAST(SUM(i.lineTotal) AS REAL) AS netSales, CAST(COALESCE(SUM(c.cost), 0) AS REAL) AS cogs
    FROM sale_items i JOIN sales s ON s.id = i.saleId JOIN products p ON p.id = i.productId
      LEFT JOIN (${itemCosts(filter)}) AS c ON c.saleItemId = i.id
    WHERE ${salesInRange('s', filter)}
    GROUP BY i.productId`;
}

type ProductRow = { productId: string; name: string; sku: string; packaging: string | null; status: string; transactions: unknown; units: unknown; netSales: unknown; cogs: unknown };

function productRow(row: ProductRow, totalNet: Prisma.Decimal): ProductSalesRowDto {
  const net = dec(row.netSales);
  const cogs = dec(row.cogs);
  const profit = net.minus(cogs);
  return {
    productId: row.productId, name: row.name, sku: row.sku, packaging: row.packaging, status: row.status === 'ACTIVE' ? 'active' : 'inactive',
    transactions: num(row.transactions), units: num(row.units), netSales: net.toFixed(2), cogs: cogs.toFixed(2), grossProfit: profit.toFixed(2),
    margin: net.isZero() ? null : profit.dividedBy(net).times(100).toDecimalPlaces(1).toNumber(),
    share: totalNet.isZero() ? 0 : net.dividedBy(totalNet).times(100).toDecimalPlaces(1).toNumber(),
  };
}

const PRODUCT_ORDER: Record<'quantity' | 'revenue' | 'profit', Prisma.Sql> = {
  quantity: Prisma.sql`x.units DESC, x.netSales DESC`,
  revenue: Prisma.sql`x.netSales DESC, x.units DESC`,
  profit: Prisma.sql`(x.netSales - x.cogs) DESC, x.netSales DESC`,
};

export async function productSales(db: Db, filter: SalesFilter, sort: 'quantity' | 'revenue' | 'profit', page: number, pageSize: number) {
  const grouped = productSalesSql(filter);
  const [rows, totals] = await Promise.all([
    db.$queryRaw<ProductRow[]>`SELECT * FROM (${grouped}) AS x ORDER BY ${PRODUCT_ORDER[sort]}, x.name ASC, x.productId ASC LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    db.$queryRaw<Array<{ products: unknown; units: unknown; netSales: unknown }>>`SELECT COUNT(*) AS products, COALESCE(SUM(x.units), 0) AS units, CAST(COALESCE(SUM(x.netSales), 0) AS REAL) AS netSales FROM (${grouped}) AS x`,
  ]);
  const totalNet = dec(totals[0]?.netSales);
  return { items: rows.map((row) => productRow(row, totalNet)), total: num(totals[0]?.products), totals: { units: num(totals[0]?.units), netSales: totalNet.toFixed(2) } };
}

/** Sold in the range but fewest units first, among products that still have sellable stock. */
export async function slowMoving(db: Db, filter: SalesFilter, today: string, limit: number) {
  const grouped = productSalesSql(filter);
  const [rows, totals] = await Promise.all([
    db.$queryRaw<Array<ProductRow & { available: unknown }>>`
      SELECT x.*, st.available FROM (${grouped}) AS x JOIN (${stockByProduct(today)}) AS st ON st.productId = x.productId
      WHERE st.available > 0 ORDER BY x.units ASC, x.netSales ASC, x.name ASC LIMIT ${limit}`,
    db.$queryRaw<Array<{ netSales: unknown }>>`SELECT CAST(COALESCE(SUM(x.netSales), 0) AS REAL) AS netSales FROM (${grouped}) AS x`,
  ]);
  const totalNet = dec(totals[0]?.netSales);
  return rows.map((row) => ({ ...productRow(row, totalNet), available: num(row.available) }));
}

/** Active products with sellable stock and no completed sale in the range (largest stock value first). */
export async function noSales(db: Db, filter: SalesFilter, today: string, limit: number) {
  const where = Prisma.sql`p.status = 'ACTIVE' AND st.available > 0 AND NOT EXISTS (
    SELECT 1 FROM sale_items i JOIN sales s ON s.id = i.saleId WHERE i.productId = p.id AND s.status = 'COMPLETED' AND s.soldAt >= ${filter.gte} AND s.soldAt < ${filter.lt})`;
  const [rows, counted] = await Promise.all([
    db.$queryRaw<Array<{ productId: string; name: string; sku: string; available: unknown; value: unknown; lastSoldAt: unknown }>>`
      SELECT p.id AS productId, p.name, p.sku, st.available, st.value,
        (SELECT MAX(s2.soldAt) FROM sale_items i2 JOIN sales s2 ON s2.id = i2.saleId WHERE i2.productId = p.id AND s2.status = 'COMPLETED') AS lastSoldAt
      FROM products p JOIN (${stockByProduct(today)}) AS st ON st.productId = p.id
      WHERE ${where} ORDER BY st.value DESC, p.name ASC LIMIT ${limit}`,
    db.$queryRaw<Array<{ total: unknown }>>`SELECT COUNT(*) AS total FROM products p JOIN (${stockByProduct(today)}) AS st ON st.productId = p.id WHERE ${where}`,
  ]);
  return {
    items: rows.map((row) => ({ productId: row.productId, name: row.name, sku: row.sku, available: num(row.available), value: money(row.value), lastSoldAt: toDate(row.lastSoldAt)?.toISOString() ?? null })),
    total: num(counted[0]?.total),
  };
}

/* ---------- Inventory ---------- */

export const VALUATION_METHOD = 'Batch cost: each batch at its own recorded unit cost (a lot received more than once at the weighted average of its deliveries). Sellable stock only; expired and quarantined or recalled stock are valued separately.';

function inventorySql(today: string, productId?: string): Prisma.Sql {
  const sellable = Prisma.sql`b.status = 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)})`;
  return Prisma.sql`
    SELECT p.id AS productId, p.name, p.sku, p.unit, p.status, p.reorderLevel,
      COALESCE(SUM(b.quantityRemaining), 0) AS onHand,
      COALESCE(SUM(CASE WHEN ${sellable} THEN b.quantityRemaining ELSE 0 END), 0) AS available,
      COALESCE(SUM(CASE WHEN b.expiryDate < ${sqlDay(today)} THEN b.quantityRemaining ELSE 0 END), 0) AS expired,
      COALESCE(SUM(CASE WHEN b.status <> 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}) THEN b.quantityRemaining ELSE 0 END), 0) AS restricted,
      CAST(COALESCE(SUM(CASE WHEN ${sellable} THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS value,
      CAST(COALESCE(SUM(CASE WHEN b.expiryDate < ${sqlDay(today)} THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS expiredValue,
      CAST(COALESCE(SUM(CASE WHEN b.status <> 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}) THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS restrictedValue
    FROM products p LEFT JOIN product_batches b ON b.productId = p.id AND b.quantityRemaining > 0
    ${productId ? Prisma.sql`WHERE p.id = ${productId}` : Prisma.empty}
    GROUP BY p.id, p.name, p.sku, p.unit, p.status, p.reorderLevel`;
}

/** Active products, and inactive ones still holding stock (it must be valued). */
const LISTED = Prisma.sql`(x.status = 'ACTIVE' OR x.onHand > 0)`;
const STOCK_STATUS: Record<'in-stock' | 'low-stock' | 'out-of-stock', Prisma.Sql> = {
  'out-of-stock': Prisma.sql`x.available = 0`,
  'low-stock': Prisma.sql`x.available > 0 AND x.available <= x.reorderLevel`,
  'in-stock': Prisma.sql`x.available > x.reorderLevel`,
};

export async function inventoryReport(db: Db, today: string, query: { productId?: string | undefined; stock?: 'in-stock' | 'low-stock' | 'out-of-stock' | undefined; page: number; pageSize: number }) {
  const all = inventorySql(today);
  const filtered = Prisma.sql`SELECT * FROM (${inventorySql(today, query.productId)}) AS x WHERE ${LISTED} ${query.stock ? Prisma.sql`AND ${STOCK_STATUS[query.stock]}` : Prisma.empty}`;
  type Row = { productId: string; name: string; sku: string; unit: string; status: string; reorderLevel: number; onHand: unknown; available: unknown; expired: unknown; restricted: unknown; value: unknown; expiredValue: unknown };
  const [rows, counted, summary] = await Promise.all([
    db.$queryRaw<Row[]>`SELECT * FROM (${filtered}) AS y ORDER BY y.name ASC, y.productId ASC LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
    db.$queryRaw<Array<{ total: unknown }>>`SELECT COUNT(*) AS total FROM (${filtered}) AS y`,
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT COUNT(*) AS products, COALESCE(SUM(x.onHand), 0) AS onHand, COALESCE(SUM(x.available), 0) AS available,
        CAST(COALESCE(SUM(x.value), 0) AS REAL) AS value, CAST(COALESCE(SUM(x.expiredValue), 0) AS REAL) AS expiredValue, CAST(COALESCE(SUM(x.restrictedValue), 0) AS REAL) AS restrictedValue,
        COALESCE(SUM(CASE WHEN x.status = 'ACTIVE' AND ${STOCK_STATUS['low-stock']} THEN 1 ELSE 0 END), 0) AS lowStock,
        COALESCE(SUM(CASE WHEN x.status = 'ACTIVE' AND ${STOCK_STATUS['out-of-stock']} THEN 1 ELSE 0 END), 0) AS outOfStock
      FROM (${all}) AS x WHERE ${LISTED}`,
  ]);
  const s = summary[0] ?? {};
  return {
    items: rows.map((row): InventoryProductRowDto => {
      const available = num(row.available);
      return {
        productId: row.productId, name: row.name, sku: row.sku, unit: row.unit, status: row.status === 'ACTIVE' ? 'active' : 'inactive', reorderLevel: row.reorderLevel,
        onHand: num(row.onHand), available, expired: num(row.expired), restricted: num(row.restricted), value: money(row.value), expiredValue: money(row.expiredValue),
        stockStatus: available === 0 ? 'out-of-stock' : available <= row.reorderLevel ? 'low-stock' : 'in-stock',
      };
    }),
    total: num(counted[0]?.total),
    summary: {
      products: num(s.products), onHand: num(s.onHand), available: num(s.available), value: money(s.value), expiredValue: money(s.expiredValue),
      restrictedValue: money(s.restrictedValue), lowStock: num(s.lowStock), outOfStock: num(s.outOfStock),
    },
  };
}

/** The lowest stock first: active products at or below their reorder level (out of stock included). */
export async function lowStockList(db: Db, today: string, limit: number) {
  const rows = await db.$queryRaw<Array<{ productId: string; name: string; sku: string; available: unknown; reorderLevel: number }>>`
    SELECT x.productId, x.name, x.sku, x.available, x.reorderLevel FROM (${inventorySql(today)}) AS x
    WHERE x.status = 'ACTIVE' AND x.available <= x.reorderLevel ORDER BY x.available ASC, x.name ASC LIMIT ${limit}`;
  return rows.map((row) => ({ productId: row.productId, name: row.name, sku: row.sku, available: num(row.available), reorderLevel: row.reorderLevel }));
}

/* ---------- Stock movements ---------- */

export async function movementReport(db: Db, range: { gte: Date; lt: Date }, query: { productId?: string | undefined; page: number; pageSize: number }) {
  const grouped = Prisma.sql`
    SELECT m.productId, p.name, p.sku, p.unit,
      SUM(CASE WHEN m.type = 'STOCK_RECEIVED' THEN m.quantityIn ELSE 0 END) AS received,
      SUM(CASE WHEN m.type = 'STOCK_ADJUSTMENT_INCREASE' THEN m.quantityIn ELSE 0 END) AS adjustedIn,
      SUM(CASE WHEN m.type = 'STOCK_ADJUSTMENT_DECREASE' THEN m.quantityOut ELSE 0 END) AS adjustedOut,
      SUM(CASE WHEN m.type = 'SALE' THEN m.quantityOut ELSE 0 END) AS sold,
      SUM(m.quantityIn) - SUM(m.quantityOut) AS net,
      COUNT(*) AS movements,
      CAST(COALESCE(SUM(CASE WHEN m.type = 'STOCK_RECEIVED' THEN m.quantityIn * COALESCE(m.unitCost, 0) ELSE 0 END), 0) AS REAL) AS receivedValue
    FROM inventory_movements m JOIN products p ON p.id = m.productId
    WHERE m.occurredAt >= ${range.gte} AND m.occurredAt < ${range.lt} ${query.productId ? Prisma.sql`AND m.productId = ${query.productId}` : Prisma.empty}
    GROUP BY m.productId, p.name, p.sku, p.unit`;
  type Row = { productId: string; name: string; sku: string; unit: string; received: unknown; adjustedIn: unknown; adjustedOut: unknown; sold: unknown; net: unknown; movements: unknown };
  const [rows, totals] = await Promise.all([
    db.$queryRaw<Row[]>`SELECT * FROM (${grouped}) AS x ORDER BY x.name ASC, x.productId ASC LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
    db.$queryRaw<Array<Record<string, unknown>>>`
      SELECT COUNT(*) AS products, COALESCE(SUM(x.received), 0) AS received, COALESCE(SUM(x.adjustedIn), 0) AS adjustedIn, COALESCE(SUM(x.adjustedOut), 0) AS adjustedOut,
        COALESCE(SUM(x.sold), 0) AS sold, COALESCE(SUM(x.net), 0) AS net, COALESCE(SUM(x.movements), 0) AS movements, CAST(COALESCE(SUM(x.receivedValue), 0) AS REAL) AS receivedValue
      FROM (${grouped}) AS x`,
  ]);
  const t = totals[0] ?? {};
  return {
    items: rows.map((row): MovementReportRowDto => ({
      productId: row.productId, name: row.name, sku: row.sku, unit: row.unit, received: num(row.received), adjustedIn: num(row.adjustedIn),
      adjustedOut: num(row.adjustedOut), sold: num(row.sold), net: num(row.net), movements: num(row.movements),
    })),
    total: num(t.products),
    totals: { received: num(t.received), adjustedIn: num(t.adjustedIn), adjustedOut: num(t.adjustedOut), sold: num(t.sold), net: num(t.net), movements: num(t.movements), receivedValue: money(t.receivedValue) },
  };
}

export { isoDay, methodOf };
