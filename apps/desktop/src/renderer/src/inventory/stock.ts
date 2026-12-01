import { calendarDaysRemaining, expiryWindows, isLowStock } from '../lib/stockRules.js';
import type {
  AdjustmentDirection,
  AdjustmentType,
  MovementType,
  Product,
  ProductBatch,
  StockMovement,
  StockReceipt,
  UnitOfMeasure,
} from './types.js';

export type BatchStatus = 'expired' | 'expires-soon' | 'approaching' | 'in-date' | 'no-expiry' | 'empty';

export interface StockSummary {
  /** Quantity that can be sold: every batch with stock that has not expired. */
  available: number;
  expiredQuantity: number;
  /** Sellable quantity that expires within the near-expiry horizon. */
  expiringQuantity: number;
  activeBatches: number;
  nextExpiry: string | null;
  /** Everything physically held, expired batches included. Movements record this figure. */
  onHand: number;
  /** Available units valued at each batch's own purchase cost. */
  value: number;
  lowStock: boolean;
  outOfStock: boolean;
}

export function batchStatus(batch: ProductBatch, now: Date): BatchStatus {
  if (batch.quantity <= 0) return 'empty';
  if (!batch.expiryDate) return 'no-expiry';
  const days = calendarDaysRemaining(batch.expiryDate, now);
  if (days < 0) return 'expired';
  if (days <= expiryWindows().first) return 'expires-soon';
  if (days <= expiryWindows().third) return 'approaching';
  return 'in-date';
}

export function summarizeStock(product: Product, batches: ProductBatch[], now: Date): StockSummary {
  let available = 0;
  let expiredQuantity = 0;
  let expiringQuantity = 0;
  let activeBatches = 0;
  let nextExpiry: string | null = null;
  let onHand = 0;
  let value = 0;

  for (const batch of batches) {
    if (batch.productId !== product.id) continue;
    const status = batchStatus(batch, now);
    if (status === 'empty') continue;
    onHand += batch.quantity;
    if (status === 'expired') {
      expiredQuantity += batch.quantity;
      continue;
    }
    // Quarantined and recalled stock is held, not sellable: the same rule as the service.
    if (batch.status === 'quarantined' || batch.status === 'recalled') continue;
    available += batch.quantity;
    value += batch.quantity * batch.unitCost;
    activeBatches += 1;
    if (status === 'expires-soon' || status === 'approaching') expiringQuantity += batch.quantity;
    if (batch.expiryDate && (nextExpiry === null || batch.expiryDate < nextExpiry)) nextExpiry = batch.expiryDate;
  }

  return {
    available,
    expiredQuantity,
    expiringQuantity,
    activeBatches,
    nextExpiry,
    onHand,
    value,
    lowStock: isLowStock(available, product.reorderLevel),
    outOfStock: available === 0,
  };
}

const UNIT_PLURALS: Record<UnitOfMeasure, string> = {
  Pack: 'packs', Box: 'boxes', Bottle: 'bottles', Strip: 'strips', Sachet: 'sachets', Tube: 'tubes', Piece: 'pieces', Vial: 'vials',
  Jerrycan: 'jerrycans', Bag: 'bags', Packet: 'packets', Tin: 'tins', Carton: 'cartons', Drum: 'drums',
  Can: 'cans', Jar: 'jars', Roll: 'rolls', Loaf: 'loaves', Dozen: 'dozen',
};

/** A quantity with its unit in words: 1 box, 14 boxes. */
export function formatQuantity(quantity: number, unit: UnitOfMeasure): string {
  return `${quantity} ${quantity === 1 ? unit.toLowerCase() : UNIT_PLURALS[unit]}`;
}

export function unitLabel(quantity: number, unit: UnitOfMeasure): string {
  return quantity === 1 ? unit.toLowerCase() : UNIT_PLURALS[unit];
}

export type StockStatus = 'in-stock' | 'low-stock' | 'out-of-stock';

