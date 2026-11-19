import type { Logger } from 'pino';
import { Prisma, type PrismaClient } from '@pos/database';
import type { AdjustResult, ApiFieldError, InventoryOverview, MovementDto, ProductStockDto, ReceiveResult } from '@pos/shared-types';
import { AppError, validationError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import { productNotFound } from '../products/product.service.js';
import * as repository from './inventory.repository.js';
import type { AdjustInput, MovementQuery, OverviewQuery, ReceiveInput } from './inventory.schemas.js';

/**
 * Stock operations. The only two that change stock in this milestone are receiving and adjusting.
 *
 * Model: a product's stock is the sum of its stock records (product_batches.quantityRemaining). Every change
 * writes exactly one inventory movement with the product's total before and after. The record change and
 * the movement are written in one transaction, so they succeed or fail together.
 *
 * Concurrency: each operation locks the rows of the products it touches (SELECT ... FOR UPDATE, in id order
 * so two operations can never wait on each other in a circle), then reads the current stock and checks the
 * rules. A second operation on the same product waits at the lock and then sees the first one's result, so
 * no update is lost and no check is made against stale numbers. READ COMMITTED isolation makes every read
 * after the lock see the latest committed data. Lock conflicts reported by MySQL are retried.
 */

type Tx = Prisma.TransactionClient;

interface Actor {
  actorId: string;
  requestId?: string | undefined;
}

interface InventoryServiceOptions {
  database: () => Promise<PrismaClient>;
  logger: Logger;
  now?: () => Date;
}

const MAX_ATTEMPTS = 3;

/** MySQL deadlock (1213) and lock-wait timeout (1205), and Prisma's transaction conflict, are safe to retry. */
function isRetryable(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  const meta = JSON.stringify((error as { meta?: unknown } | null)?.meta ?? '');
  return code === 'P2034' || /\b(1213|1205)\b|Deadlock|Lock wait timeout/i.test(`${meta} ${(error as Error | null)?.message ?? ''}`);
}

const insufficient = (message: string, path: string) => new AppError(409, 'INSUFFICIENT_STOCK', message, [{ path, message }]);

/** Cedis as integer pesewas, so averaging costs never uses floating-point money. */
const toPesewas = (amount: Prisma.Decimal | string) => new Prisma.Decimal(amount).times(100).toDecimalPlaces(0).toNumber();
const fromPesewas = (pesewas: number) => new Prisma.Decimal(pesewas).dividedBy(100).toFixed(2);

export class InventoryService {
  private readonly now: () => Date;

  constructor(private readonly options: InventoryServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** When an operation dated `date` happened: now if it is today, otherwise midday on that date. */
  private occurredAt(date: string): Date {
    const now = this.now();
    return date === repository.businessToday(now) ? now : new Date(`${date}T12:00:00.000Z`);
  }

  /** Runs `work` in a READ COMMITTED transaction, retrying lock conflicts. Shared with the batch service. */
  async transaction<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    const db = await this.options.database();
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await db.$transaction(work, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted, maxWait: 5_000, timeout: 15_000 });
      } catch (error) {
        if (attempt >= MAX_ATTEMPTS || !isRetryable(error)) throw error;
        this.options.logger.warn({ attempt }, 'Stock operation hit a lock conflict; retrying');
      }
    }
  }

  /** Locks the products' rows until the transaction ends and returns them. Every stock change takes this lock first. */
  async lockProducts(tx: Tx, ids: string[]) {
    const sorted = [...new Set(ids)].sort();
    return tx.$queryRaw<Array<{ id: string; name: string; status: 'ACTIVE' | 'INACTIVE'; trackBatches: number | boolean; trackExpiry: number | boolean; costPrice: Prisma.Decimal }>>`
      SELECT id, name, status, trackBatches, trackExpiry, costPrice FROM products WHERE id IN (${Prisma.join(sorted)}) ORDER BY id FOR UPDATE`;
  }

  /** The next reference in a series (GRN-0001). The counter row stays locked until the transaction ends. */
  private async nextReference(tx: Tx, series: 'GRN' | 'ADJ'): Promise<string> {
    await tx.$executeRaw`INSERT INTO document_counters (name, value) VALUES (${series}, 1) ON DUPLICATE KEY UPDATE value = value + 1`;
    const [row] = await tx.$queryRaw<Array<{ value: number }>>`SELECT value FROM document_counters WHERE name = ${series}`;
    return `${series}-${String(row!.value).padStart(4, '0')}`;
  }

  /**
   * Records one delivery: each line adds to the matching stock record (same batch number and expiry, or the
   * product's untracked record) or creates a new one, and writes a STOCK_RECEIVED movement that keeps the
   * delivery's own unit cost. The product's cost and selling price are never changed.
   */
  async receive(input: ReceiveInput, actor: Actor, options: { requireNewBatch?: boolean } = {}): Promise<ReceiveResult> {
    const today = repository.businessToday(this.now());
    const result = await this.transaction(async (tx) => {
      const products = new Map((await this.lockProducts(tx, input.lines.map((line) => line.productId))).map((product) => [product.id, product]));

      // Every rule is checked before anything is written; all problems are reported together.
      const errors: ApiFieldError[] = [];
      const fail = (path: string, message: string) => errors.push({ path: `body.${path}`, message });
      if (input.receivedDate > today) fail('receivedDate', 'Can’t be in the future.');
      const seen = new Set<string>();
      for (const [index, line] of input.lines.entries()) {
        const at = (field: string) => `lines.${index}.${field}`;
        const product = products.get(line.productId);
        if (!product) { fail(at('productId'), 'This product was not found.'); continue; }
        if (product.status !== 'ACTIVE') { fail(at('productId'), `${product.name} is inactive. Activate it before receiving stock.`); continue; }
        const tracksBatches = Boolean(product.trackBatches);
        const tracksExpiry = Boolean(product.trackExpiry);
        if (tracksBatches && !line.batchNumber) fail(at('batchNumber'), 'Enter the batch number.');
        if (!tracksBatches && line.batchNumber) fail(at('batchNumber'), `${product.name} does not track batches.`);
        if (tracksExpiry && !line.expiryDate) fail(at('expiryDate'), 'Enter the expiry date.');
        if (!tracksExpiry && line.expiryDate) fail(at('expiryDate'), `${product.name} does not track expiry.`);
        if (line.expiryDate && line.expiryDate <= today) fail(at('expiryDate'), 'Expires today or earlier. Expired stock can’t be received for sale.');
        if (line.manufactureDate && line.manufactureDate > today) fail(at('manufactureDate'), 'Can’t be in the future.');
        else if (line.manufactureDate && line.manufactureDate > input.receivedDate) fail(at('manufactureDate'), 'Must be on or before the date received.');
        const key = `${line.productId}|${line.batchNumber ?? ''}`;
        if (seen.has(key)) fail(at(line.batchNumber ? 'batchNumber' : 'productId'), line.batchNumber ? 'This batch is already on this receipt.' : 'This product is already on this receipt.');
        seen.add(key);
        if (line.batchNumber) {
          const existing = await tx.productBatch.findUnique({ where: { productId_batchNumber: { productId: line.productId, batchNumber: line.batchNumber } }, select: { expiryDate: true, status: true } });
          const existingExpiry = existing?.expiryDate ? existing.expiryDate.toISOString().slice(0, 10) : null;
          if (existing && options.requireNewBatch) {
            fail(at('batchNumber'), `Batch ${line.batchNumber} already exists for ${product.name}. Receive more of it from Stock management, or use a different batch number.`);
          } else if (existing && existingExpiry !== line.expiryDate) {
            fail(at('batchNumber'), `Batch ${line.batchNumber} is already recorded with expiry ${existingExpiry ?? 'not set'}.`);
          } else if (existing && existing.status !== 'ACTIVE') {
            fail(at('batchNumber'), `Batch ${line.batchNumber} is ${existing.status === 'RECALLED' ? 'recalled' : 'quarantined'}. More of it can't be received.`);
          }
        }
      }
      if (errors.length > 0) throw validationError(errors);

      const reference = await this.nextReference(tx, 'GRN');
      const occurredAt = this.occurredAt(input.receivedDate);
      const movementIds: string[] = [];
      const batchIds: string[] = [];
      for (const line of input.lines) {
        const before = await repository.onHand(tx, line.productId);
        const existing = line.batchNumber
          ? await tx.productBatch.findUnique({ where: { productId_batchNumber: { productId: line.productId, batchNumber: line.batchNumber } } })
          : await tx.productBatch.findFirst({ where: { productId: line.productId, batchNumber: null }, orderBy: { createdAt: 'asc' } });

        let batchId: string;
        if (existing) {
          // The record's cost becomes the average of what is in it now and this delivery; the delivery's own
          // cost stays on its movement, so no cost history is lost.
          const remaining = existing.quantityRemaining;
          const averaged = remaining + line.quantity === 0 ? toPesewas(line.unitCost)
            : Math.round((remaining * toPesewas(existing.unitCost) + line.quantity * toPesewas(line.unitCost)) / (remaining + line.quantity));
          await tx.productBatch.update({
            where: { id: existing.id },
            data: {
              quantityReceived: { increment: line.quantity },
              quantityRemaining: { increment: line.quantity },
              unitCost: fromPesewas(averaged),
              manufactureDate: existing.manufactureDate ?? (line.manufactureDate ? new Date(line.manufactureDate) : null),
              ...(line.sellingPrice ? { sellingPrice: line.sellingPrice } : {}),
              supplierName: existing.supplierName ?? input.supplierName,
              version: { increment: 1 },
            },
          });
          batchId = existing.id;
        } else {
          const created = await tx.productBatch.create({
            data: {
              productId: line.productId,
              batchNumber: line.batchNumber,
              initialQuantity: line.quantity,
              quantityReceived: line.quantity,
              quantityRemaining: line.quantity,
              sellingPrice: line.sellingPrice,
              supplierName: input.supplierName,
              manufactureDate: line.manufactureDate ? new Date(line.manufactureDate) : null,
              expiryDate: line.expiryDate ? new Date(line.expiryDate) : null,
              unitCost: line.unitCost,
              receivedAt: occurredAt,
            },
          });
          batchId = created.id;
        }
        const movement = await tx.inventoryMovement.create({
          data: {
            productId: line.productId, batchId, type: 'STOCK_RECEIVED', quantityIn: line.quantity, quantityOut: 0,
            previousStock: before, newStock: before + line.quantity, reference,
            supplierName: input.supplierName, invoiceReference: input.invoiceReference, unitCost: line.unitCost, reason: input.notes,
            actorId: actor.actorId, occurredAt,
          },
          select: { id: true },
        });
        movementIds.push(movement.id);
        batchIds.push(batchId);
      }
      const units = input.lines.reduce((sum, line) => sum + line.quantity, 0);
      await recordAudit(tx, this.options.logger, { action: 'inventory.receive', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'receipt', entityId: reference, details: { lines: input.lines.length, units }, ...(actor.requestId ? { requestId: actor.requestId } : {}) });
      const movements = await tx.inventoryMovement.findMany({ where: { id: { in: movementIds } }, include: repository.movementInclude, orderBy: { createdAt: 'asc' } });
      const batches = await repository.batchDtos(tx, await tx.productBatch.findMany({ where: { id: { in: [...new Set(batchIds)] } } }));
      return { reference, movements: movements.map(repository.toMovementDto), batches };
    });
    this.options.logger.info({ requestId: actor.requestId, reference: result.reference, lines: input.lines.length }, 'Stock received');
    return result;
  }

  /**
   * Records one adjustment: an explicit quantity and direction on one stock record, with a reason. The new
   * balance is worked out here from the locked current stock; a client can never set a balance directly.
   */
  async adjust(input: AdjustInput, actor: Actor): Promise<AdjustResult> {
    const today = repository.businessToday(this.now());
    if (input.date > today) throw validationError([{ path: 'body.date', message: 'Can’t be in the future.' }]);
    const result = await this.transaction(async (tx) => {
      const [product] = await this.lockProducts(tx, [input.productId]);
      if (!product) throw productNotFound();
      if (product.status !== 'ACTIVE') throw new AppError(409, 'PRODUCT_INACTIVE', `${product.name} is inactive. Activate it before adjusting its stock.`);

      let batch = input.batchId
        ? await tx.productBatch.findFirst({ where: { id: input.batchId, productId: input.productId } })
        : null;
      if (input.batchId && !batch) throw validationError([{ path: 'body.batchId', message: 'This batch does not belong to the product.' }]);
      if (!input.batchId) {
        if (product.trackBatches) throw validationError([{ path: 'body.batchId', message: 'Choose the batch to adjust.' }]);
        batch = await tx.productBatch.findFirst({ where: { productId: input.productId, batchNumber: null }, orderBy: { createdAt: 'asc' } });
        if (!batch) {
          if (input.direction === 'decrease') throw insufficient('There is no stock to reduce for this product.', 'body.quantity');
          // The first stock for a product without batches: its single record, valued at the product's cost.
          batch = await tx.productBatch.create({ data: { productId: input.productId, batchNumber: null, quantityReceived: 0, quantityRemaining: 0, unitCost: product.costPrice, receivedAt: this.occurredAt(input.date) } });
        }
      }
      const target = batch!;
      if (input.direction === 'decrease' && target.quantityRemaining < input.quantity) {
        throw insufficient(`Only ${target.quantityRemaining} available to remove${target.batchNumber ? ` from batch ${target.batchNumber}` : ''}.`, 'body.quantity');
      }

      const before = await repository.onHand(tx, input.productId);
      const signed = input.direction === 'increase' ? input.quantity : -input.quantity;
      await tx.productBatch.update({ where: { id: target.id }, data: { quantityRemaining: { increment: signed }, version: { increment: 1 } } });
      const reference = await this.nextReference(tx, 'ADJ');
      const movement = await tx.inventoryMovement.create({
        data: {
          productId: input.productId, batchId: target.id,
          type: input.direction === 'increase' ? 'STOCK_ADJUSTMENT_INCREASE' : 'STOCK_ADJUSTMENT_DECREASE',
          adjustmentType: input.adjustmentType.toUpperCase() as 'DAMAGED',
          quantityIn: Math.max(signed, 0), quantityOut: Math.max(-signed, 0),
          previousStock: before, newStock: before + signed, reference, reason: input.reason,
          actorId: actor.actorId, occurredAt: this.occurredAt(input.date),
        },
        include: repository.movementInclude,
      });
      await recordAudit(tx, this.options.logger, { action: 'inventory.adjust', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'movement', entityId: movement.id, details: { reference, direction: input.direction, quantity: input.quantity, category: input.adjustmentType }, ...(actor.requestId ? { requestId: actor.requestId } : {}) });
      const [batchDto] = await repository.batchDtos(tx, [await tx.productBatch.findUniqueOrThrow({ where: { id: target.id } })]);
      return { reference, movement: repository.toMovementDto(movement), batch: batchDto! };
    });
    this.options.logger.info({ requestId: actor.requestId, reference: result.reference, direction: input.direction }, 'Stock adjusted');
    return result;
  }

  async overview(query: OverviewQuery): Promise<InventoryOverview> {
    return repository.stockOverview(await this.options.database(), query, repository.businessToday(this.now()));
  }

  async productStock(productId: string): Promise<ProductStockDto> {
    const db = await this.options.database();
    const stock = await repository.stockLevel(db, productId, repository.businessToday(this.now()));
    if (!stock) throw productNotFound();
    const [batchRows, recent, ledger] = await Promise.all([
      db.productBatch.findMany({ where: { productId }, orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }] }),
      db.inventoryMovement.findMany({ where: { productId }, include: repository.movementInclude, orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }], take: 20 }),
      repository.ledgerBalance(db, productId),
    ]);
    return { stock, batches: await repository.batchDtos(db, batchRows), recentMovements: recent.map(repository.toMovementDto), ledgerBalance: ledger };
  }

  async movements(query: MovementQuery) {
    return repository.listMovements(await this.options.database(), query);
  }

  async movement(id: string): Promise<MovementDto> {
    const row = await (await this.options.database()).inventoryMovement.findUnique({ where: { id }, include: repository.movementInclude });
    if (!row) throw new AppError(404, 'MOVEMENT_NOT_FOUND', 'This stock movement was not found.');
    return repository.toMovementDto(row);
  }

  /** Stock records, a page at a time, for the screens that still compute from them (batches, POS). */
  async batches(query: { productId?: string | undefined; page: number; pageSize: number }) {
    const db = await this.options.database();
    const where = query.productId ? { productId: query.productId } : {};
    const [total, rows] = await Promise.all([
      db.productBatch.count({ where }),
      db.productBatch.findMany({ where, orderBy: [{ productId: 'asc' }, { receivedAt: 'asc' }, { id: 'asc' }], skip: (query.page - 1) * query.pageSize, take: query.pageSize }),
    ]);
    return { items: await repository.batchDtos(db, rows), meta: { page: query.page, pageSize: query.pageSize, total, totalPages: Math.max(1, Math.ceil(total / query.pageSize)) } };
  }

  async reconciliation() {
    return repository.reconciliation(await this.options.database());
  }
}
