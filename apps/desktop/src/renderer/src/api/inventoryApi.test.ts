import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { MovementDto } from '@pos/shared-types';
import { batchFromDto, describeFailure, movementFromDto, receiptsFromMovements } from './inventoryApi.js';

const movement = (overrides: Partial<MovementDto> = {}): MovementDto => ({
  id: 'm1', type: 'STOCK_RECEIVED', adjustmentType: null,
  product: { id: 'p1', name: 'Weedkill 480 SL', sku: 'WKL-1', unit: 'Bottle' },
  batch: { id: 'b1', batchNumber: 'W-1', expiryDate: '2028-01-31' },
  quantityIn: 12, quantityOut: 0, previousStock: 0, newStock: 12, reference: 'GRN-0001',
  supplierName: 'Agro Hub', invoiceReference: 'INV-9', unitCost: '60.00', reason: 'Two cartons',
  actor: { id: 'u1', displayName: 'Ama' }, occurredAt: '2026-11-18T09:00:00.000Z', recordedAt: '2026-11-18T09:00:01.000Z',
  ...overrides,
});

describe('inventory mapping', () => {
  it('shows receipts with where the stock came from', () => {
    expect(movementFromDto(movement())).toMatchObject({ type: 'received', productId: 'p1', batchId: 'b1', quantityIn: 12, newStock: 12, notes: 'Agro Hub · INV-9 · Two cartons', actor: 'Ama' });
  });

  it('shows adjustments by category, with their reason', () => {
    expect(movementFromDto(movement({ type: 'STOCK_ADJUSTMENT_DECREASE', adjustmentType: 'damaged', quantityIn: 0, quantityOut: 2, reason: 'Leaking' }))).toMatchObject({ type: 'damaged', adjustmentType: 'damaged', notes: 'Leaking' });
    expect(movementFromDto(movement({ type: 'STOCK_ADJUSTMENT_INCREASE', adjustmentType: 'correction', reason: 'Recount' })).type).toBe('adjustment');
    expect(movementFromDto(movement({ type: 'SALE', quantityIn: 0, quantityOut: 1 })).type).toBe('sold');
  });

  it('groups received movements into receipts by GRN, with each delivery cost', () => {
    const receipts = receiptsFromMovements([
      movement(),
      movement({ id: 'm2', product: { id: 'p2', name: 'NPK', sku: 'NPK-1', unit: 'Bag' }, batch: { id: 'b2', batchNumber: null, expiryDate: null }, quantityIn: 20, unitCost: '420.00' }),
      movement({ id: 'm3', type: 'STOCK_ADJUSTMENT_DECREASE', adjustmentType: 'lost', reference: 'ADJ-0001', quantityIn: 0, quantityOut: 1 }),
    ]);
    expect(receipts).toHaveLength(1);
    expect(receipts[0]).toMatchObject({ reference: 'GRN-0001', receivedDate: '2026-11-18', supplierName: 'Agro Hub', purchaseReference: 'INV-9' });
    expect(receipts[0]!.lines).toEqual([{ productId: 'p1', batchId: 'b1', quantity: 12, unitCost: 60 }, { productId: 'p2', batchId: 'b2', quantity: 20, unitCost: 420 }]);
  });

  it('uses the remaining quantity of a stock record as its stock', () => {
    expect(batchFromDto({ id: 'b1', productId: 'p1', batchNumber: null, quantityReceived: 10, quantityRemaining: 7, manufactureDate: null, expiryDate: null, unitCost: '2.50', receivedAt: '2026-11-18T09:00:00.000Z', receiptReference: 'GRN-0001', initialQuantity: 10, sellingPrice: '3.10', supplierName: 'Kama', status: 'quarantined', version: 2 }))
      .toMatchObject({ quantity: 7, unitCost: 2.5, receiptId: 'GRN-0001', status: 'quarantined', sellingPrice: 3.1, supplierName: 'Kama', initialQuantity: 10, version: 2 });
  });

  it('turns field errors into one readable message', () => {
    expect(describeFailure({ success: false, code: 'INSUFFICIENT_STOCK', message: 'Not enough stock.', errors: [{ path: 'body.quantity', message: 'Only 3 available to remove.' }] }))
      .toBe('Not enough stock. Only 3 available to remove.');
  });
});

describe('live stock source', () => {
  it('loads stock from the API and changes it only through receive and adjust calls', () => {
    const store = readFileSync(join(__dirname, '../inventory/InventoryStore.tsx'), 'utf8');
    expect(store).toMatch(/loadStock\(\)/);
    expect(store).toMatch(/inventoryApi\.receive\(/);
    expect(store).toMatch(/inventoryApi\.adjust\(/);
    // The session-only stock helpers are no longer used to change stock.
    expect(store).not.toMatch(/applyReceipt|applyAdjustment/);
  });
});