export const STOCK_STATUS_LABELS: Record<StockStatus, string> = {
  'in-stock': 'In stock',
  'low-stock': 'Low stock',
  'out-of-stock': 'Out of stock',
};

/** Status of what can be sold: out at zero, low at or below the reorder level, otherwise in stock. */
export function stockStatus(summary: Pick<StockSummary, 'outOfStock' | 'lowStock'>): StockStatus {
  if (summary.outOfStock) return 'out-of-stock';
  if (summary.lowStock) return 'low-stock';
  return 'in-stock';
}

/** Lost stock and corrections are general adjustments; the other kinds have their own movement type. */
export function movementTypeFor(adjustment: AdjustmentType): MovementType {
  switch (adjustment) {
    case 'damaged': return 'damaged';
    case 'expired': return 'expired';
    case 'returned': return 'returned';
    case 'other': return 'other';
    case 'lost':
    case 'correction': return 'adjustment';
  }
}

/** Total physically held for one product across all its batches. */
export function onHandFor(productId: string, batches: ProductBatch[]): number {
  return batches.reduce((total, batch) => (batch.productId === productId ? total + batch.quantity : total), 0);
}

/** Directions an adjustment type allows. Damage, expiry and loss can only take stock away. */
export function allowedDirections(type: AdjustmentType): AdjustmentDirection[] {
  return type === 'damaged' || type === 'expired' || type === 'lost' ? ['decrease'] : ['increase', 'decrease'];
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/** A received line after validation: numbers parsed, optional values null. */
export interface ReceiptLineInput {
  productId: string;
  quantity: number;
  unitCost: number;
  batchNumber: string | null;
  manufactureDate: string | null;
  expiryDate: string | null;
}

export interface ReceiptInput {
  receivedDate: string;
  supplierName: string | null;
  purchaseReference: string | null;
  notes: string | null;
  lines: ReceiptLineInput[];
}

export interface LedgerMeta {
  /** When the change is recorded. */
  at: string;
  actor: string;
  /** Builds unique ids for new records. */
  newId: (prefix: string) => string;
}

/**
 * The batch a received line belongs to, if one exists: the same batch number with the same expiry,
 * or, for products without batch tracking, their single untracked stock record.
 */
export function findMatchingBatch(line: Pick<ReceiptLineInput, 'productId' | 'batchNumber' | 'expiryDate'>, batches: ProductBatch[]): ProductBatch | undefined {
  return batches.find((batch) => batch.productId === line.productId
    && (batch.batchNumber ?? null) === (line.batchNumber ?? null)
    && (batch.batchNumber === null || batch.expiryDate === line.expiryDate));
}

/**
 * Applies a validated receipt: adds to a matching batch (cost becomes the quantity-weighted average)
 * or creates a new batch, and writes one "Stock received" movement per line.
 */
export function applyReceipt(
  batches: ProductBatch[],
  input: ReceiptInput,
  reference: string,
  meta: LedgerMeta,
): { batches: ProductBatch[]; receipt: StockReceipt; movements: StockMovement[] } {
  const receiptId = meta.newId('rcp');
  let next = [...batches];
  const movements: StockMovement[] = [];
  const lines: StockReceipt['lines'] = [];

  for (const line of input.lines) {
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) throw new Error('Received quantities must be whole numbers above zero.');
    const before = onHandFor(line.productId, next);
    const existing = findMatchingBatch(line, next);
    let batchId: string;
    if (existing) {
      batchId = existing.id;
      const quantity = existing.quantity + line.quantity;
      const unitCost = round2((existing.quantity * existing.unitCost + line.quantity * line.unitCost) / quantity);
      next = next.map((batch) => (batch.id === existing.id ? { ...batch, quantity, unitCost, manufactureDate: batch.manufactureDate ?? line.manufactureDate } : batch));
    } else {
      batchId = meta.newId('bat');
      next = [...next, {
        id: batchId,
        productId: line.productId,
        batchNumber: line.batchNumber,
        quantity: line.quantity,
        manufactureDate: line.manufactureDate,
        expiryDate: line.expiryDate,
        unitCost: line.unitCost,
        receivedAt: meta.at,
        receiptId,
      }];
    }
    lines.push({ productId: line.productId, batchId, quantity: line.quantity, unitCost: line.unitCost });
    movements.push({
      id: meta.newId('mov'),
      at: meta.at,
      productId: line.productId,
      batchId,
      type: 'received',
      adjustmentType: null,
      quantityIn: line.quantity,
      quantityOut: 0,
      previousStock: before,
      newStock: before + line.quantity,
      reference,
      notes: [input.supplierName, input.purchaseReference, input.notes].filter(Boolean).join(' · ') || null,
      actor: meta.actor,
    });
  }

  const receipt: StockReceipt = {
    id: receiptId,
    reference,
    receivedDate: input.receivedDate,
    supplierName: input.supplierName,
    purchaseReference: input.purchaseReference,
    notes: input.notes,
    recordedAt: meta.at,
    actor: meta.actor,
    lines,
  };
  return { batches: next, receipt, movements };
}

