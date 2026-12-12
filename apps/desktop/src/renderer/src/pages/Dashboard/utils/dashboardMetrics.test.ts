import { describe, expect, it } from 'vitest';
import { createProductMockData } from '../../../inventory/mockData.js';
import { applyAdjustment, applyReceipt, summarizeStock } from '../../../inventory/stock.js';
import { formatGhc } from '../../../lib/format.js';
import { createSampleSales } from '../../../inventory/salesMockData.js';
import {
  backupAttention,
  calculateDashboardKpis,
  getAttentionItems,
  getBestSellingProducts,
  getExpiryRunway,
  getLowStock,
  inventoryValue,
  resolveDateRange,
} from './dashboardMetrics.js';

const now = new Date(2026, 10, 15, 17, 0, 0);
const sales = createSampleSales(createProductMockData(now).products, now);
const inventory = createProductMockData(now);
const meta = { at: now.toISOString(), actor: 'Tester', newId: (prefix: string) => `${prefix}-test` };

describe('dashboard sales figures', () => {
  it('derives gross profit and margin from revenue and cost of goods sold, with no expenses', () => {
    const kpis = calculateDashboardKpis(sales, resolveDateRange('thisMonth', now));
    expect(kpis.revenue).toBeGreaterThan(0);
    expect(kpis.costOfGoodsSold).toBeGreaterThan(0);
    expect(kpis.grossProfit).toBeCloseTo(kpis.revenue - kpis.costOfGoodsSold, 2);
    expect(kpis.grossMargin).toBeCloseTo((kpis.grossProfit / kpis.revenue) * 100, 2);
    expect(Object.keys(kpis)).not.toContain('expenses');
    expect(Object.keys(kpis)).not.toContain('netOperatingProfit');
  });

  it('counts only sales inside the period and reconciles revenue with the sale records', () => {
    const range = resolveDateRange('today', now);
    const kpis = calculateDashboardKpis(sales, range);
    const todays = sales.filter((sale) => new Date(sale.soldAt) >= range.start && new Date(sale.soldAt) <= now);
    expect(kpis.transactions).toBe(todays.length);
    expect(kpis.revenue).toBeCloseTo(todays.reduce((total, sale) => total + sale.totalAmount, 0), 2);
  });

  it('reports a zero margin, not a division error, when nothing has sold', () => {
    expect(calculateDashboardKpis([], resolveDateRange('today', now))).toMatchObject({ revenue: 0, transactions: 0, grossProfit: 0, grossMargin: 0 });
  });

  it('uses the shared catalogue: every sale line is a real product at its current price and cost', () => {
    const products = new Map(inventory.products.map((product) => [product.id, product]));
    for (const line of sales.flatMap((sale) => sale.lines)) {
      const product = products.get(line.productId);
      expect(product).toBeDefined();
      expect(line.unitPrice).toBe(product!.sellingPrice);
      expect(line.unitCost).toBe(product!.purchaseCost);
    }
  });

  it('ranks best sellers by units sold', () => {
    const best = getBestSellingProducts(sales, inventory.products, resolveDateRange('thisMonth', now));
    expect(best.length).toBeGreaterThan(0);
    expect(best[0]!.quantitySold).toBeGreaterThanOrEqual(best.at(-1)!.quantitySold);
    expect(best.every((item) => item.name !== 'Unknown product')).toBe(true);
  });

  it('starts today at midnight and the month on the 1st', () => {
    expect(resolveDateRange('today', now).start).toEqual(new Date(2026, 10, 15));
    expect(resolveDateRange('thisMonth', now).start).toEqual(new Date(2026, 10, 1));
  });
});

