import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Receipt } from '../../../components/receipt/Receipt.js';
import { DEFAULT_SETTINGS, receiptProfile } from '../../../settings/settings.js';

const businessProfile = receiptProfile(DEFAULT_SETTINGS);
import { createProductMockData } from '../../../inventory/mockData.js';
import { createSampleSales } from '../../../inventory/salesMockData.js';
import { applySale, nextReceiptNumber, type PaymentInput } from '../../../inventory/sales.js';
import { paymentMethodLabel, type SaleRecord } from '../../../inventory/types.js';
import { calculateDashboardKpis, resolveDateRange as dashboardRange } from '../../Dashboard/utils/dashboardMetrics.js';
import {
  filterSales,
  inDateRange,
  itemsLabel,
  resolveDateRange,
  salesForExport,
  salesToCsv,
  sortSales,
  summarizeSales,
  totalQuantity,
  type SalesFilter,
} from './salesQuery.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const data = createProductMockData(now);
const samples = createSampleSales(data.products, now);
const cash = (amountReceived: string): PaymentInput => ({ method: 'Cash', amountReceived, confirmed: false, reference: '' });

// A real POS sale, made the same way the store makes one.
const posSale = applySale(
  { products: data.products, batches: data.batches, sales: samples },
  [{ productId: 'prd-001', quantity: 12 }, { productId: 'prd-012', quantity: 1 }],
  cash('300'),
  { at: now.toISOString(), actor: 'Store owner', newId: (prefix) => `${prefix}-h`, saleId: 'sale-pos-1', receiptNumber: nextReceiptNumber(samples.map((sale) => sale.receiptNumber)) },
  now,
);
const sales = [...samples, posSale.sale];
const ALL: SalesFilter = { search: '', range: { from: '', to: '' }, method: 'all', status: 'all' };
const withStatus = (sale: SaleRecord, status: SaleRecord['status'], id: string): SaleRecord => ({ ...sale, id, receiptNumber: `DS-9${id}`, status });

describe('1. POS sales appear in Sales History', () => {
  it('lists the POS sale alongside the earlier ones, newest first', () => {
    const list = sortSales(filterSales(sales, ALL), 'soldAt', 'desc');
    expect(list).toHaveLength(samples.length + 1);
    expect(list[0]!.receiptNumber).toBe('DS-026028');
    expect(list[0]!.id).toBe('sale-pos-1');
  });
});

