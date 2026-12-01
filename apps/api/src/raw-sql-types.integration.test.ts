import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * On SQLite, Prisma types each computed column of a raw query from its FIRST row. A money figure that happens to
 * be whole in the first row (5.00 is stored as the integer 5) and fractional in a later one (3.35) used to fail the
 * whole report ("cannot be converted to a BigInt"). This test seeds exactly that pattern, whole amounts first and
 * fractional after, in products, batches, sales, payments and movements, over several days, and calls every read
 * route that runs raw SQL. Every one must answer, with exact figures where they are checked.
 */
const url = process.env.TEST_DATABASE_URL!;
const NOW = new Date('2026-11-18T12:00:00.000Z');

describe('reports and lists with whole and fractional money mixed (raw SQL column types)', () => {
  let prisma: PrismaClient;
  let headers: Record<string, string>;
  let app: ReturnType<typeof createApp>;
  let logs: ReturnType<typeof memoryLogger>;
  let database: ReturnType<typeof createDatabaseGateway>;

  beforeAll(async () => {
    prisma = createDatabaseClient(url);
    const config = testConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: url });
    logs = memoryLogger(config);
    database = createDatabaseGateway(config, logs.logger);
    app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 1000 }, now: () => NOW });
    const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'types.owner', displayName: 'Types Owner', password: 'Owner-Pass-2026' });
    headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
    const owner = await prisma.user.findFirstOrThrow();

    // Products sort whole-priced first ("Aaa"), fractional after ("Bbb", "Ccc").
    const make = async (name: string, sku: string, costPrice: string, sellingPrice: string, batches: boolean) => {
      const response = await request(app).post('/api/v1/products').set(headers).send({ name, sku, costPrice, sellingPrice, unit: 'Pack', reorderLevel: 50, trackBatches: batches, trackExpiry: batches });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      return response.body.data.id as string;
    };
    const whole = await make('Aaa Whole', 'AAA-1', '2.00', '5.00', false);
    const fraction = await make('Bbb Fraction', 'BBB-1', '1.17', '3.35', true);
    const third = await make('Ccc Mixed', 'CCC-1', '0.10', '0.30', false);
    // Deliveries: whole unit costs first, fractional after; one batch expiring soon, one later.
    const receive = async (lines: Record<string, unknown>[]) => expect((await request(app).post('/api/v1/inventory/receive').set(headers).send({ receivedDate: '2026-11-18', lines })).status).toBe(201);
    await receive([{ productId: whole, quantity: 40, unitCost: '2.00' }]);
    await receive([{ productId: fraction, quantity: 30, unitCost: '1.17', batchNumber: 'B-SOON', expiryDate: '2026-12-01' }]);
    await receive([{ productId: fraction, quantity: 25, unitCost: '1.23', batchNumber: 'B-LATER', expiryDate: '2027-06-30' }]);
    await receive([{ productId: third, quantity: 9, unitCost: '0.10' }]);

    // Sales over several days: whole totals on the first day, fractional on later ones, Cash and MoMo.
    const sell = async (productId: string, quantity: number, price: string, day: number, method: 'CASH' | 'MOMO') => {
      const id = randomUUID();
      const total = (Number(price) * quantity).toFixed(2);
      await prisma.sale.create({ data: { id, receiptNumber: `DS-T${String(day)}${quantity}${method}${productId.slice(0, 4)}`, clientRequestId: randomUUID(), soldAt: new Date(Date.UTC(2026, 10, day, 10)), subtotal: total, totalAmount: total, amountReceived: total, cashierId: owner.id } });
      const batch = await prisma.productBatch.findFirstOrThrow({ where: { productId }, orderBy: [{ expiryDate: 'asc' }, { unitCost: 'asc' }] });
      const item = await prisma.saleItem.create({ data: { saleId: id, productId, productName: 'x', sku: 'x', quantity, unitPrice: price, unitCost: batch.unitCost, lineTotal: total } });
      await prisma.saleItemAllocation.create({ data: { saleItemId: item.id, batchId: batch.id, batchNumber: batch.batchNumber, quantity, unitCost: batch.unitCost } });
      await prisma.payment.create({ data: { saleId: id, method, amount: total, paidAt: new Date(Date.UTC(2026, 10, day, 10)), reference: method === 'MOMO' ? `MM-${id.slice(0, 8)}` : null } });
    };
    await sell(whole, 2, '5.00', 4, 'CASH');
    await sell(whole, 1, '5.00', 5, 'MOMO');
    await sell(fraction, 3, '3.35', 11, 'CASH');
    await sell(fraction, 1, '3.35', 12, 'MOMO');
    await sell(third, 1, '0.30', 17, 'CASH');
    await sell(whole, 4, '5.00', 17, 'MOMO');
  });
  afterAll(async () => { await database.disconnect(); await prisma.$disconnect(); });

  const ROUTES = [
    '/api/v1/reports/sales?range=custom&from=2026-11-01&to=2026-11-18&groupBy=day',
    '/api/v1/reports/sales?range=custom&from=2026-11-01&to=2026-11-18&groupBy=week',
    '/api/v1/reports/sales?range=custom&from=2026-09-01&to=2026-11-18&groupBy=month',
    '/api/v1/reports/sales?range=custom&from=2026-11-01&to=2026-11-18&method=cash',
    '/api/v1/reports/sales/transactions?range=custom&from=2026-11-01&to=2026-11-18',
    '/api/v1/reports/sales/products?range=custom&from=2026-11-01&to=2026-11-18&sort=revenue',
    '/api/v1/reports/sales/products?range=custom&from=2026-11-01&to=2026-11-18&sort=profit',
    '/api/v1/reports/sales/products?range=custom&from=2026-11-01&to=2026-11-18&sort=quantity',
    '/api/v1/reports/sales/payments?range=custom&from=2026-11-01&to=2026-11-18',
    '/api/v1/reports/financial?range=custom&from=2026-11-01&to=2026-11-18',
    '/api/v1/reports/inventory',
    '/api/v1/reports/inventory?stock=low-stock',
    '/api/v1/reports/inventory/movements?range=custom&from=2026-11-01&to=2026-11-18',
    '/api/v1/reports/inventory/expiry',
    '/api/v1/reports/products/performance?range=custom&from=2026-11-01&to=2026-11-18',
    '/api/v1/dashboard/summary',
    '/api/v1/dashboard/sales-overview?days=30',
    '/api/v1/dashboard/top-products?days=30&sort=profit',
    '/api/v1/inventory',
    '/api/v1/inventory?sort=available&direction=desc',
    '/api/v1/inventory/low-stock',
    '/api/v1/inventory/out-of-stock',
    '/api/v1/inventory/movements',
    '/api/v1/inventory/batches',
    '/api/v1/inventory/reconciliation',
    '/api/v1/batches',
    '/api/v1/batches?state=expiring',
    '/api/v1/batches/summary',
    '/api/v1/batches/expiry',
    '/api/v1/batches/expired',
    '/api/v1/batches/expiring',
    '/api/v1/sales',
    '/api/v1/products',
    '/api/v1/products?search=%25',
    '/api/v1/products/sellable?search=a',
  ];

  it('every read route answers', async () => {
    const failures: string[] = [];
    for (const route of ROUTES) {
      const response = await request(app).get(route).set(headers);
      if (response.status !== 200) failures.push(`${route} → ${response.status} ${JSON.stringify(response.body).slice(0, 160)}`);
    }
    expect(failures, logs.text().split('\n').filter((line) => /"level":50/.test(line)).slice(0, 3).join('\n')).toEqual([]);
  });

  it('and the money comes out exact', async () => {
    const report = (await request(app).get('/api/v1/reports/sales?range=custom&from=2026-11-01&to=2026-11-18&groupBy=day').set(headers)).body.data;
    // 2×5 + 1×5 + 3×3.35 + 1×3.35 + 1×0.30 + 4×5 = 48.70
    expect(report.summary.netSales).toBe('48.70');
    // Costs: 7 × 2.00 + 4 × 1.17 + 1 × 0.10 = 18.78
    expect(report.summary.cogs).toBe('18.78');
    const payments = (await request(app).get('/api/v1/reports/sales/payments?range=custom&from=2026-11-01&to=2026-11-18').set(headers)).body.data;
    expect(payments.totals.amount).toBe('48.70');
    expect(payments.methods.find((row: { method: string }) => row.method === 'momo').amount).toBe('28.35');
    const stock = (await request(app).get('/api/v1/inventory').set(headers)).body.data;
    // 40×2.00 + 30×1.17 + 25×1.23 + 9×0.10 = 146.75, before the seeded sales (they were written without stock movements)
    expect(stock.summary.value).toBe('146.75');
  });
});
