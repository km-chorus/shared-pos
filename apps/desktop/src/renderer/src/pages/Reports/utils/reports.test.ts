import { describe, expect, it } from 'vitest';
import { createProductMockData } from '../../../inventory/mockData.js';
import { applySale, nextReceiptNumber, type PaymentInput, type SaleMeta } from '../../../inventory/sales.js';
import { createSampleSales } from '../../../inventory/salesMockData.js';
import { summarizeStock } from '../../../inventory/stock.js';
import type { SaleRecord } from '../../../inventory/types.js';
import { resolveDateRange } from '../../../lib/dateRange.js';
import { summarizeSales } from '../../Sales/utils/salesQuery.js';
import {
  dailyPayments,
  dailySales,
  expiryBandCounts,
  expiryReport,
  filterInventoryRows,
  inventoryReport,
  lineCost,
  lowSales,
  movementSummary,
  paymentReport,
  productSales,
  saleFacts,
  summarizeSalesReport,
  topByQuantity,
  type SalesReportFilter,
} from './reports.js';
import { dailySalesColumns, displayValue, expiryColumns, MISSING_COST, tableToCsv, transactionColumns } from './reportTables.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const data = createProductMockData(now);
const demo = createSampleSales(data.products, now);
const ALL_TIME = { from: '', to: '' };
const all: SalesReportFilter = { range: ALL_TIME, method: 'all', productId: 'all' };
const range = (preset: Parameters<typeof resolveDateRange>[0]) => resolveDateRange(preset, ALL_TIME, now);

let counter = 0;
const meta = (receiptNumber: string): SaleMeta => ({ at: now.toISOString(), actor: 'Tester', newId: (prefix) => `${prefix}-r${(counter += 1)}`, saleId: `sale-r${(counter += 1)}`, receiptNumber });
const cash: PaymentInput = { method: 'Cash', amountReceived: '1000', confirmed: false, reference: '' };
const momo: PaymentInput = { method: 'Mobile Money', amountReceived: '', confirmed: true, reference: 'MP1' };

/** A real POS sale: 12 Paracetamol, taken first-expired-first from 8 units at 10.80 and 4 at 11.25. */
const pos = applySale({ products: data.products, batches: data.batches, sales: demo }, [{ productId: 'prd-001', quantity: 12 }], cash, meta(nextReceiptNumber(demo.map((sale) => sale.receiptNumber))), now);
/** A second POS sale with two products, paid by MoMo. */
const pos2 = applySale({ products: data.products, batches: pos.batches, sales: [...demo, pos.sale] }, [{ productId: 'prd-019', quantity: 2 }, { productId: 'prd-008', quantity: 1 }], momo, meta('DS-026029'), now);
const sales: SaleRecord[] = [...demo, pos.sale, pos2.sale];

describe('cost of goods sold', () => {
  it('uses the recorded cost of the batches each line was taken from, not the current product cost', () => {
    const line = pos.sale.lines[0]!;
    expect(line.allocations.map((allocation) => [allocation.quantity, allocation.unitCost])).toEqual([[8, 10.8], [4, 11.25]]);
    expect(lineCost(line)).toBe(131.4);
    expect(line.quantity * 11.25).toBe(135); // what the current product cost would wrongly give
  });

  it('has no cost for lines without batch allocations, or allocations that do not cover every unit', () => {
    const line = demo[0]!.lines[0]!;
    expect(line.allocations).toEqual([]);
    expect(lineCost(line)).toBeNull();
    expect(lineCost({ ...pos.sale.lines[0]!, quantity: 13 })).toBeNull();
  });

  it('works out revenue, COGS, gross profit and margin from costed sales, and keeps uncosted revenue apart', () => {
    const facts = saleFacts([pos.sale], all);
    expect(summarizeSalesReport(facts)).toEqual({
      revenue: 222, transactions: 1, average: 222, units: 12,
      costed: { transactions: 1, revenue: 222, cogs: 131.4, grossProfit: 90.6, margin: 40.8 },
      uncosted: { transactions: 0, revenue: 0 },
    });
    const mixed = summarizeSalesReport(saleFacts(sales, all));
    const demoRevenue = summarizeSales(demo).revenue;
    expect(mixed.uncosted).toEqual({ transactions: demo.length, revenue: demoRevenue });
    expect(mixed.costed.transactions).toBe(2);
    expect(mixed.revenue).toBeCloseTo(demoRevenue + pos.sale.totalAmount + pos2.sale.totalAmount, 2);
    // Profit and margin cover only the two POS sales, never the uncosted demo revenue.
    expect(mixed.costed.revenue).toBeCloseTo(pos.sale.totalAmount + pos2.sale.totalAmount, 2);
  });

  it('shows no gross profit at all when no sale in the period has recorded costs', () => {
    const summary = summarizeSalesReport(saleFacts(demo, all));
    expect(summary.costed).toEqual({ transactions: 0, revenue: 0, cogs: 0, grossProfit: 0, margin: null });
    expect(displayValue(transactionColumns.find((column) => column.key === 'profit')!, saleFacts(demo, all)[0]!)).toBe(MISSING_COST);
  });
});

