import { describe, expect, it } from 'vitest';
import { createProductMockData } from '../../../inventory/mockData.js';
import { applyAdjustment, applyReceipt, nextReference, onHandFor, summarizeStock, type LedgerMeta } from '../../../inventory/stock.js';
import { buildInventoryRows, filterInventory, filterMovements, sortInventory, summarizeInventory } from './inventoryQuery.js';
import {
  emptyReceiptLine,
  receiptHasErrors,
  receiptPreview,
  toAdjustmentInput,
  toReceiptInput,
  validateAdjustment,
  validateReceipt,
  type AdjustmentDraft,
  type ReceiptDraft,
} from './stockValidation.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const today = '2026-11-15';
const data = createProductMockData(now);
const context = { products: data.products, batches: data.batches, today };
let counter = 0;
const meta: LedgerMeta = { at: now.toISOString(), actor: 'Tester', newId: (prefix) => `${prefix}-t${(counter += 1)}` };
const product = (id: string) => data.products.find((item) => item.id === id)!;

const receiptDraft = (overrides: Partial<ReceiptDraft['lines'][number]> = {}, header: Partial<ReceiptDraft> = {}): ReceiptDraft => ({
  receivedDate: today,
  supplierName: 'Accra Medical Distributors',
  purchaseReference: 'INV-9001',
  notes: '',
  lines: [{ ...emptyReceiptLine('a', product('prd-001')), quantity: '20', batchNumber: 'PCM-26X01', manufactureDate: '2026-09-01', expiryDate: '2028-09-01', ...overrides }],
  ...header,
});

describe('mock ledger', () => {
  it('reconciles: every product’s movements add up to what it holds today', () => {
    for (const item of data.products) {
      const movements = data.movements.filter((movement) => movement.productId === item.id);
      const net = movements.reduce((total, movement) => total + movement.quantityIn - movement.quantityOut, 0);
      expect(net).toBe(onHandFor(item.id, data.batches));
      if (movements.length > 0) expect(movements.at(-1)!.newStock).toBe(onHandFor(item.id, data.batches));
      for (const movement of movements) expect(movement.newStock).toBe(movement.previousStock + movement.quantityIn - movement.quantityOut);
    }
  });

  it('links every batch to a receipt and numbers receipts and adjustments in sequence', () => {
    const receiptIds = new Set(data.receipts.map((receipt) => receipt.id));
    expect(data.batches.every((batch) => receiptIds.has(batch.receiptId))).toBe(true);
    expect(data.receipts.some((receipt) => receipt.lines.length > 1)).toBe(true);
    expect(data.movements.filter((movement) => movement.type !== 'received').map((movement) => movement.reference).sort()).toEqual(['ADJ-0001', 'ADJ-0002', 'ADJ-0003', 'ADJ-0004', 'ADJ-0005', 'ADJ-0006']);
  });
});

describe('inventory figures', () => {
  const rows = buildInventoryRows(data.products, data.batches, data.movements, now);

  it('values stock at each batch’s own cost and leaves expired stock out', () => {
    // Paracetamol: 8 boxes bought at 10.80 and 10 at 11.25.
    expect(summarizeStock(product('prd-001'), data.batches, now).value).toBeCloseTo(8 * 10.8 + 10 * 11.25, 2);
    // Multivitamin: the 7 expired bottles are on hand but neither available nor valued.
    const multivitamin = summarizeStock(product('prd-009'), data.batches, now);
    expect(multivitamin).toMatchObject({ onHand: 34, available: 27 });
    expect(multivitamin.value).toBeCloseTo(27 * 22, 2);
  });

  it('computes the summary cards from the rows', () => {
    const summary = summarizeInventory(rows);
    expect(summary.totalProducts).toBe(data.products.length);
    expect(summary.totalUnits).toBe(rows.reduce((total, row) => total + row.stock.available, 0));
    expect(summary.outOfStock).toBe(rows.filter((row) => row.stock.available === 0).length);
    expect(summary.lowStock).toBe(rows.filter((row) => row.stock.available > 0 && row.stock.available <= row.product.reorderLevel).length);
    expect(summary.totalValue).toBeCloseTo(rows.reduce((total, row) => total + row.stock.value, 0), 2);
  });

  it('filters by status and search, and sorts by value', () => {
    expect(filterInventory(rows, '', 'out-of-stock').every((row) => row.stock.available === 0)).toBe(true);
    expect(filterInventory(rows, 'ors-sch', 'all').map((row) => row.product.id)).toEqual(['prd-019']);
    expect(filterInventory(rows, '6034000160019', 'all').map((row) => row.product.id)).toEqual(['prd-015']);
    const values = sortInventory(rows, 'value', 'desc').map((row) => row.stock.value);
    expect(values).toEqual([...values].sort((a, b) => b - a));
  });

  it('records when each product’s stock last changed', () => {
    const paracetamol = rows.find((row) => row.product.id === 'prd-001')!;
    const latest = data.movements.filter((movement) => movement.productId === 'prd-001').map((movement) => movement.at).sort().at(-1);
    expect(paracetamol.lastUpdate).toBe(latest);
  });
});

