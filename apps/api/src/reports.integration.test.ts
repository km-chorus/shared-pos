import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, Prisma } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * Dashboard and reports against real MySQL databases, with sales made through the real checkout on
 * chosen days. Every report total is compared with the underlying rows. Runs when TEST_DATABASE_URL and
 * TEST_AGRO_DATABASE_URL point at migrated throwaway databases whose names contain "test".
 */
const urls = { drug: process.env.TEST_DATABASE_URL?.trim() ?? '', agro: process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '' };
const usable = (url: string) => url.startsWith('mysql://') && /test/i.test(decodeURIComponent(new URL(url).pathname));

// Business date "today": Wednesday 2026-11-18 (Africa/Accra, UTC+0).
const clock = { now: new Date('2026-11-18T12:00:00.000Z') };
const at = (iso: string) => { clock.now = new Date(iso); };

async function harness(url: string, edition: 'drug_store' | 'agro_chemicals') {
  const prisma = createDatabaseClient(url);
  const clear = async () => {
    await prisma.auditLog.deleteMany();
    await prisma.inventoryMovement.deleteMany();
    await prisma.saleItemAllocation.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.saleItem.deleteMany();
    await prisma.sale.deleteMany();
    await prisma.productBatch.deleteMany();
    await prisma.product.deleteMany();
    await prisma.documentCounter.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.businessSettings.deleteMany();
  };
  await clear();
  const config = testConfig({ BUSINESS_EDITION: edition, DATABASE_URL: url });
  const logs = memoryLogger(config);
  const database = createDatabaseGateway(config, logs.logger);
  const app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 }, now: () => clock.now });
  const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'report.owner', displayName: 'Report Owner', password: 'Owner-Pass-2026' });
  const headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
  const get = async (path: string) => {
    const response = await request(app).get(path).set(headers);
    expect(response.status, `${path}: ${JSON.stringify(response.body)}`).toBe(200);
    return response.body.data;
  };
  const product = async (body: Record<string, unknown>) => {
    const response = await request(app).post('/api/v1/products').set(headers).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.data.id as string;
  };
  const sell = async (when: string, lines: Array<{ productId: string; quantity: number }>, payment: Record<string, unknown>, expectedTotal: string) => {
    at(when);
    const response = await request(app).post('/api/v1/sales').set(headers).send({ clientRequestId: randomUUID(), lines, payment, expectedTotal });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.data.sale;
  };
  return { prisma, app, headers, get, product, sell, close: async () => { await clear(); await database.disconnect(); await prisma.$disconnect(); } };
}

const medicine = (sku: string, overrides: Record<string, unknown> = {}) => ({
  name: `Medicine ${sku}`, sku, genericName: 'Generic', dosageForm: 'Tablet', dosageStrength: '500mg', packSize: '10 x 10', prescriptionClass: 'otc',
  costPrice: '4.00', sellingPrice: '10.00', unit: 'Pack', reorderLevel: 5, trackBatches: true, trackExpiry: true, ...overrides,
});

