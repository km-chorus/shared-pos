import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * Batch management and expiry tracking against real MySQL databases. Runs when TEST_DATABASE_URL (Drug
 * Store) and TEST_AGRO_DATABASE_URL (Agro-Chemicals) point at migrated throwaway databases whose names
 * contain "test". They delete those databases' data.
 */
const urls = { drug: process.env.TEST_DATABASE_URL?.trim() ?? '', agro: process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '' };
const usable = (url: string) => url.startsWith('mysql://') && /test/i.test(decodeURIComponent(new URL(url).pathname));

// Fixed business date: 2026-11-18.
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
  const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'batch.owner', displayName: 'Batch Owner', password: 'Owner-Pass-2026' });
  const headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
  const ownerId = setup.body.data.owner.id as string;
  const wipeStock = async () => {
    await prisma.auditLog.deleteMany({ where: { NOT: { action: { startsWith: 'auth.' } } } });
    await prisma.inventoryMovement.deleteMany();
    await prisma.productBatch.deleteMany();
    await prisma.product.deleteMany();
    await prisma.documentCounter.deleteMany();
  };
  const product = async (body: Record<string, unknown>) => {
    const response = await request(app).post('/api/v1/products').set(headers).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.data.id as string;
  };
  const createBatch = (body: Record<string, unknown>) =>
    request(app).post('/api/v1/batches').set(headers).send({ receivedDate: TODAY, unitCost: '5.00', supplierName: 'Ernest Chemists', ...body });
  const get = (path: string) => request(app).get(`/api/v1/batches${path}`).set(headers);
  const consistent = async () => (await request(app).get('/api/v1/inventory/reconciliation').set(headers)).body.data.consistent as boolean;
  return { prisma, app, headers, ownerId, logs, product, createBatch, get, consistent, wipeStock, close: async () => { await clear(); await database.disconnect(); await prisma.$disconnect(); } };
}

const medicine = (sku: string, overrides: Record<string, unknown> = {}) => ({
  name: `Medicine ${sku}`, sku, genericName: 'Paracetamol', dosageForm: 'Tablet', dosageStrength: '500mg', packSize: '10 x 10', prescriptionClass: 'otc',
  costPrice: '5.00', sellingPrice: '9.00', unit: 'Pack', reorderLevel: 5, trackBatches: true, trackExpiry: true, ...overrides,
});

