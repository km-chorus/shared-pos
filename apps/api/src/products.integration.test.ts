import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * Product API against real MySQL databases, one per edition. They run only when TEST_DATABASE_URL (Drug
 * Store) and TEST_AGRO_DATABASE_URL (Agro-Chemicals) point at migrated throwaway databases whose names
 * contain "test". They delete those databases' products, batches, sessions, owners and audit rows.
 */
const urls = {
  drug: process.env.TEST_DATABASE_URL?.trim() ?? '',
  agro: process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '',
};
const usable = (url: string) => url.startsWith('mysql://') && /test/i.test(decodeURIComponent(new URL(url).pathname));
for (const url of Object.values(urls)) if (url && !usable(url)) throw new Error('Test database URLs must be mysql:// URLs whose database name contains "test".');

const OWNER = { username: 'products.owner', displayName: 'Products Owner', password: 'Owner-Pass-2026' };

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
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.businessSettings.deleteMany();
  };
  await clear();
  const config = testConfig({ BUSINESS_EDITION: edition, DATABASE_URL: url });
  const logs = memoryLogger(config);
  const database = createDatabaseGateway(config, logs.logger);
  const app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 } });
  const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send(OWNER);
  const headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
  return { prisma, app, headers, logs, clear, close: async () => { await clear(); await database.disconnect(); await prisma.$disconnect(); } };
}

const medicine = (overrides: Record<string, unknown> = {}) => ({
  name: 'Paracetamol 500mg Tablets', sku: 'PCM-500-T', barcode: '6001234500017', manufacturer: 'Ernest Chemists',
  genericName: 'Paracetamol', dosageForm: 'Tablet', dosageStrength: '500mg', packSize: '10 x 10', unitsPerPack: 100, prescriptionClass: 'otc',
  costPrice: '8.00', sellingPrice: '12.50', unit: 'Pack', reorderLevel: 20, minimumStockLevel: 5, trackBatches: true, trackExpiry: true,
  ...overrides,
});

