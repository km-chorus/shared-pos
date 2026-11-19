import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * Point-of-sale checkout and sales history against real MySQL databases. Runs when TEST_DATABASE_URL and
 * TEST_AGRO_DATABASE_URL point at migrated throwaway databases whose names contain "test".
 */
const urls = { drug: process.env.TEST_DATABASE_URL?.trim() ?? '', agro: process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '' };
const usable = (url: string) => url.startsWith('mysql://') && /test/i.test(decodeURIComponent(new URL(url).pathname));

const NOW = new Date('2026-11-18T12:00:00.000Z');
const TODAY = '2026-11-18';
const day = (offset: number) => new Date(Date.UTC(2026, 10, 18 + offset)).toISOString().slice(0, 10);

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
  const app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 }, now: () => NOW });
  const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'till.owner', displayName: 'Till Owner', password: 'Owner-Pass-2026' });
  const headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
  const wipeSales = async () => {
    await prisma.auditLog.deleteMany({ where: { NOT: { action: { startsWith: 'auth.' } } } });
    await prisma.inventoryMovement.deleteMany();
    await prisma.saleItemAllocation.deleteMany();
    await prisma.payment.deleteMany();
    await prisma.saleItem.deleteMany();
    await prisma.sale.deleteMany();
    await prisma.productBatch.deleteMany();
    await prisma.product.deleteMany();
    await prisma.documentCounter.deleteMany();
  };
  const product = async (body: Record<string, unknown>) => {
    const response = await request(app).post('/api/v1/products').set(headers).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.data.id as string;
  };
  const receive = async (lines: Record<string, unknown>[]) => {
    const response = await request(app).post('/api/v1/inventory/receive').set(headers).send({ receivedDate: TODAY, lines });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.data;
  };
  const sell = (body: Record<string, unknown>) => request(app).post('/api/v1/sales').set(headers).send({ clientRequestId: randomUUID(), ...body });
  const consistent = async () => (await request(app).get('/api/v1/inventory/reconciliation').set(headers)).body.data.consistent as boolean;
  return { prisma, app, headers, logs, product, receive, sell, consistent, wipeSales, close: async () => { await clear(); await database.disconnect(); await prisma.$disconnect(); } };
}

const medicine = (sku: string, overrides: Record<string, unknown> = {}) => ({
  name: `Medicine ${sku}`, sku, genericName: 'Paracetamol', dosageForm: 'Tablet', dosageStrength: '500mg', packSize: '10 x 10', prescriptionClass: 'otc',
  costPrice: '5.00', sellingPrice: '9.50', unit: 'Pack', reorderLevel: 5, trackBatches: true, trackExpiry: true, ...overrides,
});

