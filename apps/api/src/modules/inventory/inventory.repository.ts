import { Prisma, type PrismaClient } from '@pos/database';
import { likePattern, sqlDay } from '../../database/sql.js';
import type { AdjustmentCategory, BatchDto, InventoryOverview, MovementDto, PageMeta, StockLevelDto } from '@pos/shared-types';
import { businessDate } from '../batches/expiry.js';
import type { MovementQuery, OverviewQuery } from './inventory.schemas.js';

/**
 * Inventory reads. Stock on hand is always the sum of a product's stock records (product_batches); there is
 * no second stored balance. Raw SQL here is Prisma's tagged template: every value is a bound parameter,
 * and the only spliced fragments (ORDER BY columns) come from fixed lists in this file.
 */

type Db = PrismaClient | Prisma.TransactionClient;

const isoDay = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);

/** Today in the business time zone (Africa/Accra by default). Stock that expired before today can't be sold. */
export function businessToday(now = new Date(), timeZone?: string): string {
  return businessDate(now, timeZone);
}

export const movementInclude = {
  product: { select: { id: true, name: true, sku: true, unit: true } },
  batch: { select: { id: true, batchNumber: true, expiryDate: true } },
  actor: { select: { id: true, displayName: true } },
} satisfies Prisma.InventoryMovementInclude;

type MovementRow = Prisma.InventoryMovementGetPayload<{ include: typeof movementInclude }>;

export function toMovementDto(row: MovementRow): MovementDto {
  return {
    id: row.id,
    type: row.type,
    adjustmentType: row.adjustmentType ? (row.adjustmentType.toLowerCase() as AdjustmentCategory) : null,
    product: row.product,
    batch: row.batch ? { id: row.batch.id, batchNumber: row.batch.batchNumber, expiryDate: isoDay(row.batch.expiryDate) } : null,
    quantityIn: row.quantityIn,
    quantityOut: row.quantityOut,
    previousStock: row.previousStock,
    newStock: row.newStock,
    reference: row.reference,
    supplierName: row.supplierName,
    invoiceReference: row.invoiceReference,
    unitCost: row.unitCost === null ? null : row.unitCost.toFixed(2),
    reason: row.reason,
    actor: row.actor,
    occurredAt: row.occurredAt.toISOString(),
    recordedAt: row.createdAt.toISOString(),
  };
}

type BatchRow = Prisma.ProductBatchGetPayload<object>;

export function toBatchDto(row: BatchRow, receiptReference: string | null): BatchDto {
  return {
    id: row.id,
    productId: row.productId,
    batchNumber: row.batchNumber,
    initialQuantity: row.initialQuantity,
    quantityReceived: row.quantityReceived,
    quantityRemaining: row.quantityRemaining,
    manufactureDate: isoDay(row.manufactureDate),
    expiryDate: isoDay(row.expiryDate),
    unitCost: row.unitCost.toFixed(2),
    sellingPrice: row.sellingPrice === null ? null : row.sellingPrice.toFixed(2),
    supplierName: row.supplierName,
    status: row.status.toLowerCase() as BatchDto['status'],
    receivedAt: row.receivedAt.toISOString(),
    receiptReference,
    version: row.version,
  };
}

/** The receipt (GRN) that first brought each stock record in. */
export async function receiptReferences(db: Db, batchIds: string[]): Promise<Map<string, string>> {
  if (batchIds.length === 0) return new Map();
  const rows = await db.inventoryMovement.findMany({
    where: { batchId: { in: batchIds }, type: 'STOCK_RECEIVED' },
    select: { batchId: true, reference: true },
    orderBy: [{ occurredAt: 'asc' }, { createdAt: 'asc' }],
  });
  const first = new Map<string, string>();
  for (const row of rows) if (row.batchId && !first.has(row.batchId)) first.set(row.batchId, row.reference);
  return first;
}

export async function batchDtos(db: Db, rows: BatchRow[]): Promise<BatchDto[]> {
  const references = await receiptReferences(db, rows.map((row) => row.id));
  return rows.map((row) => toBatchDto(row, references.get(row.id) ?? null));
}

/** A product's total on hand: every stock record, expired included. Movements record this figure. */
export async function onHand(db: Db, productId: string): Promise<number> {
  const result = await db.productBatch.aggregate({ where: { productId }, _sum: { quantityRemaining: true } });
  return result._sum.quantityRemaining ?? 0;
}


interface StockRow {
  productId: string; name: string; sku: string; unit: string; status: 'ACTIVE' | 'INACTIVE'; reorderLevel: number;
  onHand: unknown; available: unknown; expired: unknown; value: unknown;
}

const num = (value: unknown) => Number(value ?? 0);