describe.skipIf(!usable(urls.drug))('Product API: Drug Store edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => { h = await harness(urls.drug, 'drug_store'); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => {
    await h.prisma.auditLog.deleteMany({ where: { entityType: 'product' } });
    await h.prisma.productBatch.deleteMany();
    await h.prisma.product.deleteMany();
  });

  const api = () => request(h.app);
  const create = (body: Record<string, unknown>) => api().post('/api/v1/products').set(h.headers).send(body);

  it('creates a product for the signed-in owner and stores it exactly', async () => {
    const response = await create(medicine({ sku: ' pcm 500 t ' }));
    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ success: true, data: { sku: 'PCM-500-T', costPrice: '8.00', sellingPrice: '12.50', status: 'active', productType: null, packaging: null } });

    const stored = await h.prisma.product.findUniqueOrThrow({ where: { id: response.body.data.id } });
    expect(stored.sellingPrice.toFixed(2)).toBe('12.50');
    expect(stored).toMatchObject({ genericName: 'Paracetamol', dosageForm: 'Tablet', prescriptionClass: 'otc', status: 'ACTIVE', activeIngredient: null });
    // Creating a product never creates stock.
    expect(await h.prisma.productBatch.count()).toBe(0);
    expect(await h.prisma.inventoryMovement.count()).toBe(0);
    expect(await h.prisma.auditLog.count({ where: { action: 'product.create', entityId: stored.id } })).toBe(1);
  });

  it('rejects requests without a signed-in owner or without the client secret', async () => {
    expect((await api().get('/api/v1/products').set(clientHeaders)).status).toBe(401);
    expect((await api().post('/api/v1/products').set(clientHeaders).send(medicine())).status).toBe(401);
    expect((await api().get('/api/v1/products').set({ host: clientHeaders.host, authorization: h.headers.authorization })).status).toBe(401);
    expect((await api().get('/api/v1/products').set({ ...h.headers, authorization: 'Bearer ' + 'A'.repeat(43) })).status).toBe(401);
    expect(await h.prisma.product.count()).toBe(0);
  });

  it('rejects invalid product information with field errors', async () => {
    const response = await create(medicine({ name: '', sku: '!!', barcode: '12', costPrice: '-1', sellingPrice: '0', unit: 'Bag', trackBatches: false }));
    expect(response.status).toBe(400);
    const paths = (response.body.errors as { path: string }[]).map((error) => error.path);
    expect(paths).toEqual(expect.arrayContaining(['body.name', 'body.sku', 'body.barcode', 'body.costPrice', 'body.sellingPrice']));
    expect(await h.prisma.product.count()).toBe(0);
  });

  it('refuses protected and unknown fields (mass assignment)', async () => {
    for (const extra of [{ id: '00000000-0000-4000-8000-000000000000' }, { createdAt: '2020-01-01T00:00:00Z' }, { productType: 'Herbicide' }, { quantity: 50 }]) {
      expect((await create(medicine(extra))).status).toBe(400);
    }
    expect(await h.prisma.product.count()).toBe(0);
  });

  it('rejects duplicate SKUs (in any letter case) and duplicate barcodes', async () => {
    expect((await create(medicine())).status).toBe(201);
    const sku = await create(medicine({ sku: 'pcm-500-t', barcode: null }));
    expect(sku.status).toBe(409);
    expect(sku.body).toMatchObject({ code: 'DUPLICATE_SKU', errors: [{ path: 'body.sku' }] });
    const barcode = await create(medicine({ sku: 'PCM-500-B' }));
    expect(barcode.status).toBe(409);
    expect(barcode.body.code).toBe('DUPLICATE_BARCODE');
    expect(JSON.stringify(barcode.body)).not.toMatch(/P2002|products_|Unique constraint/);
  });

  it('enforces uniqueness in the database too', async () => {
    await create(medicine());
    await expect(h.prisma.product.create({ data: { name: 'Clash', sku: 'PCM-500-T', costPrice: '1', sellingPrice: '2', unit: 'Pack', reorderLevel: 1 } })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('allows any number of products without a barcode', async () => {
    expect((await create(medicine({ sku: 'NO-BAR-1', barcode: null }))).status).toBe(201);
    expect((await create(medicine({ sku: 'NO-BAR-2', barcode: '' }))).status).toBe(201);
    expect((await create(medicine({ sku: 'NO-BAR-3' , barcode: undefined }))).status).toBe(201);
    expect(await h.prisma.product.count({ where: { barcode: null } })).toBe(3);
  });

  it('retrieves a product, and answers 400 for a malformed id and 404 for an unknown one', async () => {
    const id = (await create(medicine())).body.data.id as string;
    const found = await api().get(`/api/v1/products/${id}`).set(h.headers);
    expect(found.status).toBe(200);
    expect(found.body.data).toMatchObject({ id, name: 'Paracetamol 500mg Tablets' });
    expect((await api().get('/api/v1/products/not-a-uuid').set(h.headers)).status).toBe(400);
    const missing = await api().get('/api/v1/products/00000000-0000-4000-8000-000000000000').set(h.headers);
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('PRODUCT_NOT_FOUND');
  });

  it('updates a product, validating the merged record and refusing stale copies', async () => {
    const created = (await create(medicine())).body.data;
    const patch = (body: Record<string, unknown>) => api().patch(`/api/v1/products/${created.id}`).set(h.headers).send(body);

    const saved = await patch({ sellingPrice: '13.00', expectedUpdatedAt: created.updatedAt });
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({ sellingPrice: '13.00', name: created.name, costPrice: '8.00' });

    const stale = await patch({ sellingPrice: '14.00', expectedUpdatedAt: created.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('PRODUCT_CHANGED');

    // One field at a time can't break a cross-field rule.
    const rule = await patch({ trackBatches: false });
    expect(rule.status).toBe(400);
    expect(rule.body.errors[0].path).toBe('body.trackBatches');

    for (const body of [{ status: 'inactive' }, { id: 'x' }, { createdAt: '2020-01-01T00:00:00Z' }, {}]) expect((await patch(body)).status).toBe(400);
    const audit = await h.prisma.auditLog.findFirstOrThrow({ where: { action: 'product.update', entityId: created.id } });
    expect(audit.details).toEqual({ fields: 'sellingPrice' });
  });

  it('refuses a duplicate SKU on update, and keeps batch tracking once batches exist', async () => {
    const first = (await create(medicine())).body.data;
    const second = (await create(medicine({ sku: 'AMX-250', barcode: null, name: 'Amoxicillin 250mg' }))).body.data;
    expect((await api().patch(`/api/v1/products/${second.id}`).set(h.headers).send({ sku: first.sku })).body.code).toBe('DUPLICATE_SKU');

    await h.prisma.productBatch.create({ data: { productId: first.id, batchNumber: 'B-1', quantityReceived: 10, quantityRemaining: 10, unitCost: '8.00', receivedAt: new Date('2026-11-01'), expiryDate: new Date('2028-01-01') } });
    const locked = await api().patch(`/api/v1/products/${first.id}`).set(h.headers).send({ trackBatches: false, trackExpiry: false });
    expect(locked.status).toBe(409);
    expect(locked.body.code).toBe('BATCH_TRACKING_LOCKED');
  });

  it('deactivates without touching stock, and inactive products are not offered for sale', async () => {
    const product = (await create(medicine())).body.data;
    await h.prisma.productBatch.create({ data: { productId: product.id, batchNumber: 'B-9', quantityReceived: 5, quantityRemaining: 5, unitCost: '8.00', receivedAt: new Date('2026-11-01') } });

    const sellable = () => api().get('/api/v1/products/sellable?search=paracetamol').set(h.headers);
    expect((await sellable()).body.data).toHaveLength(1);

    const off = await api().patch(`/api/v1/products/${product.id}/status`).set(h.headers).send({ status: 'inactive' });
    expect(off.status).toBe(200);
    expect(off.body.data.status).toBe('inactive');
    expect((await sellable()).body.data).toHaveLength(0);
    await expect(h.app.services.products.requireSellable(product.id)).rejects.toMatchObject({ status: 409, code: 'PRODUCT_INACTIVE' });
    expect(await h.prisma.productBatch.count({ where: { productId: product.id } })).toBe(1);

    const on = await api().patch(`/api/v1/products/${product.id}/status`).set(h.headers).send({ status: 'active' });
    expect(on.body.data.status).toBe('active');
    expect((await h.app.services.products.requireSellable(product.id)).id).toBe(product.id);
    expect((await api().patch(`/api/v1/products/${product.id}/status`).set(h.headers).send({ status: 'deleted' })).status).toBe(400);
  });

  it('does not expose deletion', async () => {
    const product = (await create(medicine())).body.data;
    expect((await api().delete(`/api/v1/products/${product.id}`).set(h.headers)).status).toBe(404);
    expect(await h.prisma.product.count({ where: { id: product.id } })).toBe(1);
  });

  describe('listing', () => {
    beforeEach(async () => {
      const rows = [
        medicine(),
        medicine({ name: 'Amoxicillin 250mg Capsules', sku: 'AMX-250-C', barcode: '6001234500024', genericName: 'Amoxicillin', dosageForm: 'Capsule', prescriptionClass: 'prescription-only', sellingPrice: '25.00' }),
        medicine({ name: 'Vitamin C 100%', sku: 'VIT-C-1000', barcode: null, genericName: 'Ascorbic acid', prescriptionClass: 'otc', sellingPrice: '5.00' }),
        medicine({ name: 'Cough Syrup 100ml', sku: 'CSY-100', barcode: '6001234500031', genericName: 'Guaifenesin', dosageForm: 'Syrup', unit: 'Bottle', prescriptionClass: 'pharmacy-only', sellingPrice: '18.00' }),
      ];
      for (const row of rows) expect((await create(row)).status).toBe(201);
      const syrup = await h.prisma.product.findUniqueOrThrow({ where: { sku: 'CSY-100' } });
      await api().patch(`/api/v1/products/${syrup.id}/status`).set(h.headers).send({ status: 'inactive' });
    });
    const list = (query: string) => api().get(`/api/v1/products?${query}`).set(h.headers);
    const names = (response: request.Response) => (response.body.data.items as { name: string }[]).map((item) => item.name);

    it('searches by name, SKU, barcode and generic name, case-insensitively', async () => {
      expect(names(await list('search=amoxi'))).toEqual(['Amoxicillin 250mg Capsules']);
      expect(names(await list('search=vit-c'))).toEqual(['Vitamin C 100%']);
      expect(names(await list('search=6001234500031'))).toEqual(['Cough Syrup 100ml']);
      expect(names(await list('search=GUAIFENESIN'))).toEqual(['Cough Syrup 100ml']);
    });

    it('matches % and _ literally', async () => {
      expect(names(await list('search=' + encodeURIComponent('%')))).toEqual(['Vitamin C 100%']);
      expect(names(await list('search=_'))).toEqual([]);
    });

    it('filters by status and classification, together with search', async () => {
      expect(names(await list('status=inactive'))).toEqual(['Cough Syrup 100ml']);
      expect((await list('status=active')).body.data.meta.total).toBe(3);
      expect(names(await list('classification=prescription-only'))).toEqual(['Amoxicillin 250mg Capsules']);
      expect(names(await list('classification=otc&search=vitamin'))).toEqual(['Vitamin C 100%']);
      expect((await list('productType=Herbicide')).status).toBe(400);
      expect((await list('status=deleted')).status).toBe(400);
    });

    it('sorts by the supported fields', async () => {
      expect(names(await list('sort=sellingPrice&direction=desc'))[0]).toBe('Amoxicillin 250mg Capsules');
      expect(names(await list('sort=name'))).toEqual(['Amoxicillin 250mg Capsules', 'Cough Syrup 100ml', 'Paracetamol 500mg Tablets', 'Vitamin C 100%']);
      expect((await list('sort=costPrice')).status).toBe(400);
    });

    it('paginates with metadata and bounded page sizes', async () => {
      const first = await list('pageSize=3&page=1');
      expect(first.body.data.meta).toEqual({ page: 1, pageSize: 3, total: 4, totalPages: 2 });
      expect(first.body.data.counts).toEqual({ all: 4, active: 3, inactive: 1 });
      const second = await list('pageSize=3&page=2');
      expect(second.body.data.items).toHaveLength(1);
      expect(new Set([...names(first), ...names(second)]).size).toBe(4);
      expect((await list('pageSize=101')).status).toBe(400);
      expect((await list('page=0')).status).toBe(400);
      expect((await list('unexpected=1')).status).toBe(400);
    });
  });
});

const herbicide = (overrides: Record<string, unknown> = {}) => ({
  name: 'Weedkill 480 SL', sku: 'WKL-480-1L', barcode: '6009876500012', brand: 'Weedkill', manufacturer: 'Chemico Ghana',
  productType: 'Herbicide', activeIngredient: 'Glyphosate', concentration: '480 g/L', formulation: 'SL', application: 'Broadleaf weeds',
  packaging: { amount: '1', unit: 'L' }, costPrice: '60.00', sellingPrice: '85.00', unit: 'Bottle', reorderLevel: 10, trackBatches: true, trackExpiry: true,
  ...overrides,
});

describe.skipIf(!usable(urls.agro))('Product API: Agro-Chemicals edition', () => {
  let h: Awaited<ReturnType<typeof harness>>;
  beforeAll(async () => { h = await harness(urls.agro, 'agro_chemicals'); });
  afterAll(async () => { await h.close(); });
  beforeEach(async () => { await h.prisma.product.deleteMany(); });
  const create = (body: Record<string, unknown>) => request(h.app).post('/api/v1/products').set(h.headers).send(body);

  it('stores agricultural fields and the package size, and no Drug Store fields', async () => {
    const response = await create(herbicide());
    expect(response.status).toBe(201);
    expect(response.body.data).toMatchObject({ productType: 'Herbicide', activeIngredient: 'Glyphosate', formulation: 'SL', packaging: { amount: '1', unit: 'L' }, genericName: null, prescriptionClass: null });
    const stored = await h.prisma.product.findUniqueOrThrow({ where: { id: response.body.data.id } });
    expect(stored.packagingAmount?.toFixed(3)).toBe('1.000');
  });

  it('applies type-specific rules and drops fields a type does not use', async () => {
    const missing = await create(herbicide({ activeIngredient: '', formulation: null }));
    expect((missing.body.errors as { path: string }[]).map((error) => error.path)).toEqual(expect.arrayContaining(['body.activeIngredient', 'body.formulation']));

    const fertilizer = await create(herbicide({ sku: 'NPK-151515-50', barcode: null, productType: 'Fertilizer', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', unit: 'Bag', packaging: { amount: 50, unit: 'kg' }, trackExpiry: false }));
    expect(fertilizer.status).toBe(201);
    expect(fertilizer.body.data).toMatchObject({ activeIngredient: null, concentration: null, nutrientGrade: 'NPK 15-15-15', formulation: 'Granular' });

    const seed = await create(herbicide({ sku: 'MZ-OBA-2KG', barcode: null, productType: 'Seed', activeIngredient: null, concentration: null, formulation: null, application: '', unit: 'Packet', packaging: { amount: 2, unit: 'kg' } }));
    expect(seed.status).toBe(400);
    expect(seed.body.errors[0].path).toBe('body.application');
    expect((await create(herbicide({ sku: 'X-1', barcode: null, dosageForm: 'Tablet' }))).status).toBe(400);
  });

  it('filters by product type, and refuses the Drug Store classification filter', async () => {
    await create(herbicide());
    await create(herbicide({ sku: 'NPK-151515-50', barcode: null, productType: 'Fertilizer', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', unit: 'Bag', packaging: { amount: 50, unit: 'kg' } }));
    const fertilizers = await request(h.app).get('/api/v1/products?productType=Fertilizer').set(h.headers);
    expect((fertilizers.body.data.items as { sku: string }[]).map((item) => item.sku)).toEqual(['NPK-151515-50']);
    expect((await request(h.app).get('/api/v1/products?classification=otc').set(h.headers)).status).toBe(400);
  });

  it('re-validates the merged record when the type changes', async () => {
    const product = (await create(herbicide())).body.data;
    const toSeed = await request(h.app).patch(`/api/v1/products/${product.id}`).set(h.headers).send({ productType: 'Seed', application: 'Maize, Obatanpa', unit: 'Packet' });
    expect(toSeed.status).toBe(200);
    expect(toSeed.body.data).toMatchObject({ productType: 'Seed', activeIngredient: null, concentration: null, formulation: null });
  });

  it('keeps product text out of the logs', async () => {
    await create(herbicide({ description: 'Secret supplier note 123' }));
    expect(h.logs.text()).toContain('Product created');
    expect(h.logs.text()).not.toContain('Secret supplier note 123');
  });
});