describe('receiving stock', () => {
  it('accepts a complete receipt and adds a new batch with its own cost', () => {
    const validation = validateReceipt(receiptDraft({ unitCost: '11.90' }), context);
    expect(receiptHasErrors(validation)).toBe(false);
    const input = toReceiptInput(receiptDraft({ unitCost: '11.90' }), context);
    const before = onHandFor('prd-001', data.batches);
    const result = applyReceipt(data.batches, input, 'GRN-9999', meta);
    expect(onHandFor('prd-001', result.batches)).toBe(before + 20);
    const created = result.batches.find((batch) => batch.batchNumber === 'PCM-26X01')!;
    expect(created).toMatchObject({ quantity: 20, unitCost: 11.9, expiryDate: '2028-09-01', receiptId: result.receipt.id });
    expect(result.movements[0]).toMatchObject({ type: 'received', quantityIn: 20, previousStock: before, newStock: before + 20, reference: 'GRN-9999' });
    expect(result.movements[0]!.notes).toBe('Accra Medical Distributors · INV-9001');
  });

  it('receives several products on one receipt and previews running totals', () => {
    const draft = receiptDraft();
    draft.lines.push({ ...emptyReceiptLine('b', product('prd-001')), quantity: '5', batchNumber: 'PCM-26X02', expiryDate: '2028-10-01' });
    draft.lines.push({ ...emptyReceiptLine('c', product('prd-022')), quantity: '10' });
    expect(receiptHasErrors(validateReceipt(draft, context))).toBe(false);
    const input = toReceiptInput(draft, context);
    const preview = receiptPreview(input, data.batches);
    const start = onHandFor('prd-001', data.batches);
    expect(preview.map((row) => [row.before, row.after])).toEqual([[start, start + 20], [start + 20, start + 25], [14, 24]]);
    const result = applyReceipt(data.batches, input, 'GRN-9998', meta);
    expect(result.receipt.lines).toHaveLength(3);
    expect(result.movements).toHaveLength(3);
    // The untracked product adds to its single stock record instead of creating a batch.
    expect(result.batches.filter((batch) => batch.productId === 'prd-022')).toHaveLength(1);
  });

  it('adds to an existing batch with the same number and expiry, averaging the cost', () => {
    const existing = data.batches.find((batch) => batch.id === 'bat-002')!;
    const draft = receiptDraft({ batchNumber: existing.batchNumber!.toLowerCase(), expiryDate: existing.expiryDate!, manufactureDate: '', quantity: '10', unitCost: '12.25' });
    const validation = validateReceipt(draft, context);
    expect(receiptHasErrors(validation)).toBe(false);
    expect(validation.warnings.a?.batchNumber).toMatch(/Adds to existing batch/);
    const result = applyReceipt(data.batches, toReceiptInput(draft, context), 'GRN-9997', meta);
    const merged = result.batches.find((batch) => batch.id === 'bat-002')!;
    expect(merged.quantity).toBe(existing.quantity + 10);
    expect(merged.unitCost).toBeCloseTo((existing.quantity * existing.unitCost + 10 * 12.25) / (existing.quantity + 10), 2);
  });

  it('requires a product, a positive whole quantity, a cost, and batch and expiry for tracked medicines', () => {
    const errors = validateReceipt(receiptDraft({ productId: '', quantity: '0', unitCost: '' }), context).lines.a!;
    expect(Object.keys(errors).sort()).toEqual(['productId', 'quantity', 'unitCost']);
    expect(validateReceipt(receiptDraft({ quantity: '-4' }), context).lines.a!.quantity).toMatch(/negative/);
    expect(validateReceipt(receiptDraft({ quantity: '2.5' }), context).lines.a!.quantity).toMatch(/whole/);
    const tracked = validateReceipt(receiptDraft({ batchNumber: '', expiryDate: '' }), context).lines.a!;
    expect(tracked.batchNumber).toBeDefined();
    expect(tracked.expiryDate).toBeDefined();
    // A product without batch or expiry tracking needs neither.
    const untracked = validateReceipt(receiptDraft({ ...emptyReceiptLine('a', product('prd-023')), quantity: '3' }), context);
    expect(receiptHasErrors(untracked)).toBe(false);
  });

  it('checks dates: no future receipt, no expired stock, manufacture before expiry and receipt', () => {
    expect(validateReceipt(receiptDraft({}, { receivedDate: '2026-11-16' }), context).header.receivedDate).toMatch(/future/);
    expect(validateReceipt(receiptDraft({ expiryDate: '2026-11-15' }), context).lines.a!.expiryDate).toMatch(/Expires today or earlier/);
    expect(validateReceipt(receiptDraft({ manufactureDate: '2028-10-01' }), context).lines.a!.manufactureDate).toMatch(/future/);
    expect(validateReceipt(receiptDraft({ manufactureDate: '2026-11-10', expiryDate: '2026-11-09' }), context).lines.a!.expiryDate).toBeDefined();
    expect(validateReceipt(receiptDraft({ expiryDate: '2026-31-02' }), context).lines.a!.expiryDate).toMatch(/valid/);
    expect(validateReceipt(receiptDraft({ expiryDate: '2026-12-01' }), context).warnings.a!.expiryDate).toMatch(/Short expiry/);
  });

  it('rejects duplicates, conflicting batch numbers, inactive products and empty receipts', () => {
    const draft = receiptDraft();
    draft.lines.push({ ...draft.lines[0]!, key: 'b' });
    expect(validateReceipt(draft, context).lines.b!.batchNumber).toMatch(/already on this receipt/);
    expect(validateReceipt(receiptDraft({ batchNumber: 'PCM-24A08', expiryDate: '2029-01-01' }), context).lines.a!.batchNumber).toMatch(/already recorded/);
    expect(validateReceipt(receiptDraft({ productId: 'prd-011' }), context).lines.a!.productId).toMatch(/inactive/);
    expect(validateReceipt({ ...receiptDraft(), lines: [] }, context).form).toBe('Add at least one product.');
  });
});