describe('2–5. search and filters', () => {
  it('searches by sale reference and by product name or SKU', () => {
    expect(filterSales(sales, { ...ALL, search: 'DS-026028' }).map((sale) => sale.id)).toEqual(['sale-pos-1']);
    expect(filterSales(sales, { ...ALL, search: '026003' })).toHaveLength(1);
    const syrup = filterSales(sales, { ...ALL, search: 'cough syrup' });
    expect(syrup.length).toBeGreaterThan(1);
    expect(syrup.every((sale) => sale.lines.some((line) => line.productName === 'Cough Syrup 100ml'))).toBe(true);
    expect(filterSales(sales, { ...ALL, search: 'csy-100-s' })).toHaveLength(syrup.length);
  });

  it('resolves date presets to inclusive local dates', () => {
    expect(resolveDateRange('today', { from: '', to: '' }, now)).toEqual({ from: '2026-11-15', to: '2026-11-15' });
    expect(resolveDateRange('yesterday', { from: '', to: '' }, now)).toEqual({ from: '2026-11-14', to: '2026-11-14' });
    expect(resolveDateRange('last7', { from: '', to: '' }, now)).toEqual({ from: '2026-11-09', to: '2026-11-15' });
    expect(resolveDateRange('thisMonth', { from: '', to: '' }, now)).toEqual({ from: '2026-11-01', to: '2026-11-15' });
    expect(resolveDateRange('all', { from: '', to: '' }, now)).toEqual({ from: '', to: '' });
    expect(resolveDateRange('custom', { from: '2026-10-01', to: '2026-10-31' }, now)).toEqual({ from: '2026-10-01', to: '2026-10-31' });
  });

  it('filters by date range, inclusive of both ends', () => {
    const today = filterSales(sales, { ...ALL, range: resolveDateRange('today', { from: '', to: '' }, now) });
    expect(today.map((sale) => sale.receiptNumber).sort()).toEqual(['DS-026000', 'DS-026001', 'DS-026028']);
    const week = filterSales(sales, { ...ALL, range: resolveDateRange('last7', { from: '', to: '' }, now) });
    expect(week).toHaveLength(10); // sample sales 0–6 days ago, plus the POS sale
    expect(week.every((sale) => new Date(sale.soldAt) >= new Date(2026, 10, 9))).toBe(true);
    const october = filterSales(sales, { ...ALL, range: { from: '2026-10-01', to: '2026-10-31' } });
    expect(october.every((sale) => new Date(sale.soldAt).getMonth() === 9)).toBe(true);
    expect(october.length).toBeGreaterThan(0);
  });

  it('filters by payment method and status', () => {
    const momo = filterSales(sales, { ...ALL, method: 'Mobile Money' });
    expect(momo.length).toBeGreaterThan(0);
    expect(momo.every((sale) => sale.paymentMethod === 'Mobile Money')).toBe(true);
    const mixed = [...sales, withStatus(samples[0]!, 'Pending', 'p1'), withStatus(samples[1]!, 'Refunded', 'r1')];
    expect(filterSales(mixed, { ...ALL, status: 'Pending' }).map((sale) => sale.id)).toEqual(['p1']);
    expect(filterSales(mixed, { ...ALL, status: 'Completed' })).toHaveLength(sales.length);
  });

  it('sorts by amount and quantity, with ties newest first', () => {
    const byTotal = sortSales(sales, 'total', 'desc').map((sale) => sale.totalAmount);
    expect(byTotal).toEqual([...byTotal].sort((left, right) => right - left));
    const byQty = sortSales(sales, 'quantity', 'asc').map(totalQuantity);
    expect(byQty).toEqual([...byQty].sort((left, right) => left - right));
  });
});

describe('6–7, 14. summary figures', () => {
  it('totals revenue, transactions, average and each payment method for the range', () => {
    const range = resolveDateRange('today', { from: '', to: '' }, now);
    const summary = summarizeSales(sales.filter((sale) => inDateRange(sale, range)));
    const today = sales.filter((sale) => inDateRange(sale, range));
    const revenue = today.reduce((total, sale) => total + sale.totalAmount, 0);
    expect(summary.transactions).toBe(3);
    expect(summary.revenue).toBeCloseTo(revenue, 2);
    expect(summary.average).toBeCloseTo(revenue / 3, 2);
    expect(Object.keys(summary.byMethod)).toEqual(['Cash', 'Mobile Money']);
    expect(summary.byMethod.Cash.count + summary.byMethod['Mobile Money'].count).toBe(3);
    expect(summary.retired).toEqual({ amount: 0, count: 0 });
    expect(summary.byMethod.Cash.amount).toBeCloseTo(today.filter((sale) => sale.paymentMethod === 'Cash').reduce((total, sale) => total + sale.totalAmount, 0), 2);
  });

  it('gives an average of zero, not an error, when there are no sales', () => {
    expect(summarizeSales([])).toMatchObject({ revenue: 0, transactions: 0, average: 0 });
  });

  it('never counts pending, cancelled or refunded sales', () => {
    const extra = [withStatus(samples[0]!, 'Pending', 'p1'), withStatus(samples[1]!, 'Cancelled', 'c1'), withStatus(samples[2]!, 'Refunded', 'r1')];
    expect(summarizeSales([...sales, ...extra])).toEqual(summarizeSales(sales));
    // The dashboard applies the same rule to the same records.
    const month = dashboardRange('thisMonth', new Date(now.getTime() + 60_000));
    expect(calculateDashboardKpis([...sales, ...extra], month).transactions).toBe(calculateDashboardKpis(sales, month).transactions);
  });
});