function toStockLevel(row: StockRow): StockLevelDto {
  const available = num(row.available);
  return {
    productId: row.productId,
    name: row.name,
    sku: row.sku,
    unit: row.unit,
    status: row.status === 'ACTIVE' ? 'active' : 'inactive',
    reorderLevel: row.reorderLevel,
    onHand: num(row.onHand),
    available,
    expired: num(row.expired),
    value: num(row.value).toFixed(2),
    lowStock: available > 0 && available <= row.reorderLevel,
    outOfStock: available === 0,
  };
}

/** Per-product stock figures. `today` decides what has expired. */
function stockSelect(today: string): Prisma.Sql {
  return Prisma.sql`
    SELECT p.id AS productId, p.name, p.sku, p.unit, p.status, p.reorderLevel,
      COALESCE(SUM(b.quantityRemaining), 0) AS onHand,
      COALESCE(SUM(CASE WHEN b.status = 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}) THEN b.quantityRemaining ELSE 0 END), 0) AS available,
      COALESCE(SUM(CASE WHEN b.expiryDate < ${sqlDay(today)} THEN b.quantityRemaining ELSE 0 END), 0) AS expired,
      CAST(COALESCE(SUM(CASE WHEN b.status = 'ACTIVE' AND (b.expiryDate IS NULL OR b.expiryDate >= ${sqlDay(today)}) THEN b.quantityRemaining * b.unitCost ELSE 0 END), 0) AS REAL) AS value
    FROM products p
    LEFT JOIN product_batches b ON b.productId = p.id AND b.quantityRemaining > 0`;
}

const SORT_COLUMNS: Record<OverviewQuery['sort'], string> = { name: 'name', available: 'available', onHand: 'onHand' };

export async function stockOverview(db: Db, query: OverviewQuery, today: string): Promise<InventoryOverview> {
  const where: Prisma.Sql[] = [];
  if (query.status !== 'all') where.push(Prisma.sql`p.status = ${query.status === 'active' ? 'ACTIVE' : 'INACTIVE'}`);
  if (query.search) {
    const pattern = likePattern(query.search);
    where.push(Prisma.sql`(p.name LIKE ${pattern} ESCAPE '\\' OR p.sku LIKE ${pattern} ESCAPE '\\' OR p.barcode LIKE ${pattern} ESCAPE '\\')`);
  }
  const whereSql = where.length > 0 ? Prisma.sql`WHERE ${Prisma.join(where, ' AND ')}` : Prisma.empty;
  const having = {
    all: Prisma.empty,
    'in-stock': Prisma.sql`HAVING available > 0`,
    low: Prisma.sql`HAVING available > 0 AND available <= p.reorderLevel`,
    out: Prisma.sql`HAVING available = 0`,
  }[query.stock];
  const grouped = Prisma.sql`${stockSelect(today)} ${whereSql} GROUP BY p.id ${having}`;
  // Fixed column names and directions only; ties fall back to the name and id so pages never overlap.
  const order = Prisma.raw(`ORDER BY ${SORT_COLUMNS[query.sort]} ${query.direction === 'desc' ? 'DESC' : 'ASC'}, name ASC, productId ASC`);

  const [rows, counted, summaryRows] = await Promise.all([
    db.$queryRaw<StockRow[]>`${grouped} ${order} LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`,
    db.$queryRaw<{ total: unknown }[]>`SELECT COUNT(*) AS total FROM (${grouped}) AS listed`,
    db.$queryRaw<{ activeProducts: unknown; withStock: unknown; lowStock: unknown; outOfStock: unknown; value: unknown }[]>`
      SELECT COUNT(*) AS activeProducts,
        SUM(CASE WHEN available > 0 THEN 1 ELSE 0 END) AS withStock,
        SUM(CASE WHEN available > 0 AND available <= reorderLevel THEN 1 ELSE 0 END) AS lowStock,
        SUM(CASE WHEN available = 0 THEN 1 ELSE 0 END) AS outOfStock,
        CAST(COALESCE(SUM(value), 0) AS REAL) AS value
      FROM (${stockSelect(today)} WHERE p.status = 'ACTIVE' GROUP BY p.id) AS active_stock`,
  ]);
  const total = num(counted[0]?.total);
  const summary = summaryRows[0];
  return {
    items: rows.map(toStockLevel),
    meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) } satisfies PageMeta,
    summary: {
      activeProducts: num(summary?.activeProducts),
      withStock: num(summary?.withStock),
      lowStock: num(summary?.lowStock),
      outOfStock: num(summary?.outOfStock),
      value: num(summary?.value).toFixed(2),
    },
  };
}

