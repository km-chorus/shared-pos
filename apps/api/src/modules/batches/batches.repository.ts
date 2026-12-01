import { Prisma, type PrismaClient } from '@pos/database';
import { likePattern, sqlDay, toDate } from '../../database/sql.js';
import type { BatchDetailDto, BatchProductDto, ExpiryBandDto, ExpiryState } from '@pos/shared-types';
import { receiptReferences, toBatchDto } from '../inventory/inventory.repository.js';
import { addDays, expiryInfo, unavailableReason } from './expiry.js';
import type { BatchListQuery } from './batches.schemas.js';

/**
 * Batch reads. Raw SQL is Prisma's tagged template: every value is a bound parameter, and the only spliced
 * fragments (ORDER BY) come from the fixed list below. Expiry is always judged against `today`, the
 * business date the service passes in.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export const batchProductSelect = {
  id: true, name: true, sku: true, unit: true, status: true, trackBatches: true, trackExpiry: true, reorderLevel: true, sellingPrice: true,
  genericName: true, dosageForm: true, dosageStrength: true, productType: true, packagingAmount: true, packagingUnit: true,
} satisfies Prisma.ProductSelect;

export type BatchWithProduct = Prisma.ProductBatchGetPayload<{ include: { product: { select: typeof batchProductSelect } } }>;

const isoDay = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const num = (value: unknown) => Number(value ?? 0);
const money = (value: unknown) => new Prisma.Decimal((value ?? 0) as Prisma.Decimal.Value).toFixed(2);

export function toBatchProduct(product: BatchWithProduct['product']): BatchProductDto {
  return {
    id: product.id, name: product.name, sku: product.sku, unit: product.unit,
    status: product.status === 'ACTIVE' ? 'active' : 'inactive',
    trackBatches: product.trackBatches, trackExpiry: product.trackExpiry, reorderLevel: product.reorderLevel,
    sellingPrice: product.sellingPrice.toFixed(2),
    genericName: product.genericName, dosageForm: product.dosageForm, dosageStrength: product.dosageStrength,
    productType: product.productType,
    packagingAmount: product.packagingAmount === null ? null : product.packagingAmount.toString(),
    packagingUnit: product.packagingUnit,
  };
}

export function toBatchDetail(row: BatchWithProduct, receiptReference: string | null, today: string, warningDays: readonly number[]): BatchDetailDto {
  const base = toBatchDto(row, receiptReference);
  const reason = unavailableReason({ quantityRemaining: row.quantityRemaining, expiryDate: base.expiryDate, status: row.status, productActive: row.product.status === 'ACTIVE' }, today);
  return {
    ...base,
    product: toBatchProduct(row.product),
    expiry: expiryInfo(base.expiryDate, today, warningDays),
    sellable: reason === null,
    unavailableReason: reason,
    value: row.unitCost.times(row.quantityRemaining).toFixed(2),
  };
}

export async function batchDetails(db: Db, rows: BatchWithProduct[], today: string, warningDays: readonly number[]): Promise<BatchDetailDto[]> {
  const references = await receiptReferences(db, rows.map((row) => row.id));
  return rows.map((row) => toBatchDetail(row, references.get(row.id) ?? null, today, warningDays));
}

/** Loads batches by id with their products, in the order given. */
export async function loadInOrder(db: Db, ids: string[], today: string, warningDays: readonly number[]): Promise<BatchDetailDto[]> {
  if (ids.length === 0) return [];
  const rows = await db.productBatch.findMany({ where: { id: { in: ids } }, include: { product: { select: batchProductSelect } } });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return batchDetails(db, ids.map((id) => byId.get(id)!).filter(Boolean), today, warningDays);
}

/** Sellable stock per product, the same rule as the inventory screens and the allocator. */
function sellableSum(alias: string, today: string): Prisma.Sql {
  const b = Prisma.raw(alias);
  return Prisma.sql`COALESCE(SUM(CASE WHEN ${b}.status = 'ACTIVE' AND (${b}.expiryDate IS NULL OR ${b}.expiryDate >= ${sqlDay(today)}) THEN ${b}.quantityRemaining ELSE 0 END), 0)`;
}

