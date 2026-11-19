import { describe, expect, it } from 'vitest';
import { createProductMockData } from '../../../inventory/mockData.js';
import { applyAdjustment, applyReceipt, onHandFor, summarizeStock, type LedgerMeta } from '../../../inventory/stock.js';
import {
  alertBand,
  batchHistory,
  buildBatchRows,
  canDeleteBatch,
  expiryAlerts,
  expiryStatus,
  fefoOrder,
  filterBatches,
  isAvailableForSale,
  planFefoDeduction,
  sortBatches,
  summarizeBatches,
  unavailableReason,
  type BatchFilter,
} from '../../../inventory/batches.js';
import type { ProductBatch } from '../../../inventory/types.js';
import { getExpiryRunway } from '../../Dashboard/utils/dashboardMetrics.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const data = createProductMockData(now);
const rows = buildBatchRows(data.batches, data.products, now);
let counter = 0;
const meta: LedgerMeta = { at: now.toISOString(), actor: 'Tester', newId: (prefix) => `${prefix}-b${(counter += 1)}` };
const NO_FILTER: BatchFilter = { search: '', status: 'all', productId: '', dateField: 'expiry', from: '', to: '', includeEmpty: false };
const byNumber = (batchNumber: string) => data.batches.find((batch) => batch.batchNumber === batchNumber)!;
const expiring = (expiryDate: string | null, quantity = 5): ProductBatch => ({
  id: `x-${expiryDate}`, productId: 'prd-x', batchNumber: 'X', quantity, manufactureDate: null, expiryDate, unitCost: 1, receivedAt: now.toISOString(), receiptId: 'r',
});

describe('expiry status', () => {
  it('follows the 90-day rule and the current date', () => {
    expect(expiryStatus(expiring('2026-11-14'), now)).toBe('expired');
    expect(expiryStatus(expiring('2026-11-15'), now)).toBe('expiring-soon'); // expires today: not yet before today
    expect(expiryStatus(expiring('2027-02-13'), now)).toBe('expiring-soon'); // exactly 90 days
    expect(expiryStatus(expiring('2027-02-14'), now)).toBe('active'); // 91 days
    expect(expiryStatus(expiring(null), now)).toBe('no-expiry');
  });

  it('is computed from the date passed in, not stored', () => {
    const batch = expiring('2027-01-01');
    expect(expiryStatus(batch, now)).toBe('expiring-soon');
    expect(expiryStatus(batch, new Date(2026, 5, 1))).toBe('active');
    expect(expiryStatus(batch, new Date(2027, 0, 2))).toBe('expired');
  });

  it('classifies the demonstration batches with every status', () => {
    expect(expiryStatus(byNumber('PCM-24A08'), now)).toBe('expiring-soon');
    expect(expiryStatus(byNumber('PCM-24C15'), now)).toBe('active');
    expect(expiryStatus(byNumber('MVT-24E02'), now)).toBe('expired');
    expect(expiryStatus(byNumber('CTZ-23K14'), now)).toBe('expired');
    expect(rows.some((row) => row.status === 'no-expiry')).toBe(true);
  });
});

describe('availability for sale', () => {
  it('excludes expired batches', () => {
    const batch = byNumber('MVT-24E02');
    expect(batch.quantity).toBeGreaterThan(0);
    expect(isAvailableForSale(batch, now)).toBe(false);
    expect(unavailableReason(batch, now)).toBe('expired');
  });

  it('excludes zero-quantity batches, even when in date', () => {
    const empty = byNumber('CIP-24D19');
    expect(empty.quantity).toBe(0);
    expect(expiryStatus(empty, now)).toBe('active');
    expect(isAvailableForSale(empty, now)).toBe(false);
    expect(unavailableReason(empty, now)).toBe('empty');
  });

  it('includes in-date batches with stock and stock without an expiry date', () => {
    expect(isAvailableForSale(byNumber('PCM-24C15'), now)).toBe(true);
    expect(isAvailableForSale(data.batches.find((batch) => batch.productId === 'prd-022')!, now)).toBe(true);
  });
});