describe.skipIf(!usable(urls.drug))('Batches API: Drug Store edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  let amox: string;
  beforeAll(async () => { h = await harness(urls.drug, 'drug_store'); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => {
    await h.wipeStock();
    await h.prisma.businessSettings.update({ where: { id: 1 }, data: { preferences: {} } });
    amox = await h.product(medicine('AMX-250'));
  });

  describe('creating and receiving batches', () => {
    it('creates a batch with its first delivery: movement, audit entry and every batch field', async () => {
      const response = await h.createBatch({ productId: amox, batchNumber: 'amx-01', quantity: 40, unitCost: '4.20', sellingPrice: '9.50', manufactureDate: '2026-06-01', expiryDate: day(200), invoiceReference: 'INV-9' });
      expect(response.status, JSON.stringify(response.body)).toBe(201);
      const batch = response.body.data.batch;
      expect(batch).toMatchObject({
        batchNumber: 'AMX-01', initialQuantity: 40, quantityReceived: 40, quantityRemaining: 40, unitCost: '4.20', sellingPrice: '9.50',
        manufactureDate: '2026-06-01', expiryDate: day(200), supplierName: 'Ernest Chemists', status: 'active', version: 0, sellable: true,
        expiry: { state: 'in-date', daysRemaining: 200, warningDays: null }, value: '168.00', product: { id: amox, genericName: 'Paracetamol' },
      });
      expect(batch.receiptReference).toMatch(/^GRN-\d{4}$/);
      const movements = await h.prisma.inventoryMovement.findMany({ where: { batchId: batch.id } });
      expect(movements).toEqual([expect.objectContaining({ type: 'STOCK_RECEIVED', quantityIn: 40, previousStock: 0, newStock: 40, supplierName: 'Ernest Chemists' })]);
      expect(await h.prisma.auditLog.count({ where: { action: 'inventory.receive' } })).toBe(1);
      expect(await h.consistent()).toBe(true);
    });

    it('refuses a duplicate batch number for the same product, but allows it for another product', async () => {
      expect((await h.createBatch({ productId: amox, batchNumber: 'L1', quantity: 5, expiryDate: day(100) })).status).toBe(201);
      const again = await h.createBatch({ productId: amox, batchNumber: 'l1', quantity: 5, expiryDate: day(100) });
      expect(again.status).toBe(400);
      expect(again.body.errors).toEqual([expect.objectContaining({ path: 'body.batchNumber', message: expect.stringMatching(/already exists/) })]);
      const other = await h.product(medicine('IBU-200'));
      expect((await h.createBatch({ productId: other, batchNumber: 'L1', quantity: 5, expiryDate: day(100) })).status).toBe(201);
    });

    it('validates fields and dates, and refuses fields it must not take', async () => {
      const cases: Array<[Record<string, unknown>, string]> = [
        [{ productId: amox, batchNumber: 'B1', quantity: 0, expiryDate: day(100) }, 'body.quantity'],
        [{ productId: amox, batchNumber: 'B1', quantity: 5, expiryDate: '2026-02-30' }, 'body.expiryDate'],
        [{ productId: amox, batchNumber: 'B1', quantity: 5, expiryDate: day(10), manufactureDate: day(20) }, 'body.expiryDate'],
        [{ productId: amox, batchNumber: 'B1', quantity: 5, expiryDate: day(-1) }, 'body.expiryDate'],
        [{ productId: amox, batchNumber: 'B1', quantity: 5 }, 'body.expiryDate'],
        [{ productId: amox, batchNumber: 'B1', quantity: 5, expiryDate: day(100), manufactureDate: day(1) }, 'body.manufactureDate'],
        [{ productId: amox, batchNumber: 'B1', quantity: 5, expiryDate: day(100), unitCost: '-1' }, 'body.unitCost'],
        [{ productId: amox, batchNumber: 'B1<script>', quantity: 5, expiryDate: day(100) }, 'body.batchNumber'],
      ];
      for (const [body, path] of cases) {
        const response = await h.createBatch(body);
        expect(response.status, JSON.stringify(body)).toBe(400);
        expect(response.body.errors.map((error: { path: string }) => error.path), JSON.stringify(response.body)).toContain(path);
      }
      for (const extra of [{ quantityRemaining: 99 }, { status: 'recalled' }, { version: 3 }, { id: '00000000-0000-4000-8000-000000000000' }]) {
        expect((await h.createBatch({ productId: amox, batchNumber: 'B2', quantity: 5, expiryDate: day(100), ...extra })).status).toBe(400);
      }
      expect(await h.prisma.productBatch.count()).toBe(0);
    });

    it('stock receiving assigns the batch, its supplier and an optional batch price', async () => {
      const response = await request(h.app).post('/api/v1/inventory/receive').set(h.headers).send({ receivedDate: TODAY, supplierName: 'Kama Health', lines: [{ productId: amox, batchNumber: 'R1', quantity: 12, unitCost: '4.00', sellingPrice: '8.75', expiryDate: day(300) }] });
      expect(response.status).toBe(201);
      expect(response.body.data.batches[0]).toMatchObject({ batchNumber: 'R1', initialQuantity: 12, supplierName: 'Kama Health', sellingPrice: '8.75', status: 'active' });
    });
  });

  describe('expiry monitoring', () => {
    const seed = async () => {
      const ids: Record<string, string> = {};
      for (const [label, offset, qty] of [['d5', 5, 2], ['d20', 20, 3], ['d45', 45, 4], ['d80', 80, 5], ['d200', 200, 6], ['old', 30, 7]] as const) {
        const response = await h.createBatch({ productId: amox, batchNumber: label, quantity: qty, expiryDate: day(offset) });
        ids[label] = response.body.data.batch.id;
      }
      // A batch whose expiry date was corrected to the past is expired.
      const old = (await h.get(`/${ids.old}`)).body.data.batch;
      const corrected = await request(h.app).put(`/api/v1/batches/${ids.old}`).set(h.headers).send({ version: old.version, expiryDate: day(-3), reason: 'Label misread on receipt' });
      expect(corrected.status, JSON.stringify(corrected.body)).toBe(200);
      return ids;
    };

    it('detects expired batches and puts the rest in 7, 30, 60 and 90-day bands', async () => {
      await seed();
      const summary = (await h.get('/summary')).body.data;
      expect(summary).toMatchObject({
        today: TODAY, warningDays: [7, 30, 60, 90],
        byState: { expired: 1, expiring: 4, 'in-date': 1, 'no-expiry': 0 },
        expired: { batches: 1, units: 7, value: '35.00' },
        sellable: { batches: 5, units: 20, value: '100.00' },
        within: [{ days: 7, batches: 1, units: 2 }, { days: 30, batches: 2, units: 5 }, { days: 60, batches: 3, units: 9 }, { days: 90, batches: 4, units: 14 }],
      });
      expect(summary.bands.map((band: { fromDays: number; withinDays: number; batches: number }) => [band.fromDays, band.withinDays, band.batches])).toEqual([[0, 7, 1], [8, 30, 1], [31, 60, 1], [61, 90, 1]]);

      const expired = (await h.get('/expired')).body.data;
      expect(expired.items.map((item: { batchNumber: string }) => item.batchNumber)).toEqual(['OLD']);
      expect(expired.items[0]).toMatchObject({ sellable: false, unavailableReason: 'expired', expiry: { state: 'expired', daysRemaining: -3 } });
      for (const [within, count] of [[7, 1], [30, 2], [60, 3], [90, 4]] as const) {
        expect((await h.get(`/expiring?withinDays=${within}`)).body.data.meta.total, `within ${within}`).toBe(count);
      }
      const report = (await h.get('/expiry')).body.data;
      expect(report.expired).toHaveLength(1);
      expect(report.bands.map((band: { items: Array<{ batchNumber: string }> }) => band.items.map((item) => item.batchNumber))).toEqual([['D5'], ['D20'], ['D45'], ['D80']]);
    });

    it('lists, filters and sorts on the server', async () => {
      await seed();
      const byState = (await h.get('/?state=expiring&sort=expiryDate&direction=desc')).body.data;
      expect(byState.items.map((item: { batchNumber: string }) => item.batchNumber)).toEqual(['D80', 'D45', 'D20', 'D5']);
      expect((await h.get('/?search=d4')).body.data.items.map((item: { batchNumber: string }) => item.batchNumber)).toEqual(['D45']);
      expect((await h.get('/?sort=state')).body.data.items[0].batchNumber).toBe('OLD');
      const paged = (await h.get('/?pageSize=2&page=3')).body.data;
      expect(paged.meta).toMatchObject({ total: 6, totalPages: 3 });
      expect(paged.items).toHaveLength(2);
      expect((await h.get('/?from=2026-12-01&to=2026-11-01')).status).toBe(400);
      expect((await h.get('/?pageSize=1000')).status).toBe(400);
      expect((await h.get('/?sort=DROP')).status).toBe(400);
    });

    it('uses the configured warning periods', async () => {
      await seed();
      expect((await request(h.app).put('/api/v1/batches/settings').set(h.headers).send({ warningDays: [45, 14] })).body.data.warningDays).toEqual([14, 45]);
      const summary = (await h.get('/summary')).body.data;
      expect(summary.warningDays).toEqual([14, 45]);
      // Day 45 is inside the 45-day period (inclusive): D5, D20, D45 expiring; D80, D200 in date.
      expect(summary.byState).toMatchObject({ expiring: 3, 'in-date': 2 });
      for (const bad of [{ warningDays: [] }, { warningDays: [7, 7] }, { warningDays: [0] }, { warningDays: [1, 2, 3, 4, 5] }, { warningDays: [7], extra: 1 }]) {
        expect((await request(h.app).put('/api/v1/batches/settings').set(h.headers).send(bad)).status, JSON.stringify(bad)).toBe(400);
      }
      expect(await h.prisma.auditLog.count({ where: { action: 'batches.settings' } })).toBe(1);
    });
  });

  describe('updating batch details', () => {
    it('corrects details with a reason, audits before and after, and refuses stale versions', async () => {
      const created = (await h.createBatch({ productId: amox, batchNumber: 'U1', quantity: 10, expiryDate: day(100) })).body.data.batch;
      const put = (body: Record<string, unknown>) => request(h.app).put(`/api/v1/batches/${created.id}`).set(h.headers).send(body);
      expect((await put({ version: 0, sellingPrice: '10.00' })).status).toBe(400); // no reason
      expect((await put({ version: 0, reason: 'Price check' })).status).toBe(400); // nothing to change
      expect((await put({ version: 0, reason: 'Fix', quantityRemaining: 100 })).status).toBe(400);
      expect((await put({ version: 0, reason: 'Fix', unitCost: '1.00' })).status).toBe(400);

      const updated = await put({ version: 0, reason: 'Supplier invoice corrected', sellingPrice: '10.00', supplierName: 'Kama Health', manufactureDate: '2026-05-01' });
      expect(updated.status, JSON.stringify(updated.body)).toBe(200);
      expect(updated.body.data.batch).toMatchObject({ sellingPrice: '10.00', supplierName: 'Kama Health', manufactureDate: '2026-05-01', version: 1, quantityRemaining: 10 });
      const audit = await h.prisma.auditLog.findFirst({ where: { action: 'batches.update', entityId: created.id } });
      expect(audit?.details).toMatchObject({ reason: 'Supplier invoice corrected', sellingPriceFrom: null, sellingPriceTo: '10.00', supplierNameFrom: 'Ernest Chemists', supplierNameTo: 'Kama Health' });

      const stale = await put({ version: 0, reason: 'Late edit', sellingPrice: '11.00' });
      expect(stale.status).toBe(409);
      expect(stale.body.code).toBe('BATCH_CHANGED');
      expect((await put({ version: 1, reason: 'Bad', expiryDate: '2026-04-01' })).status).toBe(400); // before manufacture
      expect((await put({ version: 1, reason: 'Bad', expiryDate: null })).status).toBe(400); // product tracks expiry
      await h.createBatch({ productId: amox, batchNumber: 'U2', quantity: 1, expiryDate: day(100) });
      const renamed = await put({ version: 1, reason: 'Typo', batchNumber: 'u2' });
      expect(renamed.status).toBe(400);
      expect(renamed.body.errors[0]).toMatchObject({ path: 'body.batchNumber' });
      // No quantity change was made by any edit.
      expect(await h.prisma.inventoryMovement.count({ where: { batchId: created.id } })).toBe(1);
    });

    it('a quarantined or recalled batch leaves sellable stock and the FEFO order', async () => {
      const first = (await h.createBatch({ productId: amox, batchNumber: 'Q1', quantity: 4, expiryDate: day(10) })).body.data.batch;
      await h.createBatch({ productId: amox, batchNumber: 'Q2', quantity: 6, expiryDate: day(50) });
      expect((await request(h.app).get(`/api/v1/inventory/products/${amox}`).set(h.headers)).body.data.stock.available).toBe(10);
      const held = await request(h.app).put(`/api/v1/batches/${first.id}`).set(h.headers).send({ version: first.version, status: 'quarantined', reason: 'Seal broken, awaiting supplier' });
      expect(held.body.data.batch).toMatchObject({ status: 'quarantined', sellable: false, unavailableReason: 'quarantined' });
      expect(held.body.data.fefoPosition).toBeNull();
      expect((await request(h.app).get(`/api/v1/inventory/products/${amox}`).set(h.headers)).body.data.stock).toMatchObject({ onHand: 10, available: 6 });
      const plan = await request(h.app).post('/api/v1/batches/allocate').set(h.headers).send({ productId: amox, quantity: 6 });
      expect(plan.body.data.allocations.map((item: { batchNumber: string }) => item.batchNumber)).toEqual(['Q2']);
      // More of a quarantined batch can't be received.
      const more = await request(h.app).post('/api/v1/inventory/receive').set(h.headers).send({ receivedDate: TODAY, lines: [{ productId: amox, batchNumber: 'Q1', quantity: 1, unitCost: '5.00', expiryDate: day(10) }] });
      expect(more.status).toBe(400);
    });
  });

  describe('adjustments and history', () => {
    it('adjusts one batch with a reason, never below zero, and keeps a running history', async () => {
      const batch = (await h.createBatch({ productId: amox, batchNumber: 'H1', quantity: 10, expiryDate: day(100) })).body.data.batch;
      const adjust = (body: Record<string, unknown>) => request(h.app).post(`/api/v1/batches/${batch.id}/adjustments`).set(h.headers).send({ date: TODAY, ...body });
      expect((await adjust({ adjustmentType: 'damaged', direction: 'decrease', quantity: 3 })).status).toBe(400); // no reason
      expect((await adjust({ adjustmentType: 'damaged', direction: 'increase', quantity: 3, reason: 'Broken' })).status).toBe(400);
      expect((await adjust({ adjustmentType: 'damaged', direction: 'decrease', quantity: 3, reason: 'Dropped carton' })).status).toBe(201);
      const tooMany = await adjust({ adjustmentType: 'lost', direction: 'decrease', quantity: 8, reason: 'Missing' });
      expect(tooMany.status).toBe(409);
      expect(tooMany.body.code).toBe('INSUFFICIENT_STOCK');
      expect((await adjust({ adjustmentType: 'correction', direction: 'increase', quantity: 1, reason: 'Recount' })).status).toBe(201);

      const history = (await h.get(`/${batch.id}/movements`)).body.data;
      expect(history.items.map((entry: { change: number; balance: number }) => [entry.change, entry.balance])).toEqual([[10, 10], [-3, 7], [1, 8]]);
      expect(history.totals).toEqual({ received: 10, addedByAdjustment: 1, removed: 3, ledgerBalance: 8, reconciles: true });
      expect(await h.consistent()).toBe(true);
    });

    it('never deletes batch history: no delete route, and the database refuses it', async () => {
      const batch = (await h.createBatch({ productId: amox, batchNumber: 'D1', quantity: 2, expiryDate: day(100) })).body.data.batch;
      expect((await request(h.app).delete(`/api/v1/batches/${batch.id}`).set(h.headers)).status).toBe(404);
      await expect(h.prisma.productBatch.delete({ where: { id: batch.id } })).rejects.toThrow();
      expect(await h.prisma.productBatch.count({ where: { id: batch.id } })).toBe(1);
    });

    it('needs a signed-in owner for every batch route', async () => {
      for (const path of ['/', '/summary', '/expiry', '/expired', '/expiring', '/settings', `/products/${amox}`]) {
        expect((await request(h.app).get(`/api/v1/batches${path}`).set(clientHeaders)).status, path).toBe(401);
      }
      expect((await request(h.app).post('/api/v1/batches/allocate').set(clientHeaders).send({ productId: amox, quantity: 1 })).status).toBe(401);
    });
  });

  describe('FEFO allocation', () => {
    let ids: Record<string, string>;
    beforeEach(async () => {
      ids = {};
      for (const [label, offset, qty] of [['late', 300, 10], ['soon', 15, 3], ['mid', 60, 4]] as const) {
        ids[label] = (await h.createBatch({ productId: amox, batchNumber: label, quantity: qty, expiryDate: day(offset) })).body.data.batch.id;
      }
    });

    it('plans across batches earliest expiry first without changing stock, and refuses a shortfall', async () => {
      const plan = await request(h.app).post('/api/v1/batches/allocate').set(h.headers).send({ productId: amox, quantity: 9 });
      expect(plan.status).toBe(200);
      expect(plan.body.data).toMatchObject({ requested: 9, available: 17, allocations: [{ batchNumber: 'SOON', quantity: 3 }, { batchNumber: 'MID', quantity: 4 }, { batchNumber: 'LATE', quantity: 2 }] });
      const short = await request(h.app).post('/api/v1/batches/allocate').set(h.headers).send({ productId: amox, quantity: 18 });
      expect(short.status).toBe(409);
      expect(short.body.code).toBe('INSUFFICIENT_STOCK');
      expect(await h.prisma.inventoryMovement.count({ where: { type: 'SALE' } })).toBe(0);
      const order = (await h.get(`/products/${amox}`)).body.data;
      expect(order.items.map((item: { batchNumber: string }) => item.batchNumber)).toEqual(['SOON', 'MID', 'LATE']);
      expect((await h.get(`/${ids.mid}`)).body.data.fefoPosition).toBe(2);
    });

    it('deducts in FEFO order with one movement per batch, and excludes expired stock', async () => {
      const soon = (await h.get(`/${ids.soon}`)).body.data.batch;
      await request(h.app).put(`/api/v1/batches/${ids.soon}`).set(h.headers).send({ version: soon.version, expiryDate: day(-1), reason: 'Recorded wrong' });
      const plan = await h.app.services.batches.deductFefo({ productId: amox, quantity: 6, reference: 'TEST-001' }, { actorId: h.ownerId });
      expect(plan.allocations.map((item) => [item.batchNumber, item.quantity])).toEqual([['MID', 4], ['LATE', 2]]);
      const remaining = Object.fromEntries((await h.prisma.productBatch.findMany()).map((row) => [row.batchNumber, row.quantityRemaining]));
      expect(remaining).toEqual({ SOON: 3, MID: 0, LATE: 8 });
      const sales = await h.prisma.inventoryMovement.findMany({ where: { type: 'SALE' }, orderBy: { newStock: 'desc' } });
      expect(sales.map((row) => [row.quantityOut, row.previousStock, row.newStock])).toEqual([[4, 17, 13], [2, 13, 11]]);
      expect(await h.consistent()).toBe(true);
      await expect(h.app.services.batches.deductFefo({ productId: amox, quantity: 9, reference: 'TEST-002' }, { actorId: h.ownerId })).rejects.toMatchObject({ code: 'INSUFFICIENT_STOCK' });
    });

    it('never allocates the same units twice under concurrent deductions', async () => {
      // 17 units; 25 parallel requests of 1 unit: exactly 17 succeed.
      const results = await Promise.allSettled(Array.from({ length: 25 }, (_, index) => h.app.services.batches.deductFefo({ productId: amox, quantity: 1, reference: `PAR-${index}` }, { actorId: h.ownerId })));
      const ok = results.filter((result) => result.status === 'fulfilled').length;
      expect(ok).toBe(17);
      for (const result of results) if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'INSUFFICIENT_STOCK' });
      const batches = await h.prisma.productBatch.findMany();
      expect(batches.every((row) => row.quantityRemaining === 0)).toBe(true);
      expect(await h.prisma.inventoryMovement.count({ where: { type: 'SALE' } })).toBe(17);
      // The product's running stock in the ledger is a gap-free chain 17 → 0.
      const chain = (await h.prisma.inventoryMovement.findMany({ where: { type: 'SALE' } })).map((row) => row.previousStock).sort((a, b) => b - a);
      expect(chain).toEqual(Array.from({ length: 17 }, (_, index) => 17 - index));
      expect(await h.consistent()).toBe(true);
    });

    it('handles competing multi-batch deductions without going negative', async () => {
      const results = await Promise.allSettled([9, 9, 9].map((quantity, index) => h.app.services.batches.deductFefo({ productId: amox, quantity, reference: `BIG-${index}` }, { actorId: h.ownerId })));
      expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
      const left = (await h.prisma.productBatch.findMany()).reduce((sum, row) => sum + row.quantityRemaining, 0);
      expect(left).toBe(8);
      expect(await h.consistent()).toBe(true);
    });
  });
});