describe.skipIf(!usable(urls.drug))('Sales API: Drug Store edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let amox: string;
  let bandage: string;
  beforeAll(async () => { h = await harness(urls.drug, 'drug_store'); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => {
    await h.wipeSales();
    amox = await h.product(medicine('AMX-250'));
    bandage = await h.product(medicine('BND-10', { name: 'Crepe Bandage', genericName: null, dosageForm: null, dosageStrength: null, packSize: null, sellingPrice: '4.00', unit: 'Piece', trackBatches: false, trackExpiry: false }));
    await h.receive([
      { productId: amox, batchNumber: 'SOON', quantity: 3, unitCost: '4.00', expiryDate: day(20) },
      { productId: amox, batchNumber: 'LATE', quantity: 10, unitCost: '5.00', expiryDate: day(300) },
      { productId: bandage, quantity: 20, unitCost: '1.50' },
    ]);
  });

  it('records a cash sale in one go: items, FEFO batches and costs, payment, change, movements and audit', async () => {
    const response = await h.sell({ lines: [{ productId: amox, quantity: 5 }, { productId: bandage, quantity: 2 }], payment: { method: 'cash', amountReceived: '60' }, expectedTotal: '55.50' });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const { sale, replayed, batches, movements } = response.body.data;
    expect(replayed).toBe(false);
    expect(sale).toMatchObject({
      receiptNumber: 'DS-000001', status: 'completed', soldAt: NOW.toISOString(), subtotal: '55.50', discountTotal: '0.00', totalAmount: '55.50',
      amountReceived: '60.00', changeGiven: '4.50', payment: { method: 'cash', amount: '55.50', reference: null, status: 'confirmed' }, cashier: { displayName: 'Till Owner' },
    });
    const amoxItem = sale.items.find((item: { sku: string }) => item.sku === 'AMX-250');
    // 3 from the batch expiring first at 4.00, 2 from the later one at 5.00: average cost 4.40.
    expect(amoxItem).toMatchObject({ quantity: 5, unitPrice: '9.50', lineTotal: '47.50', unitCost: '4.40' });
    expect(amoxItem.allocations.map((a: { batchNumber: string; quantity: number; unitCost: string }) => [a.batchNumber, a.quantity, a.unitCost])).toEqual([['SOON', 3, '4.00'], ['LATE', 2, '5.00']]);
    expect(movements.map((m: { reference: string; quantityOut: number }) => [m.reference, m.quantityOut])).toEqual([['DS-000001', 3], ['DS-000001', 2], ['DS-000001', 2]]);
    expect(batches.find((b: { batchNumber: string }) => b.batchNumber === 'LATE').quantityRemaining).toBe(8);
    expect(await h.prisma.auditLog.count({ where: { action: 'sales.complete', entityId: sale.id } })).toBe(1);
    expect(await h.consistent()).toBe(true);
    const second = await h.sell({ lines: [{ productId: bandage, quantity: 1 }], payment: { method: 'cash', amountReceived: '4' }, expectedTotal: '4.00' });
    expect(second.body.data.sale.receiptNumber).toBe('DS-000002');
  });

  it('records Mobile Money only when confirmed, at the exact total, and refuses a reused transaction ID', async () => {
    const unconfirmed = await h.sell({ lines: [{ productId: bandage, quantity: 1 }], payment: { method: 'momo', confirmed: false }, expectedTotal: '4.00' });
    expect(unconfirmed.status).toBe(400);
    const paid = await h.sell({ lines: [{ productId: bandage, quantity: 2 }], payment: { method: 'momo', confirmed: true, reference: 'MP2611-77' }, expectedTotal: '8.00' });
    expect(paid.status).toBe(201);
    expect(paid.body.data.sale).toMatchObject({ amountReceived: '8.00', changeGiven: '0.00', payment: { method: 'momo', reference: 'MP2611-77', amount: '8.00' } });
    const reused = await h.sell({ lines: [{ productId: bandage, quantity: 1 }], payment: { method: 'momo', confirmed: true, reference: 'MP2611-77' }, expectedTotal: '4.00' });
    expect(reused.status).toBe(409);
    expect(reused.body.code).toBe('DUPLICATE_MOMO_REFERENCE');
    expect(await h.prisma.sale.count()).toBe(1);
    expect(await h.consistent()).toBe(true);
  });

  it('never records a sale twice for the same checkout, even when submitted in parallel', async () => {
    const body = { clientRequestId: randomUUID(), lines: [{ productId: bandage, quantity: 2 }], payment: { method: 'cash', amountReceived: '10' }, expectedTotal: '8.00' };
    const results = await Promise.all([1, 2, 3].map(() => request(h.app).post('/api/v1/sales').set(h.headers).send(body)));
    expect(results.map((result) => result.status).sort()).toEqual([200, 200, 201]);
    expect(new Set(results.map((result) => result.body.data.sale.id)).size).toBe(1);
    expect(await h.prisma.sale.count()).toBe(1);
    expect(await h.prisma.inventoryMovement.count({ where: { type: 'SALE' } })).toBe(1);
  });

  it('refuses short cash, short stock, inactive products, changed prices and unknown fields, changing nothing', async () => {
    const before = await h.prisma.inventoryMovement.count();
    const short = await h.sell({ lines: [{ productId: bandage, quantity: 2 }], payment: { method: 'cash', amountReceived: '7.99' }, expectedTotal: '8.00' });
    expect(short.status).toBe(400);
    expect(short.body.errors[0]).toMatchObject({ path: 'body.payment.amountReceived' });
    const tooMany = await h.sell({ lines: [{ productId: amox, quantity: 14 }], payment: { method: 'cash', amountReceived: '200' }, expectedTotal: '133.00' });
    expect(tooMany.status).toBe(409);
    expect(tooMany.body.code).toBe('INSUFFICIENT_STOCK');
    const changed = await h.sell({ lines: [{ productId: amox, quantity: 1 }], payment: { method: 'cash', amountReceived: '20' }, expectedTotal: '9.00' });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe('PRICE_CHANGED');
    await request(h.app).patch(`/api/v1/products/${bandage}/status`).set(h.headers).send({ status: 'inactive' });
    await h.prisma.product.update({ where: { id: bandage }, data: { status: 'INACTIVE' } });
    expect((await h.sell({ lines: [{ productId: bandage, quantity: 1 }], payment: { method: 'cash', amountReceived: '4' }, expectedTotal: '4.00' })).status).toBe(400);
    for (const extra of [{ cashierId: randomUUID() }, { totalAmount: '1.00' }, { receiptNumber: 'DS-999999' }]) {
      expect((await h.sell({ lines: [{ productId: amox, quantity: 1 }], payment: { method: 'cash', amountReceived: '20' }, expectedTotal: '9.50', ...extra })).status).toBe(400);
    }
    for (const payment of [{ method: 'card', amountReceived: '20' }, { method: 'cash', amountReceived: '-5' }, { method: 'cash', amountReceived: '20', unitPrice: '0.01' }]) {
      expect((await h.sell({ lines: [{ productId: amox, quantity: 1 }], payment, expectedTotal: '9.50' })).status).toBe(400);
    }
    expect((await h.sell({ lines: [{ productId: amox, quantity: 1, unitPrice: '0.01' }], payment: { method: 'cash', amountReceived: '20' }, expectedTotal: '0.01' })).status).toBe(400);
    expect(await h.prisma.sale.count()).toBe(0);
    expect(await h.prisma.inventoryMovement.count()).toBe(before);
  });

  it('never sells expired, quarantined or recalled stock', async () => {
    const batches = await h.prisma.productBatch.findMany({ where: { productId: amox } });
    const late = batches.find((batch) => batch.batchNumber === 'LATE')!;
    const held = await request(h.app).put(`/api/v1/batches/${late.id}`).set(h.headers).send({ version: late.version, status: 'quarantined', reason: 'Awaiting supplier check' });
    expect(held.status).toBe(200);
    const refused = await h.sell({ lines: [{ productId: amox, quantity: 4 }], payment: { method: 'cash', amountReceived: '50' }, expectedTotal: '38.00' });
    expect(refused.status).toBe(409);
    expect(refused.body.message).toMatch(/Only 3/);
    const ok = await h.sell({ lines: [{ productId: amox, quantity: 3 }], payment: { method: 'cash', amountReceived: '30' }, expectedTotal: '28.50' });
    expect(ok.body.data.sale.items[0].allocations.map((a: { batchNumber: string }) => a.batchNumber)).toEqual(['SOON']);
  });

  it('charges a batch’s own selling price, as a separate line', async () => {
    const soon = await h.prisma.productBatch.findFirstOrThrow({ where: { batchNumber: 'SOON' } });
    await request(h.app).put(`/api/v1/batches/${soon.id}`).set(h.headers).send({ version: soon.version, sellingPrice: '8.00', reason: 'Short-dated, sell cheaper' });
    const response = await h.sell({ lines: [{ productId: amox, quantity: 5 }], payment: { method: 'cash', amountReceived: '50' }, expectedTotal: '43.00' });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.data.sale.items.map((item: { unitPrice: string; quantity: number; lineTotal: string }) => [item.unitPrice, item.quantity, item.lineTotal])).toEqual([['8.00', 3, '24.00'], ['9.50', 2, '19.00']]);
    expect(response.body.data.sale.totalAmount).toBe('43.00');
  });

  it('keeps stock right when many tills sell the last units at once', async () => {
    const results = await Promise.all(Array.from({ length: 16 }, () => h.sell({ lines: [{ productId: amox, quantity: 1 }], payment: { method: 'cash', amountReceived: '10' }, expectedTotal: '9.50' })));
    const ok = results.filter((result) => result.status === 201);
    expect(ok).toHaveLength(13);
    expect(results.filter((result) => result.status === 409).every((result) => result.body.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(new Set(ok.map((result) => result.body.data.sale.receiptNumber)).size).toBe(13);
    expect((await h.prisma.productBatch.findMany({ where: { productId: amox } })).every((batch) => batch.quantityRemaining === 0)).toBe(true);
    expect(await h.consistent()).toBe(true);
  });

  it('lists sales by business date, payment method and search, with totals; reads one sale', async () => {
    await h.sell({ lines: [{ productId: amox, quantity: 1 }], payment: { method: 'cash', amountReceived: '10' }, expectedTotal: '9.50' });
    await h.sell({ lines: [{ productId: bandage, quantity: 2 }], payment: { method: 'momo', confirmed: true }, expectedTotal: '8.00' });
    const all = (await request(h.app).get(`/api/v1/sales?from=${TODAY}&to=${TODAY}`).set(h.headers)).body.data;
    expect(all.meta.total).toBe(2);
    expect(all.totals).toEqual({ sales: 2, amount: '17.50' });
    expect(all.items.map((sale: { receiptNumber: string }) => sale.receiptNumber)).toEqual(['DS-000002', 'DS-000001']);
    expect((await request(h.app).get('/api/v1/sales?method=momo').set(h.headers)).body.data.totals).toEqual({ sales: 1, amount: '8.00' });
    expect((await request(h.app).get('/api/v1/sales?search=bandage').set(h.headers)).body.data.items).toHaveLength(1);
    expect((await request(h.app).get(`/api/v1/sales?from=${day(1)}`).set(h.headers)).body.data.meta.total).toBe(0);
    expect((await request(h.app).get(`/api/v1/sales?from=${day(1)}&to=${TODAY}`).set(h.headers)).status).toBe(400);
    const one = await request(h.app).get(`/api/v1/sales/${all.items[1].id}`).set(h.headers);
    expect(one.body.data).toMatchObject({ receiptNumber: 'DS-000001', totalAmount: '9.50' });
    expect((await request(h.app).get(`/api/v1/sales/${randomUUID()}`).set(h.headers)).status).toBe(404);
  });

  it('needs the signed-in owner, and has no route to change or delete a sale', async () => {
    expect((await request(h.app).get('/api/v1/sales').set(clientHeaders)).status).toBe(401);
    expect((await request(h.app).post('/api/v1/sales').set(clientHeaders).send({})).status).toBe(401);
    const sale = (await h.sell({ lines: [{ productId: bandage, quantity: 1 }], payment: { method: 'cash', amountReceived: '4' }, expectedTotal: '4.00' })).body.data.sale;
    expect((await request(h.app).delete(`/api/v1/sales/${sale.id}`).set(h.headers)).status).toBe(404);
    expect((await request(h.app).put(`/api/v1/sales/${sale.id}`).set(h.headers).send({ totalAmount: '1.00' })).status).toBe(404);
  });
});

describe.skipIf(!usable(urls.agro))('Sales API: Agro-Chemicals edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => { h = await harness(urls.agro, 'agro_chemicals'); });
  afterAll(async () => { await h.close(); });

  it('sells packaged products, oldest delivery first when there is no expiry, with AG receipt numbers', async () => {
    await h.wipeSales();
    const npk = await h.product({ name: 'NPK 15-15-15', sku: 'NPK-50', productType: 'Fertilizer', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', packaging: { amount: 50, unit: 'kg' }, costPrice: '300.00', sellingPrice: '380.00', unit: 'Bag', reorderLevel: 2, trackBatches: true, trackExpiry: false });
    const older = await request(h.app).post('/api/v1/inventory/receive').set(h.headers).send({ receivedDate: day(-10), lines: [{ productId: npk, batchNumber: 'OLD', quantity: 2, unitCost: '290.00' }] });
    expect(older.status).toBe(201);
    await h.receive([{ productId: npk, batchNumber: 'NEW', quantity: 5, unitCost: '310.00' }]);
    const response = await h.sell({ lines: [{ productId: npk, quantity: 3 }], payment: { method: 'cash', amountReceived: '1200' }, expectedTotal: '1140.00' });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(response.body.data.sale).toMatchObject({ receiptNumber: 'AG-000001', changeGiven: '60.00' });
    expect(response.body.data.sale.items[0]).toMatchObject({ packaging: '50 kg', unitCost: '296.67' });
    expect(response.body.data.sale.items[0].allocations.map((a: { batchNumber: string; quantity: number }) => [a.batchNumber, a.quantity])).toEqual([['OLD', 2], ['NEW', 1]]);
    expect(await h.consistent()).toBe(true);
  });
});