describe('batch quantities', () => {
  it('keeps batches of one product separate', () => {
    const paracetamol = data.batches.filter((batch) => batch.productId === 'prd-001');
    expect(paracetamol.map((batch) => batch.batchNumber)).toEqual(['PCM-24A08', 'PCM-24C15']);
  });

  it('never holds a negative quantity', () => {
    expect(data.batches.every((batch) => batch.quantity >= 0)).toBe(true);
  });

  it('adds up to the product total that Products and Stock management show', () => {
    for (const product of data.products) {
      const own = rows.filter((row) => row.batch.productId === product.id);
      const stock = summarizeStock(product, data.batches, now);
      expect(own.reduce((total, row) => total + row.batch.quantity, 0)).toBe(stock.onHand);
      expect(own.filter((row) => row.available).reduce((total, row) => total + row.batch.quantity, 0)).toBe(stock.available);
    }
  });

  it('summarises batches with stock by status', () => {
    const overview = summarizeBatches(rows);
    const withStock = data.batches.filter((batch) => batch.quantity > 0);
    expect(overview.active + overview.expiringSoon + overview.expired + overview.noExpiry).toBe(withStock.length);
    expect(overview).toMatchObject({ expired: 2, expiringSoon: 7, noExpiry: 2, active: withStock.length - 11 });
    expect(overview.totalUnits).toBe(withStock.reduce((total, batch) => total + batch.quantity, 0));
    expect(overview.expiredUnits).toBe(byNumber('MVT-24E02').quantity + byNumber('CTZ-23K14').quantity);
  });
});

describe('expiry alerts', () => {
  it('bands days without overlap', () => {
    expect([-1, 0, 30, 31, 60, 61, 90, 91].map(alertBand)).toEqual(['expired', 'within-30', 'within-30', 'within-60', 'within-60', 'within-90', 'within-90', null]);
  });

  it('groups the demonstration batches, soonest first', () => {
    const groups = expiryAlerts(rows);
    const numbers = (band: keyof typeof groups) => groups[band].map((row) => row.batch.batchNumber);
    expect(numbers('expired')).toEqual(['CTZ-23K14', 'MVT-24E02']);
    expect(numbers('within-30')).toEqual(['CSY-24D07', 'PCM-24A08', 'HPX-24C08']);
    expect(numbers('within-60')).toEqual(['AMX-24B11']);
    expect(numbers('within-90')).toEqual(['AMS-24C05', 'VTC-24C03', 'ORS-24B14']);
  });

  it('raises no alert for a batch that is used up', () => {
    const writtenOff = applyAdjustment(data.batches, { productId: 'prd-009', batchId: byNumber('MVT-24E02').id, type: 'expired', direction: 'decrease', quantity: 7, reason: 'Disposed', date: '2026-11-15' }, 'ADJ-9001', meta);
    const groups = expiryAlerts(buildBatchRows(writtenOff.batches, data.products, now));
    expect(groups.expired.map((row) => row.batch.batchNumber)).toEqual(['CTZ-23K14']);
  });

  it('agrees with the dashboard, which reads the same batches', () => {
    const groups = expiryAlerts(rows);
    const runway = getExpiryRunway(data.products, data.batches, now);
    const alerted = [...groups.expired, ...groups['within-30'], ...groups['within-60'], ...groups['within-90']].map((row) => row.batch.id).sort();
    expect(runway.map((item) => item.id).sort()).toEqual(alerted);
    expect(runway.filter((item) => item.state === 'expired').length).toBe(groups.expired.length);
  });
});