describe.skipIf(!usable(urls.drug))('Reports and dashboard: Drug Store edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  const ids = { a: '', b: '', c: '', d: '' };

  beforeAll(async () => {
    h = await harness(urls.drug, 'drug_store');
    at('2026-10-01T09:00:00.000Z');
    ids.a = await h.product(medicine('AMX', { name: 'Amoxicillin', sellingPrice: '10.00' }));
    ids.b = await h.product(medicine('BND', { name: 'Bandage', sellingPrice: '5.00', unit: 'Piece', genericName: null, dosageForm: null, dosageStrength: null, packSize: null, trackBatches: false, trackExpiry: false }));
    ids.c = await h.product(medicine('CTZ', { name: 'Cetirizine', sellingPrice: '8.00' }));
    ids.d = await h.product(medicine('DCL', { name: 'Diclofenac', sellingPrice: '7.00' }));
    const received = await request(h.app).post('/api/v1/inventory/receive').set(h.headers).send({ receivedDate: '2026-10-01', supplierName: 'Kama', lines: [
      { productId: ids.a, batchNumber: 'A-SOON', quantity: 3, unitCost: '4.00', expiryDate: '2026-12-31' },
      { productId: ids.a, batchNumber: 'A-LATE', quantity: 10, unitCost: '6.00', expiryDate: '2028-01-31' },
      { productId: ids.b, quantity: 20, unitCost: '2.00' },
      { productId: ids.c, batchNumber: 'C-1', quantity: 6, unitCost: '3.50', expiryDate: '2027-06-30' },
    ] });
    expect(received.status, JSON.stringify(received.body)).toBe(201);
    // Last month, last week, yesterday and today.
    await h.sell('2026-10-20T10:00:00.000Z', [{ productId: ids.a, quantity: 1 }], { method: 'cash', amountReceived: '10' }, '10.00'); // A-SOON @4
    await h.sell('2026-11-10T10:00:00.000Z', [{ productId: ids.b, quantity: 1 }], { method: 'cash', amountReceived: '5' }, '5.00');
    await h.sell('2026-11-17T15:00:00.000Z', [{ productId: ids.a, quantity: 2 }], { method: 'cash', amountReceived: '20' }, '20.00'); // A-SOON @4 ×2
    await h.sell('2026-11-18T09:00:00.000Z', [{ productId: ids.a, quantity: 4 }], { method: 'cash', amountReceived: '50' }, '40.00'); // A-LATE @6 ×4
    await h.sell('2026-11-18T11:00:00.000Z', [{ productId: ids.b, quantity: 3 }], { method: 'momo', confirmed: true, reference: 'MP-1' }, '15.00');
    at('2026-11-18T12:00:00.000Z');
  });
  afterAll(async () => { await h.close(); });

  it('works out today’s figures from the recorded sales: gross, net, collected, outstanding, COGS and profit', async () => {
    const report = await h.get('/api/v1/reports/sales?range=today');
    expect(report.range).toMatchObject({ from: '2026-11-18', to: '2026-11-18', today: '2026-11-18', timeZone: 'Africa/Accra' });
    expect(report.summary).toEqual({
      transactions: 2, units: 7, grossSales: '55.00', discounts: '0.00', netSales: '55.00', collected: '55.00', outstanding: '0.00',
      cogs: '30.00', grossProfit: '25.00', margin: 45.5, averageSale: '27.50',
    });
  });

  it('reconciles every period’s totals with the underlying sale, allocation and payment rows', async () => {
    const report = await h.get('/api/v1/reports/sales?range=last30');
    expect(report.periods).toHaveLength(30);
    expect(report.periods.filter((row: { transactions: number }) => row.transactions > 0).map((row: { period: string; netSales: string }) => [row.period, row.netSales])).toEqual([['2026-10-20', '10.00'], ['2026-11-10', '5.00'], ['2026-11-17', '20.00'], ['2026-11-18', '55.00']]); // last 30 days: 20 Oct – 18 Nov
    const since = new Date('2026-10-20T00:00:00.000Z');
    const sales = await h.prisma.sale.aggregate({ where: { status: 'COMPLETED', soldAt: { gte: since } }, _sum: { totalAmount: true, subtotal: true }, _count: true });
    const allocations = await h.prisma.saleItemAllocation.findMany({ where: { saleItem: { sale: { soldAt: { gte: since } } } } });
    const cogs = allocations.reduce((sum, row) => sum.plus(row.unitCost.times(row.quantity)), new Prisma.Decimal(0));
    const payments = await h.prisma.payment.aggregate({ where: { status: 'CONFIRMED', sale: { soldAt: { gte: since } } }, _sum: { amount: true } });
    expect(report.summary).toMatchObject({ transactions: sales._count, netSales: sales._sum.totalAmount!.toFixed(2), grossSales: sales._sum.subtotal!.toFixed(2), cogs: cogs.toFixed(2), collected: payments._sum.amount!.toFixed(2) });
    // Profit is net sales less cost, never revenue itself.
    expect(Number(report.summary.grossProfit)).toBeCloseTo(Number(report.summary.netSales) - Number(report.summary.cogs), 2);
    const weekly = await h.get('/api/v1/reports/sales?range=thisMonth&groupBy=week');
    expect(weekly.periods.map((row: { period: string; transactions: number }) => [row.period, row.transactions])).toEqual([['2026-10-26', 0], ['2026-11-02', 0], ['2026-11-09', 1], ['2026-11-16', 3]]);
    const monthly = await h.get('/api/v1/reports/sales?range=thisYear&groupBy=month');
    expect(monthly.groupBy).toBe('month');
    expect(monthly.periods.find((row: { period: string }) => row.period === '2026-10')).toMatchObject({ transactions: 1, netSales: '10.00', cogs: '4.00' });
  });

  it('filters by date range, payment method and product (that product’s lines only)', async () => {
    expect((await h.get('/api/v1/reports/sales?range=yesterday')).summary).toMatchObject({ transactions: 1, netSales: '20.00', cogs: '8.00' });
    expect((await h.get('/api/v1/reports/sales?range=custom&from=2026-11-10&to=2026-11-17')).summary).toMatchObject({ transactions: 2, netSales: '25.00' });
    expect((await h.get('/api/v1/reports/sales?range=last30&method=momo')).summary).toMatchObject({ transactions: 1, netSales: '15.00' });
    expect((await h.get(`/api/v1/reports/sales?range=thisYear&productId=${ids.a}`)).summary).toMatchObject({ transactions: 3, units: 7, netSales: '70.00', cogs: '36.00', grossProfit: '34.00' });
    const transactions = await h.get('/api/v1/reports/sales/transactions?range=last30&pageSize=2');
    expect(transactions.meta).toMatchObject({ total: 5, totalPages: 3 });
    expect(transactions.items[0]).toMatchObject({ receiptNumber: 'DS-000005', method: 'momo', netSales: '15.00', cogs: '6.00', grossProfit: '9.00' });
  });

  it('totals payments by method with each method’s share and a row per day', async () => {
    const report = await h.get('/api/v1/reports/sales/payments?range=last7');
    expect(report.methods).toEqual([{ method: 'cash', transactions: 2, amount: '60.00', share: 80 }, { method: 'momo', transactions: 1, amount: '15.00', share: 20 }]);
    expect(report.totals).toEqual({ transactions: 3, amount: '75.00' });
    expect(report.days).toHaveLength(7);
    expect(report.days.at(-1)).toEqual({ day: '2026-11-18', cash: '40.00', momo: '15.00', cashTransactions: 1, momoTransactions: 1 });
  });

  it('compares a period with the one before it, and values stock at batch cost', async () => {
    const report = await h.get('/api/v1/reports/financial?range=today');
    expect(report.current.netSales).toBe('55.00');
    expect(report.previousRange).toEqual({ from: '2026-11-17', to: '2026-11-17' });
    expect(report.previous).toMatchObject({ netSales: '20.00', grossProfit: '12.00' });
    // Left: A-LATE 6 × 6.00, Bandage 16 × 2.00, C-1 6 × 3.50 = 36 + 32 + 21.
    expect(report.stock).toMatchObject({ sellableValue: '89.00', expiredValue: '0.00', valuationMethod: expect.stringMatching(/Batch cost/) });
  });

  it('reports products by quantity, revenue and profit, keeping deactivated products, and finds slow and unsold products', async () => {
    const byRevenue = await h.get('/api/v1/reports/sales/products?range=last30&sort=revenue');
    expect(byRevenue.items.map((row: { sku: string; netSales: string; units: number }) => [row.sku, row.netSales, row.units])).toEqual([['AMX', '70.00', 7], ['BND', '20.00', 4]]);
    expect(byRevenue.items[0]).toMatchObject({ cogs: '36.00', grossProfit: '34.00', share: 77.8, transactions: 3 });
    await h.prisma.product.update({ where: { id: ids.a }, data: { status: 'INACTIVE' } });
    try {
      const performance = await h.get(`/api/v1/reports/products/performance?range=last30&productId=${ids.b}`);
      expect(performance.topByQuantity.map((row: { sku: string; status: string }) => [row.sku, row.status])).toEqual([['AMX', 'inactive'], ['BND', 'active']]);
      expect(performance.topByProfit[0].sku).toBe('AMX');
      expect(performance.slowMoving.map((row: { sku: string; available: number }) => [row.sku, row.available])).toEqual([['BND', 16], ['AMX', 6]]); // sold in the period, fewest units first, with stock left
      expect(performance.noSales).toEqual({ total: 1, items: [expect.objectContaining({ sku: 'CTZ', available: 6, value: '21.00', lastSoldAt: null })] });
      expect(performance.trend).toHaveLength(30);
      expect(performance.trend.filter((row: { units: number }) => row.units > 0).map((row: { day: string; units: number }) => [row.day, row.units])).toEqual([['2026-11-10', 1], ['2026-11-18', 3]]);
    } finally {
      await h.prisma.product.update({ where: { id: ids.a }, data: { status: 'ACTIVE' } });
    }
  });

  it('reports stock levels and value per product, and stock movements for a period', async () => {
    const inventory = await h.get('/api/v1/reports/inventory');
    expect(inventory.summary).toMatchObject({ products: 4, onHand: 28, available: 28, value: '89.00', lowStock: 0, outOfStock: 1 });
    expect((await h.get('/api/v1/reports/inventory?stock=out-of-stock')).items.map((row: { sku: string }) => row.sku)).toEqual(['DCL']);
    const amox = (await h.get(`/api/v1/reports/inventory?productId=${ids.a}`)).items[0];
    expect(amox).toMatchObject({ onHand: 6, available: 6, value: '36.00', stockStatus: 'in-stock' });
    const movements = await h.get('/api/v1/reports/inventory/movements?range=thisYear');
    expect(movements.totals).toMatchObject({ received: 39, sold: 11, adjustedIn: 0, adjustedOut: 0, net: 28, receivedValue: '133.00' }); // 3×4 + 10×6 + 20×2 + 6×3.50
    const ledger = await h.prisma.inventoryMovement.aggregate({ _sum: { quantityIn: true, quantityOut: true } });
    expect(movements.totals.net).toBe(ledger._sum.quantityIn! - ledger._sum.quantityOut!);
    const expiry = await h.get('/api/v1/reports/inventory/expiry');
    expect(expiry.warningDays).toEqual([7, 30, 60, 90]);
  });

  it('builds the dashboard: today against yesterday, this week and month against the last, stock and attention lists', async () => {
    const dashboard = await h.get('/api/v1/dashboard/summary');
    expect(dashboard.today).toBe('2026-11-18');
    expect(dashboard.sales).toMatchObject({
      today: { netSales: '55.00', transactions: 2, grossProfit: '25.00', units: 7 },
      yesterday: { netSales: '20.00', transactions: 1 },
      thisWeek: { netSales: '75.00', transactions: 3 }, // Mon 16 – Wed 18
      lastWeek: { netSales: '5.00', transactions: 1 }, // Mon 9 – Sun 15
      thisMonth: { netSales: '80.00', transactions: 4 },
      lastMonth: { netSales: '10.00', transactions: 1, grossProfit: '6.00' },
    });
    expect(dashboard.todayByMethod).toEqual({ cash: '40.00', momo: '15.00' });
    expect(dashboard.outstanding).toBe('0.00');
    expect(dashboard.lastSale).toMatchObject({ receiptNumber: 'DS-000005', totalAmount: '15.00' });
    expect(dashboard.inventory).toMatchObject({ totalProducts: 4, inStock: 3, onHand: 28, value: '89.00', outOfStock: 1, expiredBatches: 0, horizonDays: 90 });
    expect(dashboard.lowStock.map((row: { sku: string }) => row.sku)).toEqual(['DCL']);
    const overview = await h.get('/api/v1/dashboard/sales-overview?days=7');
    expect(overview.days.map((row: { netSales: string }) => row.netSales)).toEqual(['0.00', '0.00', '0.00', '0.00', '0.00', '20.00', '55.00']);
    expect((await h.get('/api/v1/dashboard/top-products?days=30&limit=1')).items.map((row: { sku: string }) => row.sku)).toEqual(['AMX']);
  });

  it('groups sales by the business’s own calendar day', async () => {
    await h.sell('2026-11-17T23:30:00.000Z', [{ productId: ids.b, quantity: 1 }], { method: 'cash', amountReceived: '5' }, '5.00');
    at('2026-11-18T12:00:00.000Z');
    const accra = await h.get('/api/v1/reports/sales?range=custom&from=2026-11-17&to=2026-11-18');
    expect(accra.periods.map((row: { transactions: number }) => row.transactions)).toEqual([2, 2]);
    await h.prisma.businessSettings.update({ where: { id: 1 }, data: { timeZone: 'Africa/Lagos' } });
    try {
      // In Lagos (UTC+1) that sale was made at 00:30 on the 18th.
      const lagos = await h.get('/api/v1/reports/sales?range=custom&from=2026-11-17&to=2026-11-18');
      expect(lagos.periods.map((row: { transactions: number }) => row.transactions)).toEqual([1, 3]);
    } finally {
      await h.prisma.businessSettings.update({ where: { id: 1 }, data: { timeZone: 'Africa/Accra' } });
    }
  });

  it('validates every filter, bounds every list and needs the owner', async () => {
    for (const path of [
      '/api/v1/reports/sales?range=forever', '/api/v1/reports/sales?range=custom', '/api/v1/reports/sales?range=custom&from=2026-11-18&to=2026-11-01',
      '/api/v1/reports/sales?range=custom&from=2020-01-01&to=2026-11-18', '/api/v1/reports/sales?range=today&from=2026-02-30', '/api/v1/reports/sales?groupBy=hour',
      '/api/v1/reports/sales/transactions?pageSize=500', '/api/v1/reports/sales/products?sort=name;DROP', '/api/v1/reports/inventory?stock=all&x=1',
      "/api/v1/reports/sales?productId=1' OR 1=1", '/api/v1/dashboard/sales-overview?days=1000', '/api/v1/reports/sales?method=card',
    ]) {
      expect((await request(h.app).get(path).set(h.headers)).status, path).toBe(400);
    }
    for (const path of ['/api/v1/reports/sales', '/api/v1/reports/financial', '/api/v1/reports/inventory', '/api/v1/dashboard/summary']) {
      expect((await request(h.app).get(path).set(clientHeaders)).status, path).toBe(401);
    }
  });
});