describe('8–11. sale details and historical receipts', () => {
  const sale = posSale.sale;

  it('keeps the items, prices, payment and change exactly as recorded', () => {
    expect(sale.lines.map((line) => [line.productName, line.sku, line.quantity, line.unitPrice, line.lineTotal])).toEqual([
      ['Paracetamol 500mg Tablets', 'PCM-500-T', 12, 18.5, 222],
      ['Cough Syrup 100ml', 'CSY-100-S', 1, 32, 32],
    ]);
    expect(sale).toMatchObject({ subtotal: 254, discount: 0, totalAmount: 254, paymentMethod: 'Cash', amountReceived: 300, changeGiven: 46, status: 'Completed' });
    expect(itemsLabel(sale)).toBe('Paracetamol 500mg Tablets + 1 more');
  });

  it('is unaffected by later price changes and stock movements', () => {
    const repriced = data.products.map((product) => (product.id === 'prd-001' ? { ...product, sellingPrice: 25, name: 'Renamed product' } : product));
    expect(repriced[0]!.sellingPrice).toBe(25);
    // The record carries its own prices and names; nothing in Sales History looks them up again.
    expect(sale.lines[0]!.unitPrice).toBe(18.5);
    expect(sale.lines[0]!.productName).toBe('Paracetamol 500mg Tablets');
  });

  it('preserves the batch allocation, including expiry dates at the time of sale', () => {
    const expiry = (batchNumber: string) => data.batches.find((item) => item.batchNumber === batchNumber)!.expiryDate;
    expect(sale.lines[0]!.allocations.map((item) => [item.batchNumber, item.quantity, item.expiryDate])).toEqual([
      ['PCM-24A08', 8, expiry('PCM-24A08')],
      ['PCM-24C15', 4, expiry('PCM-24C15')],
    ]);
    // Later stock changes do not touch the record: the batch is empty now, the allocation still says 8.
    expect(posSale.batches.find((item) => item.batchNumber === 'PCM-24A08')!.quantity).toBe(0);
    expect(sale.lines[1]!.allocations.map((item) => [item.batchNumber, item.quantity])).toEqual([['CSY-24D07', 1]]);
  });

  it('renders the receipt from the recorded sale, not the current catalogue', () => {
    const html = renderToStaticMarkup(createElement(Receipt, { sale, profile: businessProfile, paper: '80mm' }));
    for (const text of ['DS-026028', 'Paracetamol 500mg Tablets', '12 × 18.50', '222.00', 'Cough Syrup 100ml', '254.00', 'Cash', '300.00', '46.00', businessProfile.name]) {
      expect(html).toContain(text);
    }
    expect(html).not.toContain('25.00');
  });

  it('renders an identical receipt every time, so reprinting reproduces the original', () => {
    const first = renderToStaticMarkup(createElement(Receipt, { sale, profile: businessProfile, paper: '58mm' }));
    const second = renderToStaticMarkup(createElement(Receipt, { sale, profile: businessProfile, paper: '58mm' }));
    expect(second).toBe(first);
  });
});

describe('13. CSV export', () => {
  it('exports exactly the filtered rows, in table order, with the agreed columns', () => {
    const filter: SalesFilter = { ...ALL, method: 'Cash', range: resolveDateRange('last30', { from: '', to: '' }, now) };
    const shown = sortSales(filterSales(sales, filter), 'total', 'desc');
    const csv = salesToCsv(salesForExport('filtered', sales, filter.range, shown));
    const rows = csv.split('\r\n');
    expect(rows[0]).toBe('Sale reference,Date,Time,Items sold,Quantity,Subtotal (GHS),Discount (GHS),Total (GHS),Payment method,Amount received (GHS),Change (GHS),Status');
    expect(rows).toHaveLength(shown.length + 1);
    expect(rows.slice(1).map((row) => row.split(',')[0])).toEqual(shown.map((sale) => sale.receiptNumber));
    expect(rows.slice(1).every((row) => row.includes(',Cash,'))).toBe(true);
  });

  it('writes the POS sale with its recorded figures', () => {
    const row = salesToCsv([posSale.sale]).split('\r\n')[1]!;
    expect(row).toBe('DS-026028,2026-11-15,14:00,Paracetamol 500mg Tablets × 12; Cough Syrup 100ml × 1,13,254.00,0.00,254.00,Cash,300.00,46.00,Completed');
  });

  it('exports a date range regardless of other filters, or every record', () => {
    const range = resolveDateRange('last7', { from: '', to: '' }, now);
    expect(salesForExport('range', sales, range, [])).toHaveLength(10);
    expect(salesForExport('all', sales, range, [])).toHaveLength(sales.length);
  });

  it('quotes product names with commas and neutralises formulas', () => {
    const tricky = { ...posSale.sale, lines: [{ ...posSale.sale.lines[0]!, productName: 'Bandages, assorted' }], paymentMethod: 'Other' as const, paymentNote: '=HYPERLINK("x")' };
    const row = salesToCsv([tricky]).split('\r\n')[1]!;
    expect(row).toContain('"Bandages, assorted × 12"');
    expect(row).toContain('Other: =HYPERLINK');
    expect(salesToCsv([{ ...tricky, paymentMethod: 'Cash', receiptNumber: '=1+1' }]).split('\r\n')[1]!.startsWith("'=1+1")).toBe(true);
  });
});