describe('FEFO', () => {
  it('orders sellable batches by earliest expiry and skips expired and empty ones', () => {
    expect(fefoOrder('prd-001', data.batches, now).map((batch) => batch.batchNumber)).toEqual(['PCM-24A08', 'PCM-24C15']);
    expect(fefoOrder('prd-009', data.batches, now).map((batch) => batch.batchNumber)).toEqual(['MVT-25A01']);
    expect(fefoOrder('prd-006', data.batches, now)).toEqual([]);
  });

  it('plans a deduction from the earliest-expiring batch first, spilling into the next', () => {
    const plan = planFefoDeduction('prd-001', 12, data.batches, now);
    expect(plan.allocations.map(({ batchNumber, quantity }) => [batchNumber, quantity])).toEqual([['PCM-24A08', 8], ['PCM-24C15', 4]]);
    expect(plan.shortfall).toBe(0);
  });

  it('reports a shortfall instead of selling expired stock or going negative', () => {
    const plan = planFefoDeduction('prd-009', 100, data.batches, now);
    expect(plan.allocations.map((allocation) => allocation.batchNumber)).toEqual(['MVT-25A01']);
    expect(plan.shortfall).toBe(100 - byNumber('MVT-25A01').quantity);
    expect(() => planFefoDeduction('prd-001', 0, data.batches, now)).toThrow();
  });
});

describe('batch history', () => {
  it('shows how the received quantity became the remaining quantity', () => {
    const batch = byNumber('PCM-24C15'); // two damaged packs written off
    const history = batchHistory(batch, data.movements);
    expect(history.initialQuantity).toBe(12);
    expect(history.totalRemoved).toBe(2);
    expect(history.entries.map((entry) => entry.balance)).toEqual([12, 10]);
    expect(history.reconciles).toBe(true);
  });

  it('reconciles for every demonstration batch', () => {
    for (const batch of data.batches) expect(batchHistory(batch, data.movements).ledgerBalance).toBe(batch.quantity);
  });

  it('forbids deleting any batch with movement history', () => {
    expect(data.batches.every((batch) => !canDeleteBatch(batch, data.movements))).toBe(true);
    expect(canDeleteBatch(expiring('2027-01-01'), data.movements)).toBe(true);
  });
});

describe('Stock management integration', () => {
  it('a receipt creates a new batch that appears in the list with its own history', () => {
    const result = applyReceipt(data.batches, {
      receivedDate: '2026-11-15', supplierName: null, purchaseReference: null, notes: null,
      lines: [{ productId: 'prd-001', quantity: 30, unitCost: 11.25, batchNumber: 'PCM-26Z09', manufactureDate: '2026-10-01', expiryDate: '2026-12-20' }],
    }, 'GRN-9001', meta);
    const created = result.batches.find((batch) => batch.batchNumber === 'PCM-26Z09')!;
    const newRows = buildBatchRows(result.batches, data.products, now);
    expect(newRows).toHaveLength(data.batches.length + 1);
    expect(expiryAlerts(newRows)['within-60'].map((row) => row.batch.id)).toContain(created.id);
    expect(batchHistory(created, [...data.movements, ...result.movements])).toMatchObject({ initialQuantity: 30, ledgerBalance: 30 });
    // Kept apart from the product's other batches, and FEFO moves it ahead of the later one.
    expect(fefoOrder('prd-001', result.batches, now).map((batch) => batch.batchNumber)).toEqual(['PCM-24A08', 'PCM-26Z09', 'PCM-24C15']);
    expect(onHandFor('prd-001', result.batches)).toBe(onHandFor('prd-001', data.batches) + 30);
  });

  it('an adjustment changes only the chosen batch and shows in its history', () => {
    const target = byNumber('AMX-24B11');
    const other = byNumber('AMX-24D02');
    const result = applyAdjustment(data.batches, { productId: 'prd-004', batchId: target.id, type: 'damaged', direction: 'decrease', quantity: 2, reason: 'Crushed', date: '2026-11-15' }, 'ADJ-9002', meta);
    expect(result.batches.find((batch) => batch.id === target.id)!.quantity).toBe(target.quantity - 2);
    expect(result.batches.find((batch) => batch.id === other.id)!.quantity).toBe(other.quantity);
    const history = batchHistory(result.batches.find((batch) => batch.id === target.id)!, [...data.movements, result.movement]);
    expect(history.entries.at(-1)).toMatchObject({ change: -2, balance: target.quantity - 2 });
    expect(history.reconciles).toBe(true);
  });
});

