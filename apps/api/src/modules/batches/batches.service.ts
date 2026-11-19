import type { Logger } from 'pino';
import { Prisma, type PrismaClient } from '@pos/database';
import type {
  AdjustResult, BatchDetailsResult, BatchListResult, BatchMovementsResult, BatchSettingsDto, BatchSummaryDto, ExpiryReportDto, FefoPlanDto, ProductBatchesDto,
} from '@pos/shared-types';
import { AppError, validationError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import { productNotFound } from '../products/product.service.js';
import type { InventoryService } from '../inventory/inventory.service.js';
import * as inventoryRepository from '../inventory/inventory.repository.js';
import { addDays, businessDate, DEFAULT_TIME_ZONE, fefoOrder, normaliseWarningDays, planFefo, type FefoCandidate } from './expiry.js';
import * as repository from './batches.repository.js';
import type { AllocateInput, BatchAdjustInput, BatchListQuery, BatchSettingsInput, CreateBatchInput, ShortListQuery, UpdateBatchInput } from './batches.schemas.js';

/**
 * Batch management and expiry tracking.
 *
 * Quantities never change here directly. New batches go through Stock management's receiving, adjustments
 * through its adjustments, and FEFO deductions through `deductFefo`, which writes one stock movement per
 * batch. All three lock the product row first (SELECT … FOR UPDATE), so they queue up per product and
 * never read stale stock. Edits to a batch's details check the version the owner saw.
 */

type Tx = Prisma.TransactionClient;

interface Actor {
  actorId: string;
  requestId?: string | undefined;
}

interface BatchServiceOptions {
  database: () => Promise<PrismaClient>;
  inventory: InventoryService;
  logger: Logger;
  now?: () => Date;
}

const batchNotFound = () => new AppError(404, 'BATCH_NOT_FOUND', 'This batch was not found.');
const isoDay = (date: Date | null) => (date ? date.toISOString().slice(0, 10) : null);
const meta = (page: number, pageSize: number, total: number) => ({ page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
const audited = (actor: Actor) => (actor.requestId ? { requestId: actor.requestId } : {});

/** Paths from receiving's line errors (body.lines.0.batchNumber) become this form's own (body.batchNumber). */
function asSingleLine(error: unknown): never {
  if (error instanceof AppError && error.errors) {
    throw new AppError(error.status, error.code, error.message, error.errors.map((item) => ({ ...item, path: item.path.replace(/^body\.lines\.0\./, 'body.') })));
  }
  throw error;
}

export class BatchService {
  private readonly now: () => Date;

  constructor(private readonly options: BatchServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private db() {
    return this.options.database();
  }

  /* ---------- Settings and the business date ---------- */

  private async readSettings(db: PrismaClient | Tx): Promise<BatchSettingsDto> {
    const row = await db.businessSettings.findUnique({ where: { id: 1 }, select: { preferences: true, timeZone: true } });
    const preferences = (row?.preferences ?? {}) as Record<string, unknown>;
    return { warningDays: normaliseWarningDays(preferences.expiryWarningDays), timeZone: row?.timeZone ?? DEFAULT_TIME_ZONE };
  }

  /** Today's business date and the warning periods, read together for one request. */
  private async context(db: PrismaClient | Tx): Promise<{ today: string; warningDays: number[] }> {
    const settings = await this.readSettings(db);
    return { today: businessDate(this.now(), settings.timeZone), warningDays: settings.warningDays };
  }

  async settings(): Promise<BatchSettingsDto> {
    return this.readSettings(await this.db());
  }

  async saveSettings(input: BatchSettingsInput, actor: Actor): Promise<BatchSettingsDto> {
    const db = await this.db();
    return db.$transaction(async (tx) => {
      const row = await tx.businessSettings.findUnique({ where: { id: 1 }, select: { preferences: true } });
      if (!row) throw new AppError(409, 'SETTINGS_MISSING', 'Business settings are not set up yet.');
      const preferences = { ...((row.preferences ?? {}) as Record<string, unknown>), expiryWarningDays: input.warningDays };
      await tx.businessSettings.update({ where: { id: 1 }, data: { preferences: preferences as Prisma.InputJsonValue } });
      await recordAudit(tx, this.options.logger, { action: 'batches.settings', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'settings', entityId: 'expiry-warnings', details: { warningDays: input.warningDays.join(',') }, ...audited(actor) });
      return this.readSettings(tx);
    });
  }

  /* ---------- Reads ---------- */

  async list(query: BatchListQuery): Promise<BatchListResult> {
    const db = await this.db();
    const { today, warningDays } = await this.context(db);
    const { ids, total } = await repository.listBatchIds(db, query, today, warningDays);
    return { items: await repository.loadInOrder(db, ids, today, warningDays), meta: meta(query.page, query.pageSize, total), today, warningDays };
  }

  /** Expired batches still holding stock, earliest first. */
  async expired(query: ShortListQuery): Promise<BatchListResult> {
    return this.list({ ...this.shortList(query), state: 'expired' });
  }

  /** Batches expiring between today and `withinDays` (default: the longest warning period). */
  async expiring(query: ShortListQuery): Promise<BatchListResult> {
    const { warningDays } = await this.context(await this.db());
    return this.list({ ...this.shortList(query), expiringWithin: query.withinDays ?? Math.max(...warningDays) });
  }

  private shortList(query: ShortListQuery): BatchListQuery {
    return { search: query.search, productId: query.productId, includeEmpty: false, dateField: 'expiry', sort: 'expiryDate', direction: 'asc', page: query.page, pageSize: query.pageSize };
  }

  async summary(): Promise<BatchSummaryDto> {
    const db = await this.db();
    const { today, warningDays } = await this.context(db);
    const figures = await repository.summaryFigures(db, today, warningDays);
    return {
      today, warningDays,
      withStock: figures.withStock, sellable: figures.sellable, expired: figures.expired, restricted: figures.restricted,
      byState: figures.byState, bands: figures.bands, within: figures.within, lowStockProducts: figures.lowStockProducts,
    };
  }

  /** Expired stock and every warning band, with the batches in each (soonest first). */
  async expiryReport(): Promise<ExpiryReportDto> {
    const db = await this.db();
    const { today, warningDays } = await this.context(db);
    const horizon = addDays(today, Math.max(...warningDays));
    const [rows, figures] = await Promise.all([
      db.productBatch.findMany({
        where: { quantityRemaining: { gt: 0 }, expiryDate: { not: null, lte: new Date(`${horizon}T00:00:00.000Z`) } },
        include: { product: { select: repository.batchProductSelect } },
        orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }],
        take: 2000,
      }),
      repository.summaryFigures(db, today, warningDays),
    ]);
    const items = await repository.batchDetails(db, rows, today, warningDays);
    return {
      today, warningDays,
      expired: items.filter((item) => item.expiry.state === 'expired'),
      bands: figures.bands.map((band) => ({ ...band, items: items.filter((item) => item.expiry.daysRemaining !== null && item.expiry.daysRemaining >= band.fromDays && item.expiry.daysRemaining <= band.withinDays) })),
      noExpiry: figures.noExpiry,
    };
  }

  async get(id: string): Promise<BatchDetailsResult> {
    const db = await this.db();
    const { today, warningDays } = await this.context(db);
    const batch = await db.productBatch.findUnique({ where: { id }, select: { productId: true } });
    if (!batch) throw batchNotFound();
    const siblings = await this.productBatchRows(db, batch.productId, today, warningDays);
    const current = siblings.items.find((item) => item.id === id)!;
    const position = siblings.sellingOrder.indexOf(id);
    return { batch: current, fefoPosition: position >= 0 ? position + 1 : null, siblings: siblings.items };
  }

  async forProduct(productId: string): Promise<ProductBatchesDto> {
    const db = await this.db();
    const { today, warningDays } = await this.context(db);
    const product = await db.product.findUnique({ where: { id: productId }, select: repository.batchProductSelect });
    if (!product) throw productNotFound();
    const { items } = await this.productBatchRows(db, productId, today, warningDays);
    const available = items.filter((item) => item.sellable).reduce((sum, item) => sum + item.quantityRemaining, 0);
    return { product: repository.toBatchProduct(product), today, warningDays, available, items };
  }

  /** Every batch of a product: sellable ones in FEFO order, then the rest by expiry. */
  private async productBatchRows(db: PrismaClient, productId: string, today: string, warningDays: readonly number[]) {
    const rows = await db.productBatch.findMany({ where: { productId }, include: { product: { select: repository.batchProductSelect } } });
    const productActive = rows[0]?.product.status === 'ACTIVE';
    const candidates = rows.map((row) => ({ ...this.candidate(row), row }));
    const order = productActive ? fefoOrder(candidates, today) : [];
    const sellingOrder = order.map((item) => item.id);
    const rest = candidates.filter((item) => !sellingOrder.includes(item.id))
      .sort((left, right) => (left.expiryDate ?? '9999-12-31').localeCompare(right.expiryDate ?? '9999-12-31') || left.receivedAt.getTime() - right.receivedAt.getTime() || left.id.localeCompare(right.id));
    const items = await repository.batchDetails(db, [...order, ...rest].map((item) => item.row), today, warningDays);
    return { items, sellingOrder };
  }

  private candidate(row: { id: string; batchNumber: string | null; expiryDate: Date | null; receivedAt: Date; createdAt: Date; quantityRemaining: number; unitCost: Prisma.Decimal; status: FefoCandidate['status'] }): FefoCandidate {
    return { id: row.id, batchNumber: row.batchNumber, expiryDate: isoDay(row.expiryDate), receivedAt: row.receivedAt, createdAt: row.createdAt, quantityRemaining: row.quantityRemaining, unitCost: row.unitCost.toFixed(2), status: row.status };
  }

  /** The batch's whole ledger with a running batch balance, oldest first, a page at a time. */
  async movements(id: string, query: { page: number; pageSize: number }): Promise<BatchMovementsResult> {
    const db = await this.db();
    const batch = await db.productBatch.findUnique({ where: { id }, select: { quantityRemaining: true } });
    if (!batch) throw batchNotFound();
    const order = [{ occurredAt: 'asc' as const }, { createdAt: 'asc' as const }, { id: 'asc' as const }];
    const all = await db.inventoryMovement.findMany({ where: { batchId: id }, select: { id: true, type: true, quantityIn: true, quantityOut: true }, orderBy: order });
    let balance = 0;
    const totals = { received: 0, addedByAdjustment: 0, removed: 0 };
    const balances = new Map<string, { change: number; balance: number }>();
    for (const movement of all) {
      const change = movement.quantityIn - movement.quantityOut;
      if (movement.type === 'STOCK_RECEIVED') totals.received += movement.quantityIn;
      else totals.addedByAdjustment += movement.quantityIn;
      totals.removed += movement.quantityOut;
      balance += change;
      balances.set(movement.id, { change, balance });
    }
    const pageIds = all.slice((query.page - 1) * query.pageSize, query.page * query.pageSize).map((movement) => movement.id);
    const rows = await db.inventoryMovement.findMany({ where: { id: { in: pageIds } }, include: inventoryRepository.movementInclude, orderBy: order });
    return {
      items: rows.map((row) => ({ movement: inventoryRepository.toMovementDto(row), ...balances.get(row.id)! })),
      meta: meta(query.page, query.pageSize, all.length),
      totals: { ...totals, ledgerBalance: balance, reconciles: balance === batch.quantityRemaining },
    };
  }

  /* ---------- Writes ---------- */

  /** A new batch with its first delivery: receiving's rules, stock movement and audit entry, in one transaction. */
  async create(input: CreateBatchInput, actor: Actor): Promise<BatchDetailsResult> {
    const result = await this.options.inventory.receive({
      receivedDate: input.receivedDate, supplierName: input.supplierName, invoiceReference: input.invoiceReference, notes: input.notes,
      lines: [{ productId: input.productId, quantity: input.quantity, unitCost: input.unitCost, sellingPrice: input.sellingPrice, batchNumber: input.batchNumber, manufactureDate: input.manufactureDate, expiryDate: input.expiryDate }],
    }, actor, { requireNewBatch: true }).catch(asSingleLine);
    return this.get(result.batches[0]!.id);
  }

  /** Corrections to a batch's details (never its quantity), with a reason and the version the owner saw. */
  async update(id: string, input: UpdateBatchInput, actor: Actor): Promise<BatchDetailsResult> {
    await this.options.inventory.transaction(async (tx) => {
      const found = await tx.productBatch.findUnique({ where: { id }, select: { productId: true } });
      if (!found) throw batchNotFound();
      const [product] = await this.options.inventory.lockProducts(tx, [found.productId]);
      const batch = await tx.productBatch.findUniqueOrThrow({ where: { id } });
      if (batch.version !== input.version) throw new AppError(409, 'BATCH_CHANGED', 'This batch was changed since you opened it. Reload it and make your change again.');

      const errors: Array<{ path: string; message: string }> = [];
      const today = (await this.context(tx)).today;
      const data: Prisma.ProductBatchUpdateInput = {};
      const changed: Record<string, string | null> = {};
      const before: Record<string, string | null> = {};
      const set = (field: string, value: string | null, previous: string | null, apply: () => void) => {
        if (value === previous) return;
        before[field] = previous;
        changed[field] = value;
        apply();
      };

      if (input.batchNumber !== undefined) {
        if (!product!.trackBatches) errors.push({ path: 'body.batchNumber', message: `${product!.name} does not track batches.` });
        else if (input.batchNumber !== batch.batchNumber) {
          const duplicate = await tx.productBatch.findUnique({ where: { productId_batchNumber: { productId: batch.productId, batchNumber: input.batchNumber } }, select: { id: true } });
          if (duplicate) errors.push({ path: 'body.batchNumber', message: `Batch ${input.batchNumber} already exists for ${product!.name}.` });
          else { const value = input.batchNumber; set('batchNumber', value, batch.batchNumber, () => { data.batchNumber = value; }); }
        }
      }
      const manufacture = input.manufactureDate !== undefined ? input.manufactureDate : isoDay(batch.manufactureDate);
      const expiry = input.expiryDate !== undefined ? input.expiryDate : isoDay(batch.expiryDate);
      if (input.manufactureDate !== undefined) {
        if (input.manufactureDate && input.manufactureDate > today) errors.push({ path: 'body.manufactureDate', message: 'Can’t be in the future.' });
        else set('manufactureDate', input.manufactureDate, isoDay(batch.manufactureDate), () => { data.manufactureDate = input.manufactureDate ? new Date(input.manufactureDate) : null; });
      }
      if (input.expiryDate !== undefined) {
        if (product!.trackExpiry && !input.expiryDate) errors.push({ path: 'body.expiryDate', message: `${product!.name} tracks expiry: enter the expiry date.` });
        else if (!product!.trackExpiry && input.expiryDate) errors.push({ path: 'body.expiryDate', message: `${product!.name} does not track expiry.` });
        else set('expiryDate', input.expiryDate, isoDay(batch.expiryDate), () => { data.expiryDate = input.expiryDate ? new Date(input.expiryDate) : null; });
      }
      if (manufacture && expiry && expiry <= manufacture) errors.push({ path: 'body.expiryDate', message: 'The expiry date must be after the manufacture date.' });
      if (input.sellingPrice !== undefined) { const value = input.sellingPrice; set('sellingPrice', value, batch.sellingPrice?.toFixed(2) ?? null, () => { data.sellingPrice = value; }); }
      if (input.supplierName !== undefined) { const value = input.supplierName; set('supplierName', value, batch.supplierName, () => { data.supplierName = value; }); }
      if (input.status !== undefined) set('status', input.status, batch.status.toLowerCase(), () => { data.status = input.status!.toUpperCase() as 'ACTIVE'; });
      if (errors.length > 0) throw validationError(errors);
      if (Object.keys(changed).length === 0) throw new AppError(400, 'NO_CHANGES', 'Nothing was changed.');

      // The version guard makes a concurrent edit fail instead of being overwritten.
      const updated = await tx.productBatch.updateMany({ where: { id, version: input.version }, data: { ...(data as Prisma.ProductBatchUpdateManyMutationInput), version: { increment: 1 } } });
      if (updated.count !== 1) throw new AppError(409, 'BATCH_CHANGED', 'This batch was changed since you opened it. Reload it and make your change again.');
      const details: Record<string, string | null> = { reason: input.reason, fields: Object.keys(changed).join(',') };
      for (const field of Object.keys(changed)) {
        details[`${field}From`] = before[field] ?? null;
        details[`${field}To`] = changed[field] ?? null;
      }
      await recordAudit(tx, this.options.logger, { action: 'batches.update', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'batch', entityId: id, details, ...audited(actor) });
    });
    this.options.logger.info({ requestId: actor.requestId, batchId: id }, 'Batch details changed');
    return this.get(id);
  }

  /** An adjustment of this batch, through Stock management's adjustment (movement, audit and checks included). */
  async adjust(id: string, input: BatchAdjustInput, actor: Actor): Promise<AdjustResult> {
    const batch = await (await this.db()).productBatch.findUnique({ where: { id }, select: { productId: true, batchNumber: true } });
    if (!batch) throw batchNotFound();
    return this.options.inventory.adjust({ ...input, productId: batch.productId, batchId: id }, actor);
  }

  /* ---------- FEFO allocation ---------- */

  /** Which batches would supply `quantity` units right now. Reads only; refuses when stock is short. */
  async previewAllocation(input: AllocateInput): Promise<FefoPlanDto> {
    const db = await this.db();
    const { today } = await this.context(db);
    const product = await db.product.findUnique({ where: { id: input.productId }, select: { status: true, name: true } });
    if (!product) throw productNotFound();
    if (product.status !== 'ACTIVE') throw new AppError(409, 'PRODUCT_INACTIVE', `${product.name} is inactive and can't be sold.`);
    const rows = await db.productBatch.findMany({ where: { productId: input.productId, quantityRemaining: { gt: 0 }, status: 'ACTIVE' } });
    return this.planOrRefuse(input.productId, input.quantity, rows.map((row) => this.candidate(row)), today, product.name);
  }

  private planOrRefuse(productId: string, quantity: number, candidates: FefoCandidate[], today: string, name: string): FefoPlanDto {
    const plan = planFefo(candidates, quantity, today);
    if (plan.shortfall > 0) {
      throw new AppError(409, 'INSUFFICIENT_STOCK', `Only ${plan.available} of ${name} can be sold (expired, quarantined and recalled stock excluded).`, [{ path: 'body.quantity', message: `Only ${plan.available} available.` }]);
    }
    return {
      productId, requested: quantity, available: plan.available,
      allocations: plan.allocations.map(({ batch, quantity: taken }) => ({ batchId: batch.id, batchNumber: batch.batchNumber, expiryDate: batch.expiryDate, quantity: taken, unitCost: batch.unitCost })),
    };
  }

  /**
   * With the product's row already locked by the caller: locks the product's eligible batches (FOR UPDATE)
   * and plans the FEFO split. Refuses with INSUFFICIENT_STOCK when sellable stock is short. Writes nothing.
   */
  async planLocked(tx: Tx, product: { id: string; name: string }, quantity: number, today: string): Promise<LockedPlan> {
    const rows = await tx.$queryRaw<Array<{ id: string; batchNumber: string | null; expiryDate: Date | null; receivedAt: Date; createdAt: Date; quantityRemaining: number; unitCost: Prisma.Decimal; sellingPrice: Prisma.Decimal | null; status: FefoCandidate['status'] }>>`
      SELECT id, batchNumber, expiryDate, receivedAt, createdAt, quantityRemaining, unitCost, sellingPrice, status FROM product_batches
      WHERE productId = ${product.id} AND quantityRemaining > 0 AND status = 'ACTIVE' AND (expiryDate IS NULL OR expiryDate >= ${today})
      ORDER BY id FOR UPDATE`;
    const prices = new Map(rows.map((row) => [row.id, row.sellingPrice === null ? null : new Prisma.Decimal(row.sellingPrice).toFixed(2)]));
    const plan = this.planOrRefuse(product.id, quantity, rows.map((row) => this.candidate({ ...row, unitCost: new Prisma.Decimal(row.unitCost) })), today, product.name);
    return { ...plan, allocations: plan.allocations.map((allocation) => ({ ...allocation, sellingPrice: prices.get(allocation.batchId) ?? null })) };
  }

  /**
   * Applies a plan made by planLocked in the same transaction: decrements each batch (re-checking the
   * quantity in SQL) and writes one SALE movement per batch with the running product stock.
   */
  async applyPlan(tx: Tx, plan: LockedPlan, movement: { reference: string; saleId: string | null; actorId: string; occurredAt: Date }): Promise<string[]> {
    let stock = await inventoryRepository.onHand(tx, plan.productId);
    const ids: string[] = [];
    for (const allocation of plan.allocations) {
      const updated = await tx.productBatch.updateMany({
        where: { id: allocation.batchId, quantityRemaining: { gte: allocation.quantity } },
        data: { quantityRemaining: { decrement: allocation.quantity }, version: { increment: 1 } },
      });
      if (updated.count !== 1) throw new AppError(409, 'STOCK_CHANGED', 'The stock changed while it was being allocated. Try again.');
      const created = await tx.inventoryMovement.create({
        data: {
          productId: plan.productId, batchId: allocation.batchId, type: 'SALE', quantityIn: 0, quantityOut: allocation.quantity,
          previousStock: stock, newStock: stock - allocation.quantity, reference: movement.reference, saleId: movement.saleId,
          unitCost: allocation.unitCost, actorId: movement.actorId, occurredAt: movement.occurredAt,
        },
        select: { id: true },
      });
      ids.push(created.id);
      stock -= allocation.quantity;
    }
    return ids;
  }

  /** Today's business date and warning periods, for services that work inside their own transaction. */
  async businessContext(db: PrismaClient | Tx): Promise<{ today: string; warningDays: number[]; timeZone: string }> {
    const settings = await this.readSettings(db);
    return { today: businessDate(this.now(), settings.timeZone), warningDays: settings.warningDays, timeZone: settings.timeZone };
  }

  /**
   * Takes `quantity` units of a product from its batches in FEFO order and records one SALE movement per
   * batch. The product row is locked first, then the eligible batch rows (FOR UPDATE), so two deductions
   * can never take the same units. The point of sale uses planLocked and applyPlan directly, so a whole
   * cart is checked before anything is written.
   */
  async deductFefo(input: { productId: string; quantity: number; reference: string; saleId?: string | null }, actor: Actor, tx?: Tx): Promise<FefoPlanDto> {
    if (!Number.isInteger(input.quantity) || input.quantity < 1) throw validationError([{ path: 'quantity', message: 'Must be a whole number of at least 1.' }]);
    const work = async (client: Tx) => {
      const [product] = await this.options.inventory.lockProducts(client, [input.productId]);
      if (!product) throw productNotFound();
      if (product.status !== 'ACTIVE') throw new AppError(409, 'PRODUCT_INACTIVE', `${product.name} is inactive and can't be sold.`);
      const { today } = await this.context(client);
      const plan = await this.planLocked(client, product, input.quantity, today);
      await this.applyPlan(client, plan, { reference: input.reference, saleId: input.saleId ?? null, actorId: actor.actorId, occurredAt: this.now() });
      await recordAudit(client, this.options.logger, { action: 'batches.allocate', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'product', entityId: input.productId, details: { reference: input.reference, quantity: input.quantity, batches: plan.allocations.length }, ...audited(actor) });
      return { productId: plan.productId, requested: plan.requested, available: plan.available, allocations: plan.allocations.map(({ sellingPrice: _price, ...rest }) => rest) };
    };
    return tx ? work(tx) : this.options.inventory.transaction(work);
  }
}

/** A FEFO plan with each batch's own selling price (null: the product's price applies). */
export interface LockedPlan extends FefoPlanDto {
  allocations: Array<FefoPlanDto['allocations'][number] & { sellingPrice: string | null }>;
}