describe.skipIf(!usable(urls.drug))('Reports over a large sales history', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => { h = await harness(urls.drug, 'drug_store'); });
  afterAll(async () => { await h.close(); });

  it('adds up 3,000 sales exactly and quickly, entirely in the database', async () => {
    at('2026-11-18T12:00:00.000Z');
    const productId = await h.product(medicine('BULK', { name: 'Bulk Item', sellingPrice: '3.35' }));
    const batch = await h.prisma.productBatch.create({ data: { productId, batchNumber: 'BULK-1', initialQuantity: 0, quantityReceived: 0, quantityRemaining: 0, unitCost: '1.17', expiryDate: new Date('2028-01-01'), receivedAt: new Date('2026-01-01') } });
    const owner = await h.prisma.user.findFirstOrThrow();
    const count = 3000;
    const sales = Array.from({ length: count }, (_, index) => {
      const quantity = (index % 4) + 1;
      return { id: randomUUID(), quantity, soldAt: new Date(Date.UTC(2026, 10, 18) - (index % 360) * 86_400_000 + 9 * 3_600_000 + index * 1000), index };
    });
    const total = (quantity: number) => new Prisma.Decimal('3.35').times(quantity).toFixed(2);
    for (let start = 0; start < count; start += 500) {
      const chunk = sales.slice(start, start + 500);
      await h.prisma.sale.createMany({ data: chunk.map((sale) => ({ id: sale.id, receiptNumber: `DS-B${String(sale.index).padStart(5, '0')}`, clientRequestId: randomUUID(), soldAt: sale.soldAt, subtotal: total(sale.quantity), totalAmount: total(sale.quantity), amountReceived: total(sale.quantity), cashierId: owner.id })) });
      const items = chunk.map((sale) => ({ id: randomUUID(), saleId: sale.id, productId, productName: 'Bulk Item', sku: 'BULK', quantity: sale.quantity, unitPrice: '3.35', unitCost: '1.17', lineTotal: total(sale.quantity) }));
      await h.prisma.saleItem.createMany({ data: items });
      await h.prisma.saleItemAllocation.createMany({ data: items.map((item) => ({ saleItemId: item.id, batchId: batch.id, batchNumber: 'BULK-1', quantity: item.quantity, unitCost: '1.17' })) });
      await h.prisma.payment.createMany({ data: chunk.map((sale) => ({ saleId: sale.id, method: sale.index % 3 === 0 ? 'MOMO' as const : 'CASH' as const, amount: total(sale.quantity), paidAt: sale.soldAt, reference: sale.index % 3 === 0 ? `BULK-${sale.index}` : null })) });
    }
    const started = Date.now();
    const report = await h.get('/api/v1/reports/sales?range=custom&from=2025-11-24&to=2026-11-18');
    const elapsed = Date.now() - started;
    const units = sales.reduce((sum, sale) => sum + sale.quantity, 0);
    expect(report.summary).toMatchObject({ transactions: count, units, netSales: new Prisma.Decimal('3.35').times(units).toFixed(2), cogs: new Prisma.Decimal('1.17').times(units).toFixed(2) });
    expect(report.groupBy).toBe('week');
    expect(report.periods.reduce((sum: number, row: { transactions: number }) => sum + row.transactions, 0)).toBe(count);
    expect(elapsed).toBeLessThan(5000);
    const payments = await h.get('/api/v1/reports/sales/payments?range=custom&from=2025-11-24&to=2026-11-18');
    expect(payments.totals.transactions).toBe(count);
    // eslint-disable-next-line no-console
    console.info(`3,000-sale sales report: ${elapsed} ms`);
    expect(payments.methods.find((row: { method: string }) => row.method === 'momo').transactions).toBe(1000);
    const page = await h.get('/api/v1/reports/sales/transactions?range=custom&from=2025-11-24&to=2026-11-18&page=60&pageSize=50');
    expect(page.items).toHaveLength(50);
    expect(page.meta.total).toBe(count);
  }, 120_000);
});