describe.skipIf(!usable(urls.agro))('Batches API: Agro-Chemicals edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => { h = await harness(urls.agro, 'agro_chemicals'); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => { await h.wipeStock(); });

  const agro = (sku: string, overrides: Record<string, unknown>) => ({
    name: `Agro ${sku}`, sku, brand: 'Chemico', productType: 'Herbicide', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL',
    application: 'Weeds', packaging: { amount: '1', unit: 'L' }, costPrice: '60.00', sellingPrice: '85.00', unit: 'Bottle', reorderLevel: 2, trackBatches: true, trackExpiry: true, ...overrides,
  });

  it('tracks products without expiry dates, never marks them expired, and sells them oldest delivery first', async () => {
    const fertilizer = await h.product(agro('NPK-50', { productType: 'Fertilizer', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', unit: 'Bag', packaging: { amount: 50, unit: 'kg' }, trackExpiry: false }));
    const older = await request(h.app).post('/api/v1/inventory/receive').set(h.headers).send({ receivedDate: day(-30), lines: [{ productId: fertilizer, batchNumber: 'F-OLD', quantity: 5, unitCost: '300.00' }] });
    expect(older.status, JSON.stringify(older.body)).toBe(201);
    expect((await h.createBatch({ productId: fertilizer, batchNumber: 'F-NEW', quantity: 5, unitCost: '310.00' })).status).toBe(201);
    expect((await h.createBatch({ productId: fertilizer, batchNumber: 'F-X', quantity: 1, expiryDate: day(100) })).status).toBe(400); // doesn't track expiry

    const list = (await h.get(`/?productId=${fertilizer}`)).body.data;
    expect(list.items.map((item: { expiry: { state: string } }) => item.expiry.state)).toEqual(['no-expiry', 'no-expiry']);
    expect(list.items[0].product).toMatchObject({ productType: 'Fertilizer', packagingAmount: '50', packagingUnit: 'kg', genericName: null });
    const summary = (await h.get('/summary')).body.data;
    expect(summary.byState).toMatchObject({ expired: 0, 'no-expiry': 2 });
    expect((await h.get('/expired')).body.data.meta.total).toBe(0);

    const plan = (await request(h.app).post('/api/v1/batches/allocate').set(h.headers).send({ productId: fertilizer, quantity: 7 })).body.data;
    expect(plan.allocations.map((item: { batchNumber: string; quantity: number }) => [item.batchNumber, item.quantity])).toEqual([['F-OLD', 5], ['F-NEW', 2]]);
  });

  it('applies FEFO to dated agro-chemicals and blocks expired and recalled batches', async () => {
    const herbicide = await h.product(agro('WKL-1L', {}));
    const a = (await h.createBatch({ productId: herbicide, batchNumber: 'W1', quantity: 3, expiryDate: day(40) })).body.data.batch;
    await h.createBatch({ productId: herbicide, batchNumber: 'W2', quantity: 3, expiryDate: day(400) });
    const recalled = await request(h.app).put(`/api/v1/batches/${a.id}`).set(h.headers).send({ version: a.version, status: 'recalled', reason: 'Manufacturer recall notice 12/26' });
    expect(recalled.body.data.batch.unavailableReason).toBe('recalled');
    const short = await request(h.app).post('/api/v1/batches/allocate').set(h.headers).send({ productId: herbicide, quantity: 4 });
    expect(short.status).toBe(409);
    expect((await h.get('/summary')).body.data.restricted).toMatchObject({ batches: 1, units: 3 });
  });

  it('keeps the editions apart: a Drug Store installation is refused on this database', async () => {
    await h.product(agro('SEP-1', {}));
    const config = testConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: urls.agro });
    const logs = memoryLogger(config);
    const database = createDatabaseGateway(config, logs.logger);
    const wrong = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 } });
    const response = await request(wrong).get('/api/v1/batches').set(h.headers);
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('DATABASE_EDITION_MISMATCH');
    await database.disconnect();
    const own = (await h.get('/')).body.data;
    expect(own.items.every((item: { product: { productType: string | null } }) => item.product.productType !== null)).toBe(true);
  });
});
