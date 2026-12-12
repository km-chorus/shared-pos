import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { InventoryService } from './modules/inventory/inventory.service.js';
import { silentLogger, isTestDatabaseUrl } from './test/helpers.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * Inventory against a real MySQL database. Runs when TEST_DATABASE_URL points at a migrated throwaway
 * database whose name contains "test"; it deletes that database's stock, products, owners and audit rows.
 */
const url = process.env.TEST_DATABASE_URL?.trim() ?? '';
const usable = isTestDatabaseUrl(url);

// Fixed "today" so date rules are predictable: 2026-11-18, midday UTC.
const NOW = new Date('2026-11-18T12:00:00.000Z');
const TODAY = '2026-11-18';

describe.skipIf(!usable)('Inventory API (Drug Store database)', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let headers: Record<string, string>;
  let logs: ReturnType<typeof memoryLogger>;
  let database: ReturnType<typeof createDatabaseGateway>;

  const wipeStock = async () => {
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

  beforeAll(async () => {
    prisma = createDatabaseClient(url);
    await wipeStock();
    await prisma.auditLog.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.businessSettings.deleteMany();
    const config = testConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: url });
    logs = memoryLogger(config);
    database = createDatabaseGateway(config, logs.logger);
    app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 }, now: () => NOW });
    const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'stock.owner', displayName: 'Stock Owner', password: 'Owner-Pass-2026' });
    headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
  });
  afterAll(async () => {
    await wipeStock();
    await prisma.auditLog.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.businessSettings.deleteMany();
    await database.disconnect();
    await prisma.$disconnect();
  });

  let paracetamol: string; // tracks batches and expiry
  let bandage: string; // tracks neither
  let inactive: string;

  const product = async (body: Record<string, unknown>) => {
    const response = await request(app).post('/api/v1/products').set(headers).send({ costPrice: '8.00', sellingPrice: '12.50', unit: 'Pack', reorderLevel: 10, ...body });
    expect(response.status).toBe(201);
    return response.body.data.id as string;
  };

  beforeEach(async () => {
    await wipeStock();
    paracetamol = await product({ name: 'Paracetamol 500mg', sku: 'PCM-500', trackBatches: true, trackExpiry: true });
    bandage = await product({ name: 'Crepe Bandage', sku: 'CRB-10', trackBatches: false, trackExpiry: false, reorderLevel: 5 });
    inactive = await product({ name: 'Old Syrup', sku: 'OLD-1', trackBatches: false, trackExpiry: false, status: 'inactive' });
  });

  const api = () => request(app);
  const receive = (lines: Record<string, unknown>[], extra: Record<string, unknown> = {}) =>
    api().post('/api/v1/inventory/receive').set(headers).send({ receivedDate: TODAY, supplierName: 'Ernest Chemists', invoiceReference: 'INV-77', notes: 'Morning delivery', lines, ...extra });
  const adjust = (body: Record<string, unknown>) =>
    api().post('/api/v1/inventory/adjustments').set(headers).send({ adjustmentType: 'correction', reason: 'Physical count', date: TODAY, ...body });
  const stockOf = async (productId: string) => (await api().get(`/api/v1/inventory/products/${productId}`).set(headers)).body.data;
  const consistent = async () => (await api().get('/api/v1/inventory/reconciliation').set(headers)).body.data;

  describe('receiving', () => {
    it('receives stock, records the movement and keeps the delivery cost', async () => {
      const response = await receive([{ productId: paracetamol, quantity: 100, unitCost: '7.50', batchNumber: 'pcm-a1', expiryDate: '2028-06-30', manufactureDate: '2026-06-01' }]);
      expect(response.status).toBe(201);
      expect(response.body.data.reference).toBe('GRN-0001');
      expect(response.body.data.movements[0]).toMatchObject({
        type: 'STOCK_RECEIVED', quantityIn: 100, quantityOut: 0, previousStock: 0, newStock: 100, unitCost: '7.50',
        supplierName: 'Ernest Chemists', invoiceReference: 'INV-77', reason: 'Morning delivery', actor: { displayName: 'Stock Owner' },
        batch: { batchNumber: 'PCM-A1', expiryDate: '2028-06-30' },
      });
      const stock = await stockOf(paracetamol);
      expect(stock.stock).toMatchObject({ onHand: 100, available: 100, lowStock: false, outOfStock: false, value: '750.00' });
      expect(stock.ledgerBalance).toBe(100);
      // The product's own prices are never changed by receiving.
      expect((await prisma.product.findUniqueOrThrow({ where: { id: paracetamol } })).costPrice.toFixed(2)).toBe('8.00');
      expect(await prisma.auditLog.count({ where: { action: 'inventory.receive', entityId: 'GRN-0001' } })).toBe(1);
    });

    it('adds a second delivery of the same batch, averaging its cost and keeping both costs in history', async () => {
      await receive([{ productId: paracetamol, quantity: 100, unitCost: '7.00', batchNumber: 'A1', expiryDate: '2028-06-30' }]);
      const second = await receive([{ productId: paracetamol, quantity: 50, unitCost: '8.50', batchNumber: 'A1', expiryDate: '2028-06-30' }]);
      expect(second.body.data.movements[0]).toMatchObject({ previousStock: 100, newStock: 150, unitCost: '8.50' });
      expect(second.body.data.batches[0]).toMatchObject({ quantityRemaining: 150, quantityReceived: 150, unitCost: '7.50', receiptReference: 'GRN-0001' });
      expect(await prisma.productBatch.count({ where: { productId: paracetamol } })).toBe(1);
    });

    it('rejects unknown and inactive products, bad quantities and missing batch details', async () => {
      const unknown = await receive([{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1, unitCost: '1' }]);
      expect(unknown.status).toBe(400);
      expect(unknown.body.errors[0]).toMatchObject({ path: 'body.lines.0.productId' });
      const off = await receive([{ productId: inactive, quantity: 1, unitCost: '1' }]);
      expect(off.body.errors[0].message).toMatch(/inactive/);
      for (const quantity of [0, -5, 1.5, 'ten']) expect((await receive([{ productId: bandage, quantity, unitCost: '1' }])).status).toBe(400);
      expect((await receive([{ productId: bandage, quantity: 1, unitCost: '-1' }])).status).toBe(400);
      const details = await receive([{ productId: paracetamol, quantity: 5, unitCost: '1' }]);
      expect(details.body.errors.map((error: { path: string }) => error.path)).toEqual(['body.lines.0.batchNumber', 'body.lines.0.expiryDate']);
      expect((await receive([{ productId: paracetamol, quantity: 5, unitCost: '1', batchNumber: 'X', expiryDate: '2026-11-01' }])).body.errors[0].message).toMatch(/Expired/);
      expect((await receive([{ productId: bandage, quantity: 1, unitCost: '1' }], { receivedDate: '2026-12-01' })).body.errors[0].path).toBe('body.receivedDate');
      expect((await receive([{ productId: bandage, quantity: 1, unitCost: '1', stockLevel: 500 }])).status).toBe(400);
      expect(await prisma.inventoryMovement.count()).toBe(0);
      expect(await prisma.productBatch.count()).toBe(0);
    });

    it('refuses a known batch number with a different expiry', async () => {
      await receive([{ productId: paracetamol, quantity: 10, unitCost: '1', batchNumber: 'A1', expiryDate: '2028-06-30' }]);
      const clash = await receive([{ productId: paracetamol, quantity: 10, unitCost: '1', batchNumber: 'A1', expiryDate: '2029-01-31' }]);
      expect(clash.status).toBe(400);
      expect(clash.body.errors[0].message).toMatch(/already recorded with expiry 2028-06-30/);
    });

    it('leaves nothing behind when a delivery fails part-way', async () => {
      await receive([{ productId: bandage, quantity: 20, unitCost: '2' }]);
      // The same service on the same database, except that the second movement insert of a transaction fails,
      // as a lost connection or a full disk would. Everything the transaction wrote must be rolled back.
      const failing = new InventoryService({
        logger: silentLogger,
        now: () => NOW,
        database: async () => new Proxy(prisma, {
          get(target, property, receiver) {
            if (property !== '$transaction') return Reflect.get(target, property, receiver);
            return (work: (tx: unknown) => Promise<unknown>, options: unknown) => target.$transaction(async (tx) => {
              let inserts = 0;
              const movements = new Proxy(tx.inventoryMovement, { get: (model, key, r) => (key === 'create' ? async (args: never) => { inserts += 1; if (inserts === 2) throw new Error('simulated failure'); return model.create(args); } : Reflect.get(model, key, r)) });
              return work(new Proxy(tx, { get: (client, key, r) => (key === 'inventoryMovement' ? movements : Reflect.get(client, key, r)) }));
            }, options as never);
          },
        }) as PrismaClient,
      });
      const owner = await prisma.user.findFirstOrThrow();
      await expect(failing.receive({ receivedDate: TODAY, supplierName: null, invoiceReference: null, notes: null, lines: [
        { productId: bandage, quantity: 5, unitCost: '2.00', batchNumber: null, manufactureDate: null, expiryDate: null, sellingPrice: null },
        { productId: paracetamol, quantity: 9, unitCost: '1.00', batchNumber: 'B9', manufactureDate: null, expiryDate: '2028-01-01', sellingPrice: null },
      ] }, { actorId: owner.id })).rejects.toThrow('simulated failure');
      expect((await stockOf(bandage)).stock.onHand).toBe(20);
      expect(await prisma.productBatch.count({ where: { productId: paracetamol } })).toBe(0);
      expect(await prisma.inventoryMovement.count()).toBe(1);
      // The reference number was not used up either: the next delivery is GRN-0002.
      expect((await receive([{ productId: bandage, quantity: 1, unitCost: '2' }])).body.data.reference).toBe('GRN-0002');
      expect((await consistent()).consistent).toBe(true);
    });
  });

  describe('adjustments', () => {
    beforeEach(async () => {
      await receive([{ productId: bandage, quantity: 100, unitCost: '2.00' }]);
    });

    it('decreases by an explicit quantity: recorded 100, counted 94', async () => {
      const response = await adjust({ productId: bandage, direction: 'decrease', quantity: 6, adjustmentType: 'lost', reason: 'Count found 94' });
      expect(response.status).toBe(201);
      expect(response.body.data.movement).toMatchObject({ type: 'STOCK_ADJUSTMENT_DECREASE', adjustmentType: 'lost', quantityOut: 6, previousStock: 100, newStock: 94, reason: 'Count found 94' });
      expect((await stockOf(bandage)).stock.onHand).toBe(94);
    });

    it('increases, and keeps every adjustment in history', async () => {
      await adjust({ productId: bandage, direction: 'decrease', quantity: 6, adjustmentType: 'damaged', reason: 'Water damage' });
      const up = await adjust({ productId: bandage, direction: 'increase', quantity: 3, adjustmentType: 'returned', reason: 'Customer return' });
      expect(up.body.data.movement).toMatchObject({ type: 'STOCK_ADJUSTMENT_INCREASE', previousStock: 94, newStock: 97 });
      const history = await api().get(`/api/v1/inventory/movements?productId=${bandage}&direction=asc`).set(headers);
      expect(history.body.data.items.map((item: { newStock: number }) => item.newStock)).toEqual([100, 94, 97]);
      // A batch may now hold more than it was received with (the old rule refused this).
      await adjust({ productId: bandage, direction: 'increase', quantity: 50, adjustmentType: 'correction', reason: 'Found a second box' });
      expect((await stockOf(bandage)).stock.onHand).toBe(147);
    });

    it('requires a reason and an allowed direction, and refuses negative stock', async () => {
      expect((await adjust({ productId: bandage, direction: 'decrease', quantity: 1, reason: '' })).body.errors[0].path).toBe('body.reason');
      expect((await adjust({ productId: bandage, direction: 'decrease', quantity: 1, reason: undefined })).status).toBe(400);
      expect((await adjust({ productId: bandage, direction: 'increase', quantity: 1, adjustmentType: 'damaged' })).body.errors[0].path).toBe('body.direction');
      const tooMany = await adjust({ productId: bandage, direction: 'decrease', quantity: 101 });
      expect(tooMany.status).toBe(409);
      expect(tooMany.body).toMatchObject({ code: 'INSUFFICIENT_STOCK', errors: [{ path: 'body.quantity', message: 'Only 100 available to remove.' }] });
      expect((await stockOf(bandage)).stock.onHand).toBe(100);
    });

    it('rejects invalid targets and client-chosen balances', async () => {
      expect((await adjust({ productId: 'not-a-uuid', direction: 'increase', quantity: 1 })).status).toBe(400);
      expect((await adjust({ productId: '00000000-0000-4000-8000-000000000000', direction: 'increase', quantity: 1 })).status).toBe(404);
      expect((await adjust({ productId: inactive, direction: 'increase', quantity: 1 })).body.code).toBe('PRODUCT_INACTIVE');
      expect((await adjust({ productId: paracetamol, direction: 'increase', quantity: 1 })).body.errors[0].path).toBe('body.batchId');
      expect((await adjust({ productId: bandage, direction: 'increase', quantity: 1, newStock: 500 })).status).toBe(400);
      expect((await adjust({ productId: bandage, direction: 'increase', quantity: 1, date: '2026-12-25' })).body.errors[0].path).toBe('body.date');
      expect((await adjust({ productId: paracetamol, direction: 'decrease', quantity: 1, batchId: '00000000-0000-4000-8000-000000000000' })).body.errors[0].path).toBe('body.batchId');
    });

    it('adjusts a specific batch of a batch-tracked product', async () => {
      const received = await receive([{ productId: paracetamol, quantity: 30, unitCost: '1', batchNumber: 'B1', expiryDate: '2028-01-31' }, { productId: paracetamol === bandage ? '' : paracetamol, quantity: 20, unitCost: '1', batchNumber: 'B2', expiryDate: '2028-03-31' }]);
      const b2 = received.body.data.batches.find((batch: { batchNumber: string }) => batch.batchNumber === 'B2').id;
      const response = await adjust({ productId: paracetamol, batchId: b2, direction: 'decrease', quantity: 5, adjustmentType: 'damaged', reason: 'Crushed boxes' });
      expect(response.body.data.movement).toMatchObject({ previousStock: 50, newStock: 45, batch: { batchNumber: 'B2' } });
      expect(response.body.data.batch.quantityRemaining).toBe(15);
    });
  });

  describe('overview, low stock, out of stock and history', () => {
    beforeEach(async () => {
      // Paracetamol: 7 available (reorder 10) → low. Bandage: none → out. Gauze: 50 (reorder 10) → fine.
      const gauze = await product({ name: 'Gauze Swabs', sku: 'GZE-1', trackBatches: false, trackExpiry: false });
      await receive([
        { productId: paracetamol, quantity: 7, unitCost: '1.00', batchNumber: 'P1', expiryDate: '2028-01-31' },
        { productId: gauze, quantity: 50, unitCost: '0.50' },
      ]);
      await receive([{ productId: bandage, quantity: 4, unitCost: '2.00' }], { supplierName: 'Kama Pharma' });
      await adjust({ productId: bandage, direction: 'decrease', quantity: 4, adjustmentType: 'damaged', reason: 'Flood' });
    });
    const list = (path: string) => api().get(`/api/v1/inventory${path}`).set(headers);
    const names = (response: request.Response) => (response.body.data.items as { name: string }[]).map((item) => item.name);

    it('reports stock per product and a catalogue summary', async () => {
      const overview = await list('');
      expect(overview.body.data.items).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Paracetamol 500mg', available: 7, lowStock: true, outOfStock: false }),
        expect.objectContaining({ name: 'Crepe Bandage', available: 0, lowStock: false, outOfStock: true }),
        expect.objectContaining({ name: 'Gauze Swabs', available: 50, lowStock: false, outOfStock: false, value: '25.00' }),
      ]));
      expect(overview.body.data.summary).toEqual({ activeProducts: 3, withStock: 2, lowStock: 1, outOfStock: 1, value: '32.00' });
      expect(names(overview)).not.toContain('Old Syrup');
    });

    it('lists low-stock and out-of-stock products separately', async () => {
      expect(names(await list('/low-stock'))).toEqual(['Paracetamol 500mg']);
      expect(names(await list('/out-of-stock'))).toEqual(['Crepe Bandage']);
      expect(names(await list('?stock=in-stock&sort=available&direction=desc'))).toEqual(['Gauze Swabs', 'Paracetamol 500mg']);
    });

    it('counts expired stock as held but not available', async () => {
      await prisma.productBatch.updateMany({ where: { batchNumber: 'P1' }, data: { expiryDate: new Date('2026-11-01') } });
      const stock = (await stockOf(paracetamol)).stock;
      expect(stock).toMatchObject({ onHand: 7, available: 0, expired: 7, outOfStock: true, lowStock: false });
    });

    it('searches, filters, sorts and pages the movement history', async () => {
      const all = await list('/movements?pageSize=2');
      expect(all.body.data.meta).toEqual({ page: 1, pageSize: 2, total: 4, totalPages: 2 });
      expect(all.body.data.items[0].reference).toMatch(/^ADJ-/);
      expect((await list('/movements?search=kama')).body.data.items.map((item: { reference: string }) => item.reference)).toEqual(['GRN-0002']);
      expect((await list('/movements?search=Gauze')).body.data.total ?? (await list('/movements?search=Gauze')).body.data.meta.total).toBe(1);
      expect((await list('/movements?type=STOCK_ADJUSTMENT_DECREASE')).body.data.items.map((item: { reason: string }) => item.reason)).toEqual(['Flood']);
      expect((await list(`/movements?productId=${bandage}&direction=asc`)).body.data.items.map((item: { newStock: number }) => item.newStock)).toEqual([4, 0]);
      expect((await list('/movements?from=2026-11-19')).body.data.meta.total).toBe(0);
      expect((await list('/movements?from=2026-11-18&to=2026-11-18')).body.data.meta.total).toBe(4);
      expect((await list('/movements?from=2026-11-19&to=2026-11-18')).status).toBe(400);
      expect((await list('/movements?type=DELETED')).status).toBe(400);
      expect((await list('/movements?pageSize=1000')).status).toBe(400);
    });

    it('returns one movement, and exposes no way to change or delete history', async () => {
      const [first] = (await list('/movements?direction=asc&pageSize=1')).body.data.items;
      const found = await list(`/movements/${first.id}`);
      expect(found.body.data).toMatchObject({ id: first.id, type: 'STOCK_RECEIVED' });
      expect((await list('/movements/00000000-0000-4000-8000-000000000000')).status).toBe(404);
      expect((await api().delete(`/api/v1/inventory/movements/${first.id}`).set(headers)).status).toBe(404);
      expect((await api().patch(`/api/v1/inventory/movements/${first.id}`).set(headers).send({ quantityIn: 1 })).status).toBe(404);
      expect((await api().put(`/api/v1/inventory/movements/${first.id}`).set(headers).send({})).status).toBe(404);
      expect(await prisma.inventoryMovement.count()).toBe(4);
    });

    it('keeps history after a product is deactivated', async () => {
      await api().patch(`/api/v1/products/${bandage}/status`).set(headers).send({ status: 'inactive' });
      expect((await list(`/movements?productId=${bandage}`)).body.data.meta.total).toBe(2);
      expect((await adjust({ productId: bandage, direction: 'increase', quantity: 1 })).body.code).toBe('PRODUCT_INACTIVE');
    });

    it('keeps stock records and movement history in agreement', async () => {
      expect(await consistent()).toEqual({ consistent: true, mismatches: [] });
    });
  });

  describe('concurrency', () => {
    it('serialises parallel decreases: no lost update, no negative stock', async () => {
      await receive([{ productId: bandage, quantity: 10, unitCost: '1' }]);
      const results = await Promise.all(Array.from({ length: 16 }, () => adjust({ productId: bandage, direction: 'decrease', quantity: 1, adjustmentType: 'lost', reason: 'Parallel count' })));
      const statuses = results.map((result) => result.status).sort();
      expect(statuses.filter((status) => status === 201)).toHaveLength(10);
      expect(statuses.filter((status) => status === 409)).toHaveLength(6);
      expect((await stockOf(bandage)).stock.onHand).toBe(0);
      const history = (await api().get(`/api/v1/inventory/movements?productId=${bandage}&direction=asc&pageSize=100`).set(headers)).body.data.items as { previousStock: number; newStock: number }[];
      expect(history).toHaveLength(11);
      // Each movement starts where the previous one ended: a gap-free chain 10 → 9 → … → 0.
      for (let index = 1; index < history.length; index += 1) expect(history[index]!.previousStock).toBe(history[index - 1]!.newStock);
      expect((await consistent()).consistent).toBe(true);
    });

    it('serialises parallel deliveries with unique references', async () => {
      const results = await Promise.all(Array.from({ length: 12 }, () => receive([{ productId: bandage, quantity: 2, unitCost: '1' }])));
      expect(results.every((result) => result.status === 201)).toBe(true);
      const references = new Set(results.map((result) => result.body.data.reference));
      expect(references.size).toBe(12);
      expect((await stockOf(bandage)).stock.onHand).toBe(24);
      const balances = results.map((result) => result.body.data.movements[0].newStock).sort((a: number, b: number) => a - b);
      expect(balances).toEqual(Array.from({ length: 12 }, (_value, index) => (index + 1) * 2));
      expect((await consistent()).consistent).toBe(true);
    });
  });

  it('lists batches with units left apart from used-up ones (newest first), so stock on the shelf is never cut off', async () => {
    await receive([{ productId: paracetamol, quantity: 10, unitCost: '7.00', batchNumber: 'OLD', expiryDate: '2028-01-31' }]);
    await receive([{ productId: paracetamol, quantity: 20, unitCost: '7.00', batchNumber: 'NEW', expiryDate: '2028-06-30' }]);
    await receive([{ productId: bandage, quantity: 5, unitCost: '2.00' }]);
    // The OLD batch is used up.
    const old = (await stockOf(paracetamol)).batches.find((batch: { batchNumber: string }) => batch.batchNumber === 'OLD');
    expect((await adjust({ productId: paracetamol, batchId: old.id, direction: 'decrease', quantity: 10, adjustmentType: 'damaged', reason: 'Water damage' })).status).toBe(201);
    const list = async (query: string) => (await api().get(`/api/v1/inventory/batches?${query}`).set(headers)).body.data;
    const inStock = await list('stock=in-stock&pageSize=500');
    expect(inStock.meta.total).toBe(2);
    expect(inStock.items.every((batch: { quantityRemaining: number }) => batch.quantityRemaining > 0)).toBe(true);
    const usedUp = await list('stock=used-up&pageSize=500');
    expect(usedUp.items.map((batch: { batchNumber: string }) => batch.batchNumber)).toEqual(['OLD']);
    expect((await list('pageSize=500')).meta.total).toBe(3);
    expect((await api().get('/api/v1/inventory/batches?stock=all').set(headers)).status).toBe(400);
  });

  it('requires a signed-in owner for every inventory route', async () => {
    for (const [method, path] of [['get', '/api/v1/inventory'], ['get', '/api/v1/inventory/movements'], ['get', '/api/v1/inventory/low-stock'], ['post', '/api/v1/inventory/receive'], ['post', '/api/v1/inventory/adjustments']] as const) {
      expect((await api()[method](path).set(clientHeaders).send({})).status).toBe(401);
    }
  });
});