describe('search, filter and sort', () => {
  it('searches product name, SKU and batch number', () => {
    expect(filterBatches(rows, { ...NO_FILTER, search: 'amoxicillin 500' }).map((row) => row.batch.batchNumber)).toEqual(['AMX-24B11', 'AMX-24D02']);
    expect(filterBatches(rows, { ...NO_FILTER, search: 'ors-scH' })).toHaveLength(2);
    expect(filterBatches(rows, { ...NO_FILTER, search: 'pcm-24a08' })).toHaveLength(1);
  });

  it('filters by status and product, and hides used-up batches unless asked', () => {
    expect(filterBatches(rows, { ...NO_FILTER, status: 'expired' }).every((row) => row.status === 'expired')).toBe(true);
    expect(filterBatches(rows, { ...NO_FILTER, productId: 'prd-019' })).toHaveLength(2);
    expect(filterBatches(rows, NO_FILTER).some((row) => row.batch.quantity === 0)).toBe(false);
    expect(filterBatches(rows, { ...NO_FILTER, includeEmpty: true })).toHaveLength(rows.length);
  });

  it('filters by expiry or received date range, inclusive', () => {
    const inRange = filterBatches(rows, { ...NO_FILTER, from: '2026-11-15', to: '2026-12-15' });
    expect(inRange.map((row) => row.batch.batchNumber).sort()).toEqual(['CSY-24D07', 'HPX-24C08', 'PCM-24A08']);
    const received = filterBatches(rows, { ...NO_FILTER, dateField: 'received', from: '2026-11-01', to: '2026-11-15' });
    expect(received.every((row) => new Date(row.batch.receivedAt) >= new Date(2026, 10, 1))).toBe(true);
    expect(received.length).toBeGreaterThan(0);
  });

  it('sorts by expiry with missing dates last in either direction', () => {
    const ascending = sortBatches(rows, 'expiryDate', 'asc');
    expect(ascending[0]!.batch.batchNumber).toBe('CTZ-23K14');
    expect(ascending.at(-1)!.batch.expiryDate).toBeNull();
    expect(sortBatches(rows, 'expiryDate', 'desc').at(-1)!.batch.expiryDate).toBeNull();
    const byQuantity = sortBatches(rows, 'quantity', 'desc').map((row) => row.batch.quantity);
    expect(byQuantity).toEqual([...byQuantity].sort((left, right) => right - left));
  });
});

describe('held batches (Task 17)', () => {
  it('quarantined and recalled batches are on hand but never sellable or in the FEFO order', async () => {
    const { fefoOrder, isAvailableForSale, unavailableReason } = await import('../../../inventory/batches.js');
    const { summarizeStock } = await import('../../../inventory/stock.js');
    const now = new Date('2026-11-18T12:00:00');
    const base = { productId: 'p1', manufactureDate: null, unitCost: 2, receivedAt: '2026-11-01T09:00:00.000Z', receiptId: 'GRN-0001' };
    const batches = [
      { ...base, id: 'a', batchNumber: 'A', quantity: 5, expiryDate: '2026-12-01', status: 'quarantined' as const },
      { ...base, id: 'b', batchNumber: 'B', quantity: 4, expiryDate: '2027-01-01', status: 'recalled' as const },
      { ...base, id: 'c', batchNumber: 'C', quantity: 3, expiryDate: '2027-02-01', status: 'active' as const },
    ];
    expect(unavailableReason(batches[0]!, now)).toBe('quarantined');
    expect(isAvailableForSale(batches[1]!, now)).toBe(false);
    expect(fefoOrder('p1', batches, now).map((batch) => batch.id)).toEqual(['c']);
    const product = { id: 'p1', reorderLevel: 1 } as Parameters<typeof summarizeStock>[0];
    expect(summarizeStock(product, batches, now)).toMatchObject({ onHand: 12, available: 3, expiredQuantity: 0 });
  });
});
