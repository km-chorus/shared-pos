import type { Logger } from 'pino';
import { Prisma, type PrismaClient } from '@pos/database';
import type { BusinessEdition, CompleteSaleResult, SaleDto, SaleListResult } from '@pos/shared-types';
import { AppError, validationError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import type { InventoryService } from '../inventory/inventory.service.js';
import * as inventoryRepository from '../inventory/inventory.repository.js';
import type { BatchService, LockedPlan } from '../batches/batches.service.js';
import { businessRange } from '../batches/expiry.js';
import { listSales, saleInclude, toSaleDto } from './sales.repository.js';
import type { CompleteSaleInput, SaleListQuery } from './sales.schemas.js';

/**
 * Completing a sale (point of sale) and reading sales back (Sales History, reports).
 *
 * One checkout is one transaction (it has the database to itself, as receiving, adjustments and the allocator
 * do): read every product on the cart, plan each line's batches earliest-expiry-first, price each batch
 * (its own selling price, or the product's), check the payment, then write the sale, its items with their
 * batch allocations and costs, the payment, one SALE stock movement per batch and an audit entry. Any
 * failure rolls everything back: stock is never deducted without a recorded sale, and a sale is never
 * recorded without its stock.
 *
 * The till chooses a sale id (clientRequestId) once per checkout. Sending it again returns the original
 * sale, so a double click, or a retry after a lost reply, can never record a sale twice.
 */

type Tx = Prisma.TransactionClient;

interface Actor {
  actorId: string;
  requestId?: string | undefined;
}

interface SalesServiceOptions {
  database: () => Promise<PrismaClient>;
  inventory: InventoryService;
  batches: BatchService;
  edition: BusinessEdition;
  logger: Logger;
  now?: () => Date;
}

const RECEIPT_PREFIX: Record<BusinessEdition, string> = { 'drug-store': 'DS', 'agro-chemicals': 'AG', supermarket: 'SM' };

/** Cedis as whole pesewas, so totals and change are exact. */
const pesewas = (amount: Prisma.Decimal.Value) => new Prisma.Decimal(amount).times(100).toDecimalPlaces(0).toNumber();
const cedis = (value: number) => new Prisma.Decimal(value).dividedBy(100).toFixed(2);
const ghs = (value: number) => `GH₵${(value / 100).toLocaleString('en-GH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const saleNotFound = () => new AppError(404, 'SALE_NOT_FOUND', 'This sale was not found.');

/** Prisma's unique-constraint error, and which index it hit. */
const uniqueTarget = (error: unknown): string | null => {
  const known = error as { code?: string; meta?: { target?: unknown } } | null;
  if (known?.code !== 'P2002') return null;
  const target = known.meta?.target;
  return Array.isArray(target) ? target.join(',') : String(target ?? '');
};

interface PricedItem {
  productId: string;
  productName: string;
  sku: string;
  packaging: string | null;
  unitPrice: number;
  quantity: number;
  costPesewas: number;
  allocations: Array<{ batchId: string; batchNumber: string | null; expiryDate: string | null; quantity: number; unitCost: string }>;
}

export class SalesService {
  private readonly now: () => Date;

  constructor(private readonly options: SalesServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  private async load(db: PrismaClient | Tx, id: string): Promise<SaleDto> {
    const row = await db.sale.findUnique({ where: { id }, include: saleInclude });
    if (!row) throw saleNotFound();
    return toSaleDto(row);
  }

  async get(id: string): Promise<SaleDto> {
    return this.load(await this.options.database(), id);
  }

  /** Sales matching the query; only those `cashierId` sold, when given (an attendant's own list). */
  async list(query: SaleListQuery, cashierId?: string): Promise<SaleListResult> {
    const db = await this.options.database();
    const { timeZone } = await this.options.batches.businessContext(db);
    const range = query.from || query.to ? businessRange(query.from ?? '2000-01-01', query.to ?? '2999-12-31', timeZone) : {};
    return listSales(db, query, range, cashierId);
  }

  /** The original sale for a repeated checkout, with the stock as it is now. */
  private async replay(db: PrismaClient, clientRequestId: string): Promise<CompleteSaleResult | null> {
    const existing = await db.sale.findUnique({ where: { clientRequestId }, select: { id: true } });
    return existing ? this.result(db, existing.id, true) : null;
  }

  private async result(db: PrismaClient, saleId: string, replayed: boolean): Promise<CompleteSaleResult> {
    const sale = await this.load(db, saleId);
    const movements = await db.inventoryMovement.findMany({ where: { saleId }, include: inventoryRepository.movementInclude, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] });
    const batchIds = [...new Set(movements.map((movement) => movement.batchId).filter((id): id is string => Boolean(id)))];
    const batches = await inventoryRepository.batchDtos(db, await db.productBatch.findMany({ where: { id: { in: batchIds } } }));
    return { sale, replayed, batches, movements: movements.map(inventoryRepository.toMovementDto) };
  }

  async complete(input: CompleteSaleInput, actor: Actor): Promise<CompleteSaleResult> {
    const db = await this.options.database();
    const earlier = await this.replay(db, input.clientRequestId);
    if (earlier) return earlier;

    // The same product twice on one cart is one line.
    const quantities = new Map<string, number>();
    for (const line of input.lines) quantities.set(line.productId, (quantities.get(line.productId) ?? 0) + line.quantity);

    let saleId: string;
    try {
      saleId = await this.options.inventory.transaction((tx) => this.record(tx, input, quantities, actor));
    } catch (error) {
      const target = uniqueTarget(error);
      // Two submissions of the same checkout raced: the other one won, so return its sale.
      if (target?.includes('clientRequestId')) {
        const raced = await this.replay(db, input.clientRequestId);
        if (raced) return raced;
      }
      if (target?.includes('method') || target?.includes('reference')) {
        throw new AppError(409, 'DUPLICATE_MOMO_REFERENCE', 'This Mobile Money transaction ID is already recorded on another sale. Check the ID.', [{ path: 'body.payment.reference', message: 'Already recorded on another sale.' }]);
      }
      throw error;
    }
    const result = await this.result(db, saleId, false);
    this.options.logger.info({ requestId: actor.requestId, receipt: result.sale.receiptNumber, lines: result.sale.items.length }, 'Sale completed');
    return result;
  }

  private async record(tx: Tx, input: CompleteSaleInput, quantities: Map<string, number>, actor: Actor): Promise<string> {
    // A racing submission of the same checkout may have committed while this one waited.
    if (await tx.sale.findUnique({ where: { clientRequestId: input.clientRequestId }, select: { id: true } })) {
      throw Object.assign(new Error('duplicate checkout'), { code: 'P2002', meta: { target: ['clientRequestId'] } });
    }
    const ids = [...quantities.keys()];
    const locked = new Map((await this.options.inventory.lockProducts(tx, ids)).map((product) => [product.id, product]));
    const details = new Map((await tx.product.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, sku: true, sellingPrice: true, packagingAmount: true, packagingUnit: true } })).map((product) => [product.id, product]));

    const problems: Array<{ path: string; message: string }> = [];
    input.lines.forEach((line, index) => {
      const product = locked.get(line.productId);
      if (!product) problems.push({ path: `body.lines.${index}.productId`, message: 'This product was not found.' });
      else if (product.status !== 'ACTIVE') problems.push({ path: `body.lines.${index}.productId`, message: `${product.name} is inactive and can't be sold.` });
    });
    if (problems.length > 0) throw validationError(problems);

    const { today } = await this.options.batches.businessContext(tx);
    const plans: LockedPlan[] = [];
    const shortages: Array<{ path: string; message: string }> = [];
    for (const [productId, quantity] of quantities) {
      try {
        plans.push(await this.options.batches.planLocked(tx, { id: productId, name: locked.get(productId)!.name }, quantity, today));
      } catch (error) {
        if (error instanceof AppError && error.code === 'INSUFFICIENT_STOCK') {
          shortages.push({ path: `body.lines.${input.lines.findIndex((line) => line.productId === productId)}.quantity`, message: error.message });
        } else throw error;
      }
    }
    if (shortages.length > 0) throw new AppError(409, 'INSUFFICIENT_STOCK', shortages.map((item) => item.message).join(' '), shortages);

    // Price each batch: its own selling price, or the product's. One sale item per product and price.
    const items: PricedItem[] = [];
    for (const plan of plans) {
      const product = details.get(plan.productId)!;
      const packaging = product.packagingAmount !== null && product.packagingUnit ? `${Number(product.packagingAmount)} ${product.packagingUnit}` : null;
      const byPrice = new Map<number, PricedItem>();
      for (const allocation of plan.allocations) {
        const price = pesewas(allocation.sellingPrice ?? product.sellingPrice);
        let item = byPrice.get(price);
        if (!item) {
          item = { productId: product.id, productName: product.name, sku: product.sku, packaging, unitPrice: price, quantity: 0, costPesewas: 0, allocations: [] };
          byPrice.set(price, item);
          items.push(item);
        }
        item.quantity += allocation.quantity;
        item.costPesewas += pesewas(allocation.unitCost) * allocation.quantity;
        item.allocations.push({ batchId: allocation.batchId, batchNumber: allocation.batchNumber, expiryDate: allocation.expiryDate, quantity: allocation.quantity, unitCost: allocation.unitCost });
      }
    }
    const subtotal = items.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
    const discount = 0; // No discount policy exists yet; the field is kept for receipts and reports.
    const total = subtotal - discount;
    if (pesewas(input.expectedTotal) !== total) {
      throw new AppError(409, 'PRICE_CHANGED', `The total is now ${ghs(total)}, not ${ghs(pesewas(input.expectedTotal))}: prices or batches changed. Review the cart and take payment again.`, [{ path: 'body.expectedTotal', message: `The total is ${ghs(total)}.` }]);
    }

    // Payment: the full amount is always taken. Cash may be more (change is given); Mobile Money is exact.
    let received = total;
    if (input.payment.method === 'cash') {
      received = pesewas(input.payment.amountReceived);
      if (received < total) throw validationError([{ path: 'body.payment.amountReceived', message: `Cash received is ${ghs(total - received)} short of the amount payable.` }]);
    }
    const change = received - total;

    const receiptNumber = await this.nextReceipt(tx);
    const soldAt = this.now();
    const sale = await tx.sale.create({
      data: {
        receiptNumber, clientRequestId: input.clientRequestId, status: 'COMPLETED', soldAt,
        subtotal: cedis(subtotal), discountTotal: cedis(discount), totalAmount: cedis(total), amountReceived: cedis(received), changeGiven: cedis(change),
        cashierId: actor.actorId,
      },
      select: { id: true },
    });
    for (const plan of plans) await this.options.batches.applyPlan(tx, plan, { reference: receiptNumber, saleId: sale.id, actorId: actor.actorId, occurredAt: soldAt });
    for (const item of items) {
      await tx.saleItem.create({
        data: {
          saleId: sale.id, productId: item.productId, productName: item.productName, sku: item.sku, packaging: item.packaging,
          quantity: item.quantity, unitPrice: cedis(item.unitPrice), unitCost: cedis(Math.round(item.costPesewas / item.quantity)), lineTotal: cedis(item.unitPrice * item.quantity),
          allocations: { create: item.allocations.map((allocation) => ({ batchId: allocation.batchId, batchNumber: allocation.batchNumber, expiryDate: allocation.expiryDate ? new Date(allocation.expiryDate) : null, quantity: allocation.quantity, unitCost: allocation.unitCost })) },
        },
      });
    }
    await tx.payment.create({
      data: {
        saleId: sale.id, method: input.payment.method === 'cash' ? 'CASH' : 'MOMO', amount: cedis(total), status: 'CONFIRMED',
        reference: input.payment.method === 'momo' ? input.payment.reference : null, paidAt: soldAt, confirmedById: actor.actorId,
      },
    });
    await recordAudit(tx, this.options.logger, {
      action: 'sales.complete', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'sale', entityId: sale.id,
      details: { receiptNumber, total: cedis(total), method: input.payment.method, lines: items.length, units: items.reduce((sum, item) => sum + item.quantity, 0) },
      ...(actor.requestId ? { requestId: actor.requestId } : {}),
    });
    return sale.id;
  }

  /** DS-000001 (Drug Store), AG-000001 (Agro-Chemicals) or SM-000001 (Supermarket). Counted inside the checkout transaction. */
  private async nextReceipt(tx: Tx): Promise<string> {
    await tx.$executeRaw`INSERT INTO document_counters (name, value) VALUES ('RECEIPT', 1) ON CONFLICT(name) DO UPDATE SET value = value + 1`;
    const [row] = await tx.$queryRaw<Array<{ value: number }>>`SELECT value FROM document_counters WHERE name = 'RECEIPT'`;
    return `${RECEIPT_PREFIX[this.options.edition]}-${String(row!.value).padStart(6, '0')}`;
  }
}