/** Active products whose sellable stock is at or below the reorder level. */
function lowStockProductIds(today: string): Prisma.Sql {
  return Prisma.sql`SELECT lp.id FROM products lp LEFT JOIN product_batches lb ON lb.productId = lp.id AND lb.quantityRemaining > 0
    WHERE lp.status = 'ACTIVE' GROUP BY lp.id, lp.reorderLevel HAVING ${sellableSum('lb', today)} <= lp.reorderLevel`;
}

export function stateCondition(state: ExpiryState, today: string, warningDays: readonly number[]): Prisma.Sql {
  const horizon = addDays(today, Math.max(...warningDays));
  switch (state) {
    case 'expired': return Prisma.sql`b.expiryDate < ${sqlDay(today)}`;
    case 'expiring': return Prisma.sql`(b.expiryDate >= ${sqlDay(today)} AND b.expiryDate <= ${sqlDay(horizon)})`;
    case 'in-date': return Prisma.sql`b.expiryDate > ${sqlDay(horizon)}`;
    default: return Prisma.sql`b.expiryDate IS NULL`;
  }
}

function listWhere(query: BatchListQuery, today: string, warningDays: readonly number[]): Prisma.Sql {
  const where: Prisma.Sql[] = [];
  if (!query.includeEmpty) where.push(Prisma.sql`b.quantityRemaining > 0`);
  if (query.productId) where.push(Prisma.sql`b.productId = ${query.productId}`);
  if (query.status) where.push(Prisma.sql`b.status = ${query.status.toUpperCase()}`);
  if (query.state) where.push(stateCondition(query.state as ExpiryState, today, warningDays));
  if (query.expiringWithin !== undefined) where.push(Prisma.sql`(b.expiryDate >= ${sqlDay(today)} AND b.expiryDate <= ${sqlDay(addDays(today, query.expiringWithin))})`);
  if (query.lowStock) where.push(Prisma.sql`b.productId IN (${lowStockProductIds(today)})`);
  if (query.search) {
    const pattern = likePattern(query.search);
    where.push(Prisma.sql`(p.name LIKE ${pattern} ESCAPE '\\' OR p.genericName LIKE ${pattern} ESCAPE '\\' OR p.sku LIKE ${pattern} ESCAPE '\\' OR b.batchNumber LIKE ${pattern} ESCAPE '\\' OR b.supplierName LIKE ${pattern} ESCAPE '\\')`);
  }
  // Received: the day (UTC, as stored) of the date-time, as text. Expiry: a date-only value, compared as the stored number.
  const received = query.dateField === 'received';
  const day = received ? Prisma.sql`date(b.receivedAt / 1000, 'unixepoch')` : Prisma.sql`b.expiryDate`;
  const bound = (value: string) => (received ? value : sqlDay(value));
  if (query.from) where.push(Prisma.sql`${day} >= ${bound(query.from)}`);
  if (query.to) where.push(Prisma.sql`${day} <= ${bound(query.to)}`);
  return where.length > 0 ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty;
}

/** Most urgent first: expired, expiring, in date, no expiry date. */
function stateRank(today: string, warningDays: readonly number[]): Prisma.Sql {
  const horizon = addDays(today, Math.max(...warningDays));
  return Prisma.sql`CASE WHEN b.expiryDate IS NULL THEN 3 WHEN b.expiryDate < ${sqlDay(today)} THEN 0 WHEN b.expiryDate <= ${sqlDay(horizon)} THEN 1 ELSE 2 END`;
}