export interface AdjustmentInput {
  productId: string;
  /** The batch to change; null only for a product that does not track batches. */
  batchId: string | null;
  type: AdjustmentType;
  direction: AdjustmentDirection;
  quantity: number;
  reason: string;
  /** Date only (YYYY-MM-DD) the change happened. */
  date: string;
}

/**
 * Applies a validated adjustment to one batch and writes its movement.
 * Refuses anything that would take a batch below zero, so stock can never go negative.
 */
export function applyAdjustment(
  batches: ProductBatch[],
  input: AdjustmentInput,
  reference: string,
  meta: LedgerMeta,
): { batches: ProductBatch[]; movement: StockMovement } {
  if (!Number.isInteger(input.quantity) || input.quantity <= 0) throw new Error('Adjustment quantities must be whole numbers above zero.');
  if (!allowedDirections(input.type).includes(input.direction)) throw new Error('This adjustment type can only reduce stock.');

  let target = input.batchId
    ? batches.find((batch) => batch.id === input.batchId && batch.productId === input.productId)
    : batches.find((batch) => batch.productId === input.productId && batch.batchNumber === null);
  let next = [...batches];

  if (!target) {
    if (input.batchId || input.direction === 'decrease') throw new Error('There is no stock to reduce for this product.');
    // An increase on an untracked product that has never had stock creates its single stock record.
    target = { id: meta.newId('bat'), productId: input.productId, batchNumber: null, quantity: 0, manufactureDate: null, expiryDate: null, unitCost: 0, receivedAt: meta.at, receiptId: '' };
    next = [...next, target];
  }

  const signed = input.direction === 'increase' ? input.quantity : -input.quantity;
  if (target.quantity + signed < 0) throw new Error(`Only ${target.quantity} available to remove from this batch.`);

  const before = onHandFor(input.productId, next);
  const targetId = target.id;
  next = next.map((batch) => (batch.id === targetId ? { ...batch, quantity: batch.quantity + signed } : batch));

  return {
    batches: next,
    movement: {
      id: meta.newId('mov'),
      at: meta.at,
      productId: input.productId,
      batchId: targetId,
      type: movementTypeFor(input.type),
      adjustmentType: input.type,
      quantityIn: Math.max(signed, 0),
      quantityOut: Math.max(-signed, 0),
      previousStock: before,
      newStock: before + signed,
      reference,
      notes: input.reason.trim(),
      actor: meta.actor,
    },
  };
}

/** The next number in a GRN-0001 / ADJ-0001 / PUR-0001 sequence, continuing from the highest already used. */
export function nextReference(prefix: 'GRN' | 'ADJ' | 'PUR', existing: string[]): string {
  const highest = existing
    .filter((reference) => reference.startsWith(`${prefix}-`))
    .reduce((max, reference) => Math.max(max, Number(reference.slice(prefix.length + 1)) || 0), 0);
  return `${prefix}-${String(highest + 1).padStart(4, '0')}`;
}