describe('adjusting stock', () => {
  const draft = (overrides: Partial<AdjustmentDraft> = {}): AdjustmentDraft => ({
    productId: 'prd-001', batchId: 'bat-001', type: 'damaged', direction: 'decrease', quantity: '3', reason: 'Water damage', date: today, ...overrides,
  });

  it('previews and applies a decrease, recording it in the ledger', () => {
    const validation = validateAdjustment(draft(), context);
    expect(validation.errors).toEqual({});
    expect(validation.preview).toEqual({ batchBefore: 8, batchAfter: 5, productBefore: 18, productAfter: 15 });
    const result = applyAdjustment(data.batches, toAdjustmentInput(draft(), context), 'ADJ-0100', meta);
    expect(result.batches.find((batch) => batch.id === 'bat-001')!.quantity).toBe(5);
    expect(result.movement).toMatchObject({ type: 'damaged', adjustmentType: 'damaged', quantityOut: 3, previousStock: 18, newStock: 15, notes: 'Water damage' });
  });

  it('never lets stock go negative', () => {
    expect(validateAdjustment(draft({ quantity: '9' }), context).errors.quantity).toMatch(/can’t go below zero/);
    expect(() => applyAdjustment(data.batches, { ...toAdjustmentInput(draft(), context), quantity: 9 }, 'ADJ-0101', meta)).toThrow(/Only 8/);
  });

  it('requires a reason, a batch for tracked products and a sensible date', () => {
    const { errors } = validateAdjustment(draft({ reason: ' ', batchId: '', date: '2026-11-20' }), context);
    expect(Object.keys(errors).sort()).toEqual(['batchId', 'date', 'reason']);
  });

  it('only lets damage, expiry and loss reduce stock', () => {
    expect(validateAdjustment(draft({ type: 'expired', direction: 'increase' }), context).errors.direction).toBeDefined();
    expect(() => applyAdjustment(data.batches, { ...toAdjustmentInput(draft(), context), type: 'lost', direction: 'increase' }, 'ADJ-0102', meta)).toThrow();
    const returned = applyAdjustment(data.batches, toAdjustmentInput(draft({ type: 'returned', direction: 'increase', quantity: '2' }), context), 'ADJ-0103', meta);
    expect(returned.movement).toMatchObject({ type: 'returned', quantityIn: 2 });
  });

  it('writes off an expired batch, which removes it from stock on hand', () => {
    const expired = data.batches.find((batch) => batch.id === 'bat-012')!;
    const input = toAdjustmentInput(draft({ productId: 'prd-009', batchId: 'bat-012', type: 'expired', quantity: String(expired.quantity), reason: 'Expired, sent for disposal' }), context);
    const result = applyAdjustment(data.batches, input, 'ADJ-0104', meta);
    expect(result.movement).toMatchObject({ type: 'expired', previousStock: 34, newStock: 27 });
    expect(summarizeStock(product('prd-009'), result.batches, now)).toMatchObject({ onHand: 27, expiredQuantity: 0, available: 27 });
  });

  it('adjusts untracked products through their single stock record', () => {
    const input = toAdjustmentInput(draft({ productId: 'prd-022', batchId: '', type: 'correction', direction: 'increase', quantity: '4', reason: 'Recount' }), context);
    expect(validateAdjustment(draft({ productId: 'prd-022', batchId: '', type: 'correction', direction: 'increase', quantity: '4', reason: 'Recount' }), context).errors).toEqual({});
    expect(applyAdjustment(data.batches, input, 'ADJ-0105', meta).movement).toMatchObject({ previousStock: 14, newStock: 18, type: 'adjustment' });
  });
});