function listOrder(query: BatchListQuery, today: string, warningDays: readonly number[]): Prisma.Sql {
  const dir = Prisma.raw(query.direction === 'desc' ? 'DESC' : 'ASC');
  // Missing dates always sort last; ties fall back to FEFO order and then the id, so pages never overlap.
  const tail = Prisma.raw('(b.expiryDate IS NULL) ASC, b.expiryDate ASC, b.receivedAt ASC, b.id ASC');
  const columns: Record<BatchListQuery['sort'], Prisma.Sql> = {
    expiryDate: Prisma.sql`(b.expiryDate IS NULL) ASC, b.expiryDate ${dir}`,
    manufactureDate: Prisma.sql`(b.manufactureDate IS NULL) ASC, b.manufactureDate ${dir}`,
    receivedAt: Prisma.sql`b.receivedAt ${dir}`,
    batchNumber: Prisma.sql`(b.batchNumber IS NULL) ASC, b.batchNumber ${dir}`,
    quantity: Prisma.sql`b.quantityRemaining ${dir}`,
    unitCost: Prisma.sql`b.unitCost ${dir}`,
    product: Prisma.sql`p.name ${dir}`,
    sku: Prisma.sql`p.sku ${dir}`,
    state: Prisma.sql`${stateRank(today, warningDays)} ${dir}`,
  };
  return Prisma.sql`ORDER BY ${columns[query.sort]}, ${tail}`;
}