describe.skipIf(!usable(urls.agro))('Reports: Agro-Chemicals edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => { h = await harness(urls.agro, 'agro_chemicals'); });
  afterAll(async () => { await h.close(); });

  it('reports only this installation’s own sales and stock', async () => {
    at('2026-11-01T09:00:00.000Z');
    const npk = await h.product({ name: 'NPK 15-15-15', sku: 'NPK-50', productType: 'Fertilizer', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', packaging: { amount: 50, unit: 'kg' }, costPrice: '300.00', sellingPrice: '380.00', unit: 'Bag', reorderLevel: 2, trackBatches: true, trackExpiry: false });
    expect((await request(h.app).post('/api/v1/inventory/receive').set(h.headers).send({ receivedDate: '2026-11-01', lines: [{ productId: npk, batchNumber: 'N1', quantity: 5, unitCost: '300.00' }] })).status).toBe(201);
    await h.sell('2026-11-18T10:00:00.000Z', [{ productId: npk, quantity: 2 }], { method: 'cash', amountReceived: '760' }, '760.00');
    at('2026-11-18T12:00:00.000Z');
    const report = await h.get('/api/v1/reports/sales?range=today');
    expect(report.summary).toMatchObject({ transactions: 1, netSales: '760.00', cogs: '600.00', grossProfit: '160.00' });
    const products = await h.get('/api/v1/reports/sales/products?range=today');
    expect(products.items).toEqual([expect.objectContaining({ sku: 'NPK-50', packaging: '50 kg' })]);
    expect((await h.get('/api/v1/dashboard/summary')).inventory).toMatchObject({ totalProducts: 1, value: '900.00' });
  });
});