describe('15. records are permanent', () => {
  it('adds new sales without removing or altering earlier ones', () => {
    const next = applySale(
      { products: data.products, batches: posSale.batches, sales },
      [{ productId: 'prd-019', quantity: 1 }],
      cash('10'),
      { at: now.toISOString(), actor: 'Store owner', newId: (prefix) => `${prefix}-h2`, saleId: 'sale-pos-2', receiptNumber: nextReceiptNumber(sales.map((sale) => sale.receiptNumber)) },
      now,
    );
    expect(next.sale.receiptNumber).toBe('DS-026029');
    // applySale only returns the new record; the store appends it. Earlier records are untouched objects.
    expect(sales.find((sale) => sale.id === 'sale-pos-1')).toBe(posSale.sale);
    expect(posSale.sale.totalAmount).toBe(254);
  });
});

describe('payment scope: Cash and Mobile Money only', () => {
  it('labels and filters by the two accepted methods', () => {
    expect(new Set(sales.map((sale) => sale.paymentMethod))).toEqual(new Set(['Cash', 'Mobile Money']));
    const cash = filterSales(sales, { ...ALL, method: 'Cash' });
    const momo = filterSales(sales, { ...ALL, method: 'Mobile Money' });
    expect(cash.length + momo.length).toBe(sales.length);
    expect(paymentMethodLabel('Mobile Money')).toBe('Mobile Money');
  });

  it('exports only Cash and Mobile Money in the payment column', () => {
    const methods = salesToCsv(sales).split('\r\n').slice(1).map((row) => row.split(',').at(-4));
    expect(new Set(methods)).toEqual(new Set(['Cash', 'Mobile Money']));
  });

  // A record that already carries a retired method (none exist in current data) is kept, labelled and counted apart.
  const legacyCard = { ...samples[0]!, id: 'legacy-card', receiptNumber: 'DS-025999', paymentMethod: 'Card' as const };
  const legacyOther = { ...samples[1]!, id: 'legacy-other', receiptNumber: 'DS-025998', paymentMethod: 'Other' as const, paymentNote: 'Bank transfer' };

  it('never converts a retired method: it is shown as recorded and marked no longer accepted', () => {
    expect(paymentMethodLabel(legacyCard.paymentMethod)).toBe('Card (no longer accepted)');
    expect(paymentMethodLabel(legacyOther.paymentMethod, legacyOther.paymentNote)).toBe('Other: Bank transfer (no longer accepted)');
    const row = salesToCsv([legacyCard]).split('\r\n')[1]!;
    expect(row).toContain(',Card (no longer accepted),');
    const html = renderToStaticMarkup(createElement(Receipt, { sale: legacyCard, profile: businessProfile, paper: '80mm' }));
    expect(html).toContain('Card (no longer accepted)');
  });

  it('keeps retired-method takings in revenue but out of the Cash and Mobile Money totals', () => {
    const base = summarizeSales(sales);
    const withLegacy = summarizeSales([...sales, legacyCard, legacyOther]);
    expect(withLegacy.byMethod).toEqual(base.byMethod);
    expect(withLegacy.retired).toEqual({ amount: legacyCard.totalAmount + legacyOther.totalAmount, count: 2 });
    expect(withLegacy.revenue).toBeCloseTo(base.revenue + legacyCard.totalAmount + legacyOther.totalAmount, 2);
    expect(filterSales([...sales, legacyCard], { ...ALL, method: 'Card' }).map((sale) => sale.id)).toEqual(['legacy-card']);
  });
});