export async function stockLevel(db: Db, productId: string, today: string): Promise<StockLevelDto | null> {
  const rows = await db.$queryRaw<StockRow[]>`${stockSelect(today)} WHERE p.id = ${productId} GROUP BY p.id`;
  return rows[0] ? toStockLevel(rows[0]) : null;
}

/** Sum of every movement for a product (in − out). Equals onHand when the records agree. */
export async function ledgerBalance(db: Db, productId: string): Promise<number> {
  const result = await db.inventoryMovement.aggregate({ where: { productId }, _sum: { quantityIn: true, quantityOut: true } });
  return (result._sum.quantityIn ?? 0) - (result._sum.quantityOut ?? 0);
}

/** Products whose stock records and movement history disagree. Should always be empty. */
export async function reconciliation(db: Db): Promise<Array<{ productId: string; sku: string; onHand: number; ledger: number }>> {
  const balances = Prisma.sql`
    SELECT p.id AS productId, p.sku,
      COALESCE((SELECT SUM(b.quantityRemaining) FROM product_batches b WHERE b.productId = p.id), 0) AS onHand,
      COALESCE((SELECT SUM(m.quantityIn) - SUM(m.quantityOut) FROM inventory_movements m WHERE m.productId = p.id), 0) AS ledger
    FROM products p`;
  // SQLite allows HAVING only with GROUP BY, so the comparison is made on the derived rows.
  const rows = await db.$queryRaw<{ productId: string; sku: string; onHand: unknown; ledger: unknown }[]>`
    SELECT * FROM (${balances}) AS r WHERE r.onHand <> r.ledger`;
  return rows.map((row) => ({ productId: row.productId, sku: row.sku, onHand: num(row.onHand), ledger: num(row.ledger) }));
}

/**
 * Movements whose reference, reason, supplier, invoice, product or batch contains the search text, matched without
 * regard to case. Prisma's `contains` sends no ESCAPE on SQLite, so text holding a wildcard character (% _ \)
 * is matched literally by a query of its own; such matches are few, so the id list stays short.
 */
async function movementSearch(db: Db, term: string): Promise<Prisma.InventoryMovementWhereInput> {
  if (!/[\\%_]/.test(term)) {
    const contains = term;
    return { OR: [
      { reference: { contains } }, { reason: { contains } }, { supplierName: { contains } }, { invoiceReference: { contains } },
      { product: { name: { contains } } }, { product: { sku: { contains } } }, { batch: { batchNumber: { contains } } },
    ] };
  }
  const pattern = likePattern(term);
  const rows = await db.$queryRaw<Array<{ id: string }>>`SELECT m.id FROM inventory_movements m
      JOIN products p ON p.id = m.productId LEFT JOIN product_batches b ON b.id = m.batchId
    WHERE m.reference LIKE ${pattern} ESCAPE '\\' OR m.reason LIKE ${pattern} ESCAPE '\\' OR m.supplierName LIKE ${pattern} ESCAPE '\\'
      OR m.invoiceReference LIKE ${pattern} ESCAPE '\\' OR p.name LIKE ${pattern} ESCAPE '\\' OR p.sku LIKE ${pattern} ESCAPE '\\' OR b.batchNumber LIKE ${pattern} ESCAPE '\\'
    LIMIT 500`;
  return { id: { in: rows.map((row) => row.id) } };
}

export async function movementWhere(db: Db, query: MovementQuery): Promise<Prisma.InventoryMovementWhereInput> {
  const and: Prisma.InventoryMovementWhereInput[] = [];
  if (query.productId) and.push({ productId: query.productId });
  if (query.type) and.push({ type: query.type });
  if (query.adjustmentType) and.push({ adjustmentType: { in: query.adjustmentType.map((category) => category.toUpperCase() as 'DAMAGED') } });
  if (query.from) and.push({ occurredAt: { gte: new Date(`${query.from}T00:00:00.000Z`) } });
  if (query.to) and.push({ occurredAt: { lt: new Date(new Date(`${query.to}T00:00:00.000Z`).getTime() + 86_400_000) } });
  const term = query.search?.trim();
  if (term) {
    and.push(await movementSearch(db, term));
  }
  return and.length > 0 ? { AND: and } : {};
}

export async function listMovements(db: Db, query: MovementQuery): Promise<{ items: MovementDto[]; meta: PageMeta }> {
  const where = await movementWhere(db, query);
  const column = query.sort === 'recordedAt' ? 'createdAt' : 'occurredAt';
  const [total, rows] = await Promise.all([
    db.inventoryMovement.count({ where }),
    db.inventoryMovement.findMany({
      where,
      include: movementInclude,
      orderBy: [{ [column]: query.direction }, { createdAt: query.direction }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
    }),
  ]);
  return { items: rows.map(toMovementDto), meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) } };
}