describe('dashboard inventory figures come from the shared inventory', () => {
  it('values sellable stock at batch cost', () => {
    const expected = inventory.products.reduce((total, product) => total + summarizeStock(product, inventory.batches, now).value, 0);
    expect(inventoryValue(inventory.products, inventory.batches, now)).toBeCloseTo(expected, 2);
  });

  it('lists active products at or below their reorder level, out-of-stock included', () => {
    const low = getLowStock(inventory.products, inventory.batches, now);
    expect(low.length).toBeGreaterThan(0);
    for (const item of low) expect(item.available).toBeLessThanOrEqual(item.reorderLevel);
    expect(low.some((item) => item.available === 0)).toBe(true);
    expect(low.find((item) => item.id === 'prd-011')).toBeUndefined(); // inactive
  });

  it('lists expiry batches in FEFO order and flags expired stock', () => {
    const runway = getExpiryRunway(inventory.products, inventory.batches, now);
    const days = runway.map((item) => item.daysRemaining);
    expect(days).toEqual([...days].sort((left, right) => left - right));
    expect(runway[0]!.state).toBe('expired');
    expect(runway.every((item) => item.daysRemaining <= 90)).toBe(true);
  });

  it('reflects stock received and adjusted in Stock management', () => {
    const before = getLowStock(inventory.products, inventory.batches, now).find((item) => item.id === 'prd-001');
    expect(before).toBeDefined();
    const received = applyReceipt(inventory.batches, {
      receivedDate: '2026-11-15', supplierName: null, purchaseReference: null, notes: null,
      lines: [{ productId: 'prd-001', quantity: 30, unitCost: 11.25, batchNumber: 'PCM-26Z09', manufactureDate: null, expiryDate: '2028-11-01' }],
    }, 'GRN-9999', meta);
    expect(getLowStock(inventory.products, received.batches, now).find((item) => item.id === 'prd-001')).toBeUndefined();
    expect(inventoryValue(inventory.products, received.batches, now)).toBeCloseTo(inventoryValue(inventory.products, inventory.batches, now) + 30 * 11.25, 2);

    const writtenOff = applyAdjustment(inventory.batches, { productId: 'prd-009', batchId: 'bat-012', type: 'expired', direction: 'decrease', quantity: 7, reason: 'Disposed', date: '2026-11-15' }, 'ADJ-9999', meta);
    expect(getExpiryRunway(inventory.products, writtenOff.batches, now).find((item) => item.id === 'bat-012')).toBeUndefined();
  });

  it('puts expired stock first in the attention list and keeps every alert', () => {
    const expiry = getExpiryRunway(inventory.products, inventory.batches, now);
    const lowStock = getLowStock(inventory.products, inventory.batches, now);
    const items = getAttentionItems(expiry, lowStock);
    expect(items).toHaveLength(expiry.length + lowStock.length);
    expect(items[0]!.kind).toBe('expired');
  });

  it('formats negative amounts with the sign before the currency symbol', () => {
    expect(formatGhc(-131.2)).toBe('−GH₵131.20');
  });
});

describe('backup reminder under Needs attention', () => {
  const now = new Date('2026-12-12T10:00:00');
  const ok = { keyReady: true, lastSuccess: { createdAt: '2026-12-11T22:00:00' }, lastFailure: null };

  it('says nothing while the backup status is unknown or backups are recent', () => {
    expect(backupAttention(null, now)).toBeNull();
    expect(backupAttention(ok, now)).toBeNull();
  });

  it('warns loudest when backups were never switched on', () => {
    expect(backupAttention({ ...ok, keyReady: false }, now)).toMatchObject({ kind: 'backup', severity: 'danger', title: 'Backups are off' });
  });

  it('reports a failure newer than the last good backup, but not an older one', () => {
    expect(backupAttention({ ...ok, lastFailure: { at: '2026-12-12T09:00:00' } }, now)).toMatchObject({ severity: 'danger', title: 'The last backup failed' });
    expect(backupAttention({ ...ok, lastFailure: { at: '2026-12-10T09:00:00' } }, now)).toBeNull();
  });

  it('asks for a first backup, and for a fresh one after three days', () => {
    expect(backupAttention({ ...ok, lastSuccess: null }, now)).toMatchObject({ severity: 'warning', title: 'No backup yet' });
    expect(backupAttention({ ...ok, lastSuccess: { createdAt: '2026-12-09T09:00:00' } }, now)).toMatchObject({ title: 'No backup for 3 days' });
    expect(backupAttention({ ...ok, lastSuccess: { createdAt: '2026-12-10T09:00:00' } }, now)).toBeNull();
  });
});