describe('sales report', () => {
  it('counts completed sales only, each once', () => {
    const pending = { ...pos.sale, id: 'p', status: 'Pending' as const };
    const refunded = { ...pos.sale, id: 'r', status: 'Refunded' as const };
    const facts = saleFacts([...sales, pending, refunded], all);
    expect(facts.length).toBe(sales.length);
    expect(new Set(facts.map((fact) => fact.sale.id)).size).toBe(facts.length);
    // A two-product sale is one transaction.
    expect(summarizeSalesReport(saleFacts([pos2.sale], all)).transactions).toBe(1);
  });

  it('filters by date range, payment method and product', () => {
    const today = saleFacts(sales, { ...all, range: range('today') });
    expect(today.every((fact) => fact.day === '2026-11-15')).toBe(true);
    expect(today.length).toBe(demo.filter((sale) => sale.soldAt.startsWith('2026-11-15') || new Date(sale.soldAt).getDate() === 15 && new Date(sale.soldAt).getMonth() === 10).length + 2);
    const yesterday = saleFacts(sales, { ...all, range: range('yesterday') });
    expect(yesterday.every((fact) => fact.day === '2026-11-14')).toBe(true);
    const week = saleFacts(sales, { ...all, range: range('last7') });
    expect(week.every((fact) => fact.day >= '2026-11-09' && fact.day <= '2026-11-15')).toBe(true);
    expect(saleFacts(sales, { ...all, range: { from: '2026-10-01', to: '2026-10-31' } }).every((fact) => fact.day.startsWith('2026-10'))).toBe(true);

    const momoOnly = saleFacts(sales, { ...all, method: 'Mobile Money' });
    expect(momoOnly.every((fact) => fact.sale.paymentMethod === 'Mobile Money')).toBe(true);

    // One product: only its lines count towards revenue and units.
    const ors = saleFacts([pos2.sale], { ...all, productId: 'prd-019' });
    expect(ors[0]).toMatchObject({ units: 2, revenue: 17 });
    expect(ors[0]!.cogs).toBe(lineCost(pos2.sale.lines.find((line) => line.productId === 'prd-019')!));
  });

  it('builds one row per day of the range, quiet days included, that add up to the summary', () => {
    const facts = saleFacts(sales, { ...all, range: range('last30') });
    const days = dailySales(facts, range('last30'), now);
    expect(days.length).toBe(30);
    expect(days[0]!.day).toBe('2026-10-17');
    expect(days.at(-1)!.day).toBe('2026-11-15');
    const summary = summarizeSalesReport(facts);
    expect(days.reduce((total, day) => total + day.transactions, 0)).toBe(summary.transactions);
    expect(days.reduce((total, day) => total + day.revenue, 0)).toBeCloseTo(summary.revenue, 2);
    // Today mixes demo sales (no cost) with POS sales, so its cost is not shown as a partial figure.
    expect(days.at(-1)!.cogs).toBeNull();
    const quiet = days.find((day) => day.transactions === 0)!;
    expect(displayValue(dailySalesColumns.find((column) => column.key === 'cogs')!, quiet)).toBe('GH₵0.00');
  });
});