describe('movement history and references', () => {
  it('filters by type, date and search, newest first', () => {
    const all = filterMovements(data.movements, data.products, data.batches, { search: '', type: 'all', from: '', to: '' });
    expect(all).toHaveLength(data.movements.length);
    expect(all[0]!.movement.at >= all.at(-1)!.movement.at).toBe(true);
    const damaged = filterMovements(data.movements, data.products, data.batches, { search: '', type: 'damaged', from: '', to: '' });
    expect(damaged.map((row) => row.movement.reference).sort()).toEqual(['ADJ-0004', 'ADJ-0005']);
    const recent = filterMovements(data.movements, data.products, data.batches, { search: '', type: 'all', from: '2026-11-01', to: '' });
    expect(recent.every((row) => new Date(row.movement.at) >= new Date(2026, 10, 1))).toBe(true);
    expect(filterMovements(data.movements, data.products, data.batches, { search: 'pcm-24c15', type: 'all', from: '', to: '' }).length).toBeGreaterThan(0);
  });

  it('continues GRN and ADJ numbering', () => {
    expect(nextReference('GRN', data.receipts.map((receipt) => receipt.reference))).toBe(`GRN-${String(data.receipts.length + 1).padStart(4, '0')}`);
    expect(nextReference('ADJ', data.movements.map((movement) => movement.reference))).toBe('ADJ-0007');
  });
});

describe('reference order', () => {
  it('numbers seeded adjustments in the order they happened', () => {
    const adjustments = data.movements.filter((movement) => movement.reference.startsWith('ADJ-')).sort((left, right) => left.at.localeCompare(right.at));
    expect(adjustments.map((movement) => movement.reference)).toEqual([...adjustments.map((movement) => movement.reference)].sort());
  });
});