export async function listBatchIds(db: Db, query: BatchListQuery, today: string, warningDays: readonly number[]): Promise<{ ids: string[]; total: number }> {
  const where = listWhere(query, today, warningDays);
  const [rows, counted] = await Promise.all([
    db.$queryRaw<{ id: string }[]>`SELECT b.id FROM product_batches b JOIN products p ON p.id = b.productId ${where} ${listOrder(query, today, warningDays)} LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
    db.$queryRaw<{ total: unknown }[]>`SELECT COUNT(*) AS total FROM product_batches b JOIN products p ON p.id = b.productId ${where}`,
  ]);
  return { ids: rows.map((row) => row.id), total: num(counted[0]?.total) };
}

/* ---------- Summary and expiry bands ---------- */

interface SummaryRow {
  withStockBatches: unknown; withStockUnits: unknown; withStockValue: unknown;
  sellableBatches: unknown; sellableUnits: unknown; sellableValue: unknown;
  expiredBatches: unknown; expiredUnits: unknown; expiredValue: unknown;
  restrictedBatches: unknown; restrictedUnits: unknown; restrictedValue: unknown;
  expiringBatches: unknown; inDateBatches: unknown; noExpiryBatches: unknown; noExpiryUnits: unknown;
}

export async function summaryFigures(db: Db, today: string, warningDays: readonly number[]) {
  const horizon = addDays(today, Math.max(...warningDays));
  const sellable = Prisma.sql`(b.status = 'ACTIVE' AND p.status = 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}))`;
  const [rows, dated, low] = await Promise.all([
    db.$queryRaw<SummaryRow[]>`
      SELECT COUNT(*) AS withStockBatches, COALESCE(SUM(b.quantityRemaining), 0) AS withStockUnits, CAST(COALESCE(SUM(b.quantityRemaining * b.unitCost), 0) AS REAL) AS withStockValue,
        COALESCE(SUM(CASE WHEN ${sellable} THEN 1 ELSE 0 END), 0) AS sellableBatches,
        COALESCE(SUM(CASE WHEN ${sellable} THEN b.quantityRemaining ELSE 0 END), 0) AS sellableUnits,
        CAST(COALESCE(SUM(CASE WHEN ${sellable} THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS sellableValue,
        COALESCE(SUM(CASE WHEN b.expiryDate < ${sqlDay(today)} THEN 1 ELSE 0 END), 0) AS expiredBatches,
        COALESCE(SUM(CASE WHEN b.expiryDate < ${sqlDay(today)} THEN b.quantityRemaining ELSE 0 END), 0) AS expiredUnits,
        CAST(COALESCE(SUM(CASE WHEN b.expiryDate < ${sqlDay(today)} THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS expiredValue,
        COALESCE(SUM(CASE WHEN b.status <> 'ACTIVE' THEN 1 ELSE 0 END), 0) AS restrictedBatches,
        COALESCE(SUM(CASE WHEN b.status <> 'ACTIVE' THEN b.quantityRemaining ELSE 0 END), 0) AS restrictedUnits,
        CAST(COALESCE(SUM(CASE WHEN b.status <> 'ACTIVE' THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS restrictedValue,
        COALESCE(SUM(CASE WHEN b.expiryDate >= ${sqlDay(today)} AND b.expiryDate <= ${sqlDay(horizon)} THEN 1 ELSE 0 END), 0) AS expiringBatches,
        COALESCE(SUM(CASE WHEN b.expiryDate > ${sqlDay(horizon)} THEN 1 ELSE 0 END), 0) AS inDateBatches,
        COALESCE(SUM(CASE WHEN b.expiryDate IS NULL THEN 1 ELSE 0 END), 0) AS noExpiryBatches,
        COALESCE(SUM(CASE WHEN b.expiryDate IS NULL THEN b.quantityRemaining ELSE 0 END), 0) AS noExpiryUnits
      FROM product_batches b JOIN products p ON p.id = b.productId
      WHERE b.quantityRemaining > 0`,
    // Batches inside the warning horizon, grouped by date; bucketed into bands below.
    db.$queryRaw<{ expiryDate: unknown; batches: unknown; units: unknown; value: unknown }[]>`
      SELECT b.expiryDate, COUNT(*) AS batches, SUM(b.quantityRemaining) AS units, CAST(SUM(b.quantityRemaining * b.unitCost) AS REAL) AS value
      FROM product_batches b
      WHERE b.quantityRemaining > 0 AND b.expiryDate >= ${sqlDay(today)} AND b.expiryDate <= ${sqlDay(horizon)}
      GROUP BY b.expiryDate`,
    db.$queryRaw<{ total: unknown }[]>`SELECT COUNT(*) AS total FROM (${lowStockProductIds(today)}) AS low_stock`,
  ]);
  const row = rows[0]!;
  const triple = (batches: unknown, units: unknown, value: unknown) => ({ batches: num(batches), units: num(units), value: money(value) });
  const bands = expiryBands(warningDays, dated.map((item) => ({ days: daysFrom(today, item.expiryDate), batches: num(item.batches), units: num(item.units), value: item.value })));
  const within = warningDays.map((days) => {
    const inside = dated.filter((item) => daysFrom(today, item.expiryDate) <= days);
    return { days, batches: inside.reduce((sum, item) => sum + num(item.batches), 0), units: inside.reduce((sum, item) => sum + num(item.units), 0) };
  });
  return {
    withStock: triple(row.withStockBatches, row.withStockUnits, row.withStockValue),
    sellable: triple(row.sellableBatches, row.sellableUnits, row.sellableValue),
    expired: triple(row.expiredBatches, row.expiredUnits, row.expiredValue),
    restricted: triple(row.restrictedBatches, row.restrictedUnits, row.restrictedValue),
    byState: { expired: num(row.expiredBatches), expiring: num(row.expiringBatches), 'in-date': num(row.inDateBatches), 'no-expiry': num(row.noExpiryBatches) } as Record<ExpiryState, number>,
    noExpiry: { batches: num(row.noExpiryBatches), units: num(row.noExpiryUnits) },
    bands,
    within,
    lowStockProducts: num(low[0]?.total),
  };
}

const daysFrom = (today: string, date: unknown) => Math.round((Date.parse(`${toDate(date)!.toISOString().slice(0, 10)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);

/** Non-overlapping bands: 0–7, 8–30, 31–60, 61–90 days by default. */
export function expiryBands(warningDays: readonly number[], items: Array<{ days: number; batches: number; units: number; value: unknown }>): ExpiryBandDto[] {
  return warningDays.map((withinDays, index) => {
    const fromDays = index === 0 ? 0 : warningDays[index - 1]! + 1;
    const inside = items.filter((item) => item.days >= fromDays && item.days <= withinDays);
    return {
      withinDays, fromDays,
      batches: inside.reduce((sum, item) => sum + item.batches, 0),
      units: inside.reduce((sum, item) => sum + item.units, 0),
      value: inside.reduce((sum, item) => sum.plus(new Prisma.Decimal((item.value ?? 0) as Prisma.Decimal.Value)), new Prisma.Decimal(0)).toFixed(2),
    };
  });
}

export { isoDay };