describe('product performance', () => {
  const rows = productSales(saleFacts(sales, all));

  it('totals quantity and revenue per product from the lines sold, with shares that add up to 100%', () => {
    const paracetamol = rows.find((row) => row.productId === 'prd-001')!;
    const expectedQuantity = sales.flatMap((sale) => sale.lines).filter((line) => line.productId === 'prd-001').reduce((total, line) => total + line.quantity, 0);
    expect(paracetamol).toMatchObject({ name: 'Paracetamol 500mg Tablets', sku: 'PCM-500-T', quantity: expectedQuantity });
    expect(rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(100, 0);
    expect(rows.reduce((total, row) => total + row.revenue, 0)).toBeCloseTo(summarizeSalesReport(saleFacts(sales, all)).revenue, 2);
  });

  it('ranks best sellers by quantity and by revenue', () => {
    const byQuantity = topByQuantity(rows);
    for (let index = 1; index < byQuantity.length; index += 1) expect(byQuantity[index - 1]!.quantity).toBeGreaterThanOrEqual(byQuantity[index]!.quantity);
    for (let index = 1; index < rows.length; index += 1) expect(rows[index - 1]!.revenue).toBeGreaterThanOrEqual(rows[index]!.revenue);
  });

  it('lists low sellers among active products with sellable stock, including products that did not sell', () => {
    const low = lowSales(rows, data.products, data.batches, now, 50);
    expect(low[0]!.quantity).toBe(0);
    expect(low.some((row) => row.productId === 'prd-011')).toBe(false); // inactive
    expect(low.some((row) => row.productId === 'prd-006')).toBe(false); // nothing sellable on hand
    expect(low.every((row) => row.available > 0)).toBe(true);
  });
});

describe('inventory report', () => {
  const report = inventoryReport(data.products, data.batches, data.movements, now);

  it('values sellable stock at each batch’s own cost, leaving expired and empty batches out', () => {
    const expected = data.batches
      .filter((batch) => batch.quantity > 0 && (!batch.expiryDate || batch.expiryDate >= '2026-11-15'))
      .reduce((total, batch) => total + batch.quantity * batch.unitCost, 0);
    expect(report.summary.totalValue).toBeCloseTo(expected, 2);
    const multivitamin = report.rows.find((row) => row.product.id === 'prd-009')!;
    expect(multivitamin.stock.expiredQuantity).toBe(7);
    expect(multivitamin.stock.available).toBe(27);
    expect(report.summary.totalUnits).toBe(data.products.reduce((total, product) => total + summarizeStock(product, data.batches, now).available, 0));
    expect(report.expiredUnits).toBe(7 + 6);
  });

  it('counts low and out-of-stock products and filters by status and product', () => {
    const out = filterInventoryRows(report.rows, { productId: 'all', stockStatus: 'out-of-stock' });
    expect(out.length).toBe(report.summary.outOfStock);
    expect(out.some((row) => row.product.id === 'prd-006')).toBe(true);
    expect(filterInventoryRows(report.rows, { productId: 'prd-001', stockStatus: 'all' }).map((row) => row.product.id)).toEqual(['prd-001']);
  });

  it('summarises stock movements by type for the period, including sales that deducted stock', () => {
    const movements = [...data.movements, ...pos.movements];
    const summary = movementSummary(movements, ALL_TIME);
    expect(summary.map((row) => row.label)).toEqual(['Stock received', 'Stock adjustment', 'Damaged stock', 'Expired stock', 'Returned stock', 'Other', 'Sale']);
    const byType = Object.fromEntries(summary.map((row) => [row.type, row]));
    expect(byType.sold).toMatchObject({ entries: 2, quantityOut: 12, net: -12 });
    expect(byType.damaged).toMatchObject({ entries: 2, quantityOut: 3 });
    expect(byType.returned).toMatchObject({ entries: 1, quantityIn: 2 });
    const net = summary.reduce((total, row) => total + row.net, 0);
    expect(net).toBe(movements.reduce((total, movement) => total + movement.quantityIn - movement.quantityOut, 0));
    // The period limits what is counted.
    expect(movementSummary(movements, range('last7')).find((row) => row.type === 'received')!.entries).toBe(0);
  });
});

describe('expiry report', () => {
  it('lists batches with stock that have expired or expire within 90 days, in non-overlapping bands', () => {
    const rows = expiryReport(data.products, data.batches, now);
    expect(rows.every((row) => row.quantity > 0 && row.daysToExpiry <= 90)).toBe(true);
    const expired = rows.filter((row) => row.band === 'expired').map((row) => row.batchNumber).sort();
    expect(expired).toEqual(['CTZ-23K14', 'MVT-24E02']);
    expect(rows.find((row) => row.batchNumber === 'PCM-24A08')).toMatchObject({ band: 'within-30', daysToExpiry: 18, status: 'expiring-soon', value: 86.4 });
    expect(rows.find((row) => row.batchNumber === 'AMX-24B11')!.band).toBe('within-60');
    expect(rows.find((row) => row.batchNumber === 'ORS-24B14')!.band).toBe('within-90');
    const counts = expiryBandCounts(rows);
    expect(counts.expired).toMatchObject({ batches: 2, units: 13 });
  });

  it('works statuses out from the date, so they move on by themselves', () => {
    const later = new Date(2026, 11, 10, 9, 0, 0);
    const row = expiryReport(data.products, data.batches, later).find((item) => item.batchNumber === 'PCM-24A08')!;
    expect(row).toMatchObject({ band: 'expired', status: 'expired' });
  });

  it('exports the same values the table shows', () => {
    const rows = expiryReport(data.products, data.batches, now).filter((row) => row.band === 'expired');
    const lines = tableToCsv(expiryColumns, rows).split('\r\n');
    expect(lines[0]).toBe('Product,SKU,Batch number,Remaining quantity,Expiry date,Window,Expiry status,Value at cost (GHS)');
    expect(lines.length).toBe(rows.length + 1);
    const first = rows[0]!;
    expect(lines[1]).toContain(`${first.name},${first.sku},${first.batchNumber},${first.quantity},`);
    expect(lines[1]).toContain(`,${first.expiryDate},`); // the same date the table shows, as YYYY-MM-DD like the other exports
    expect(lines[1]!.endsWith(first.value.toFixed(2))).toBe(true);
  });
});

describe('payment report', () => {
  it('splits sales into Cash and Mobile Money only, with counts and shares that add up', () => {
    const facts = saleFacts(sales, all);
    const report = paymentReport(facts);
    expect(report.rows.map((row) => row.method)).toEqual(['Cash', 'Mobile Money']);
    expect(report.rows.reduce((total, row) => total + row.amount, 0)).toBeCloseTo(report.revenue, 2);
    expect(report.rows.reduce((total, row) => total + row.transactions, 0)).toBe(report.transactions);
    expect(report.rows.reduce((total, row) => total + row.share, 0)).toBeCloseTo(100, 0);
    expect(report.retired.count).toBe(0);
    expect(report.revenue).toBeCloseTo(summarizeSalesReport(facts).revenue, 2);
  });

  it('gives a daily Cash and MoMo breakdown that matches the totals', () => {
    const facts = saleFacts(sales, { ...all, range: range('thisMonth') });
    const days = dailyPayments(facts, range('thisMonth'), now);
    const report = paymentReport(facts);
    expect(days.length).toBe(15);
    expect(days.reduce((total, day) => total + day.cash, 0)).toBeCloseTo(report.rows[0]!.amount, 2);
    expect(days.reduce((total, day) => total + day.momoCount, 0)).toBe(report.rows[1]!.transactions);
  });
});

describe('CSV exports', () => {
  it('write the displayed rows in order, with the missing cost shown the same way', () => {
    const facts = saleFacts(sales, { ...all, range: range('today') });
    const csv = tableToCsv(transactionColumns, facts);
    const lines = csv.split('\r\n');
    expect(lines[0]).toBe('Sale reference,Date and time,Items,Units,Payment,Revenue (GHS),Cost of goods sold (GHS),Gross profit (GHS)');
    expect(lines.slice(1).map((line) => line.split(',')[0])).toEqual(facts.map((fact) => fact.sale.receiptNumber));
    const posLine = lines.find((line) => line.startsWith(pos.sale.receiptNumber))!;
    expect(posLine.endsWith(',222.00,131.40,90.60')).toBe(true);
    expect(lines.filter((line) => line.endsWith(`${MISSING_COST},${MISSING_COST}`)).length).toBe(facts.length - 2);
    expect(csv).not.toMatch(/\bCard\b|\bOther\b/);
  });
});
