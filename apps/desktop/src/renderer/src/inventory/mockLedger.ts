/**
 * Builds a consistent demonstration inventory from a catalogue: batches, the goods-received notes that
 * brought them in, later adjustments, and the stock ledger replayed in time order so every running total
 * reconciles with today's batch quantities. Shared by both editions' demonstration data.
 */
import { movementTypeFor } from './stock.js';
import type { AdjustmentType, Product, ProductActivity, ProductBatch, StockMovement, StockReceipt, StockReceiptLine } from './types.js';

export interface ProductMockData {
  products: Product[];
  batches: ProductBatch[];
  activity: ProductActivity[];
  receipts: StockReceipt[];
  movements: StockMovement[];
}

/** [productId, batchNumber, quantity, manufacturedDaysAgo, expiresInDays, receivedDaysAgo] */
export type BatchRow = [string, string | null, number, number | null, number | null, number];

/** [batchId, adjustment type, signed quantity, days ago, reason] */
export type AdjustmentRow = [string, AdjustmentType, number, number, string];

export interface MockCatalogue {
  products: Product[];
  batchRows: BatchRow[];
  /** Batches bought at a different price from the product's current cost. */
  batchCostOverrides: Record<string, number>;
  adjustmentRows: AdjustmentRow[];
  staff: string[];
  /** Product changes after registration, for the activity history. */
  extraActivity: ProductActivity[];
}

export function daysFrom(now: Date, days: number, hour = 9): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + days, hour, 0, 0, 0);
}

export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

type LedgerEvent =
  | { at: string; kind: 'receipt'; receipt: StockReceipt; line: StockReceiptLine }
  | { at: string; kind: 'adjustment'; batch: ProductBatch; type: AdjustmentType; signed: number; reason: string; reference: string };

export function buildMockInventory(catalogue: MockCatalogue, now: Date): ProductMockData {
  const { products, batchRows, batchCostOverrides, adjustmentRows, staff } = catalogue;
  const productById = new Map(products.map((product) => [product.id, product]));

  // Deliveries that arrived on the same day form one multi-product receipt.
  const receivedDays = [...new Set(batchRows.map((row) => row[5]))].sort((a, b) => b - a);
  const receiptIdForDay = new Map(receivedDays.map((day, index) => [day, `rcp-${String(index + 1).padStart(3, '0')}`]));

  const batches: ProductBatch[] = batchRows.map(([productId, batchNumber, quantity, manufacturedDaysAgo, expiresInDays, receivedDaysAgo], index) => {
    const id = `bat-${String(index + 1).padStart(3, '0')}`;
    return {
      id,
      productId,
      batchNumber,
      quantity,
      manufactureDate: manufacturedDaysAgo === null ? null : isoDate(daysFrom(now, -manufacturedDaysAgo)),
      expiryDate: expiresInDays === null ? null : isoDate(daysFrom(now, expiresInDays)),
      unitCost: batchCostOverrides[id] ?? productById.get(productId)!.purchaseCost,
      receivedAt: daysFrom(now, -receivedDaysAgo, 11).toISOString(),
      receiptId: receiptIdForDay.get(receivedDaysAgo)!,
    };
  });
  const batchById = new Map(batches.map((batch) => [batch.id, batch]));

  // What each batch held on arrival: today's quantity minus every later adjustment.
  const receivedQuantity = new Map(batches.map((batch) => [batch.id, batch.quantity]));
  for (const [batchId, , signed] of adjustmentRows) receivedQuantity.set(batchId, receivedQuantity.get(batchId)! - signed);

  const receipts: StockReceipt[] = receivedDays.map((day, index) => {
    const id = receiptIdForDay.get(day)!;
    const lines = batches.filter((batch) => batch.receiptId === id);
    const supplier = productById.get(lines[0]!.productId)!.manufacturer;
    return {
      id,
      reference: `GRN-${String(index + 1).padStart(4, '0')}`,
      receivedDate: isoDate(daysFrom(now, -day)),
      supplierName: index % 3 === 2 ? null : supplier,
      purchaseReference: index % 2 === 0 ? `INV-${4200 + index * 17}` : null,
      notes: null,
      recordedAt: daysFrom(now, -day, 11).toISOString(),
      actor: staff[index % staff.length]!,
      lines: lines.map((batch) => ({ productId: batch.productId, batchId: batch.id, quantity: receivedQuantity.get(batch.id)!, unitCost: batch.unitCost })),
    };
  });

  // Replay receipts and adjustments in time order so every running total reconciles.
  const events: LedgerEvent[] = [
    ...receipts.flatMap((receipt) => receipt.lines.map((line): LedgerEvent => ({ at: receipt.recordedAt, kind: 'receipt', receipt, line }))),
    // Adjustment numbers follow the order the adjustments happened.
    ...[...adjustmentRows].sort((left, right) => right[3] - left[3]).map(([batchId, type, signed, daysAgo, reason], index): LedgerEvent => ({
      at: daysFrom(now, -daysAgo, 16).toISOString(),
      kind: 'adjustment',
      batch: batchById.get(batchId)!,
      type,
      signed,
      reason,
      reference: `ADJ-${String(index + 1).padStart(4, '0')}`,
    })),
  ].sort((left, right) => left.at.localeCompare(right.at));

  const onHand = new Map<string, number>();
  const movements: StockMovement[] = events.map((event, index) => {
    const productId = event.kind === 'receipt' ? event.line.productId : event.batch.productId;
    const before = onHand.get(productId) ?? 0;
    const change = event.kind === 'receipt' ? event.line.quantity : event.signed;
    onHand.set(productId, before + change);
    return {
      id: `mov-${String(index + 1).padStart(4, '0')}`,
      at: event.at,
      productId,
      batchId: event.kind === 'receipt' ? event.line.batchId : event.batch.id,
      type: event.kind === 'receipt' ? 'received' : movementTypeFor(event.type),
      adjustmentType: event.kind === 'receipt' ? null : event.type,
      quantityIn: Math.max(change, 0),
      quantityOut: Math.max(-change, 0),
      previousStock: before,
      newStock: before + change,
      reference: event.kind === 'receipt' ? event.receipt.reference : event.reference,
      notes: event.kind === 'receipt'
        ? [event.receipt.supplierName, event.receipt.purchaseReference].filter(Boolean).join(' · ') || null
        : event.reason,
      actor: event.kind === 'receipt' ? event.receipt.actor : 'Store owner',
    };
  });

  const activity: ProductActivity[] = products.map((product): ProductActivity => ({
    id: `act-${product.id}-created`, productId: product.id, type: 'created', at: product.createdAt, actor: 'Store owner', summary: 'Product registered',
  }));
  activity.push(...catalogue.extraActivity);

  return { products, batches, activity, receipts, movements };
}
