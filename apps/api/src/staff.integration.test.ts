import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/**
 * Staff accounts: the owner and the attendants. An attendant sells and sees stock levels and their own sales,
 * never what things cost, and nothing the owner keeps (products, stock changes, reports, settings, backups, staff).
 */
const url = process.env.TEST_SUPER_DATABASE_URL!;
const OWNER = { username: 'shop.owner', displayName: 'Shop Owner', password: 'Owner-Pass-2026' };

describe('staff accounts', () => {
  let prisma: PrismaClient;
  let app: ReturnType<typeof createApp>;
  let database: ReturnType<typeof createDatabaseGateway>;
  let owner: Record<string, string>;
  let productId: string;
  let attendantId: string;
  const api = () => request(app);
  const signIn = async (username: string, password: string) => {
    const response = await api().post('/api/v1/auth/login').set(clientHeaders).send({ username, password });
    return { status: response.status, body: response.body, headers: { ...clientHeaders, authorization: `Bearer ${response.body.data?.session?.token as string}` } };
  };
  const sell = (headers: Record<string, string>, quantity = 1) => api().post('/api/v1/sales').set(headers).send({
    clientRequestId: randomUUID(), lines: [{ productId, quantity }], expectedTotal: (6 * quantity).toFixed(2), payment: { method: 'cash', amountReceived: (6 * quantity).toFixed(2) },
  });

  beforeAll(async () => {
    prisma = createDatabaseClient(url);
    const config = testConfig({ BUSINESS_EDITION: 'supermarket', DATABASE_URL: url });
    database = createDatabaseGateway(config, memoryLogger(config).logger);
    app = createApp({ config, logger: memoryLogger(config).logger, database, passwordAttempts: { windowMs: 60_000, max: 1000 } });
    const setup = await api().post('/api/v1/auth/setup').set(clientHeaders).send(OWNER);
    owner = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
    const product = await api().post('/api/v1/products').set(owner).send({ name: 'Soda 330ml', sku: 'SODA-1', barcode: '5449000000996', costPrice: '4.20', sellingPrice: '6.00', unit: 'Can', reorderLevel: 5, trackBatches: false, trackExpiry: false });
    productId = product.body.data.id;
    expect((await api().post('/api/v1/inventory/receive').set(owner).send({ receivedDate: new Date().toISOString().slice(0, 10), lines: [{ productId, quantity: 50, unitCost: '4.20' }] })).status).toBe(201);
  });
  afterAll(async () => { await database.disconnect(); await prisma.$disconnect(); });

  it('the owner creates an attendant, who must choose their own password before anything else', async () => {
    const created = await api().post('/api/v1/staff').set(owner).send({ username: 'Kofi.Till', displayName: 'Kofi Mensah', password: 'First-Pass-2026' });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body.data).toMatchObject({ username: 'kofi.till', displayName: 'Kofi Mensah', role: 'attendant', status: 'active', mustChangePassword: true });
    expect(JSON.stringify(created.body)).not.toMatch(/First-Pass|passwordHash|scrypt/);
    attendantId = created.body.data.id;
    // The same username in another case is the same username.
    expect((await api().post('/api/v1/staff').set(owner).send({ username: 'KOFI.TILL', displayName: 'Other', password: 'Other-Pass-2026' })).body.code).toBe('USERNAME_TAKEN');

    const first = await signIn('kofi.till', 'First-Pass-2026');
    expect(first.status).toBe(200);
    expect(first.body.data.owner).toMatchObject({ role: 'attendant', mustChangePassword: true });
    // Until the password is changed, nothing but who-am-I, sign-out and the change itself answers.
    expect((await api().get('/api/v1/products').set(first.headers)).body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    expect((await api().get('/api/v1/auth/me').set(first.headers)).status).toBe(200);
    expect((await api().post('/api/v1/auth/password').set(first.headers).send({ currentPassword: 'wrong', newPassword: 'Kofi-Own-Pass-1' })).status).toBe(400);
    const changed = await api().post('/api/v1/auth/password').set(first.headers).send({ currentPassword: 'First-Pass-2026', newPassword: 'Kofi-Own-Pass-1' });
    expect(changed.status).toBe(200);
    expect(changed.body.data.mustChangePassword).toBe(false);
    expect((await api().get('/api/v1/products').set(first.headers)).status).toBe(200);
    expect((await signIn('kofi.till', 'First-Pass-2026')).status).toBe(401);
  });

  it('an attendant sells, sees stock levels and prices, and never what things cost', async () => {
    const kofi = (await signIn('kofi.till', 'Kofi-Own-Pass-1')).headers;
    const list = await api().get('/api/v1/products').set(kofi);
    expect(list.body.data.items[0]).toMatchObject({ name: 'Soda 330ml', sellingPrice: '6.00', costPrice: null });
    expect((await api().get(`/api/v1/products/${productId}`).set(kofi)).body.data.costPrice).toBeNull();
    expect((await api().get('/api/v1/products/sellable?search=soda').set(kofi)).body.data[0].costPrice).toBeNull();
    const stock = await api().get('/api/v1/inventory').set(kofi);
    expect(stock.body.data.items[0]).toMatchObject({ available: 50, value: null });
    expect(stock.body.data.summary.value).toBeNull();
    const one = await api().get(`/api/v1/inventory/products/${productId}`).set(kofi);
    expect(one.body.data).toMatchObject({ stock: { available: 50, value: null }, recentMovements: [] });
    expect(one.body.data.batches[0].unitCost).toBeNull();
    expect((await api().get('/api/v1/inventory/batches').set(kofi)).body.data.items[0].unitCost).toBeNull();
    expect((await api().get('/api/v1/settings').set(kofi)).status).toBe(200);

    const sale = await sell(kofi, 2);
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    expect(sale.body.data.sale).toMatchObject({ totalAmount: '12.00', cashier: { id: attendantId, displayName: 'Kofi Mensah' } });
    expect(sale.body.data.sale.items[0].unitCost).toBeNull();
    expect(sale.body.data.movements).toEqual([]);
    expect(JSON.stringify(sale.body)).not.toMatch(/"4\.2/);
    // The owner sees the same sale with its cost and the attendant's name.
    const asOwner = await api().get(`/api/v1/sales/${sale.body.data.sale.id}`).set(owner);
    expect(asOwner.body.data).toMatchObject({ cashier: { displayName: 'Kofi Mensah' }, items: [{ unitCost: '4.20' }] });
  });

  it('an attendant sees only their own sales; the owner sees every sale with who sold it', async () => {
    const ownSale = (await sell(owner)).body.data.sale;
    await api().post('/api/v1/staff').set(owner).send({ username: 'ama.till', displayName: 'Ama Boateng', password: 'First-Pass-2026' });
    const amaFirst = (await signIn('ama.till', 'First-Pass-2026')).headers;
    await api().post('/api/v1/auth/password').set(amaFirst).send({ currentPassword: 'First-Pass-2026', newPassword: 'Ama-Own-Pass-22' });
    const ama = (await signIn('ama.till', 'Ama-Own-Pass-22')).headers;
    const amaSale = (await sell(ama)).body.data.sale;
    const kofi = (await signIn('kofi.till', 'Kofi-Own-Pass-1')).headers;

    const kofiList = await api().get('/api/v1/sales').set(kofi);
    expect(kofiList.body.data.items.map((sale: { cashier: { displayName: string } }) => sale.cashier.displayName)).toEqual(['Kofi Mensah']);
    expect(kofiList.body.data.totals).toMatchObject({ sales: 1, amount: '12.00' });
    // Someone else's receipt is answered as if it did not exist.
    expect((await api().get(`/api/v1/sales/${amaSale.id}`).set(kofi)).status).toBe(404);
    expect((await api().get(`/api/v1/sales/${ownSale.id}`).set(kofi)).status).toBe(404);
    const all = await api().get('/api/v1/sales').set(owner);
    expect(all.body.data.items.map((sale: { cashier: { displayName: string } }) => sale.cashier.displayName).sort()).toEqual(['Ama Boateng', 'Kofi Mensah', 'Shop Owner']);
  });

  it('an attendant is refused everything the owner keeps', async () => {
    const kofi = (await signIn('kofi.till', 'Kofi-Own-Pass-1')).headers;
    const refused: Array<[string, string, Record<string, unknown>?]> = [
      ['post', '/api/v1/products', { name: 'X', sku: 'X-1', costPrice: '1', sellingPrice: '2', unit: 'Can', reorderLevel: 1, trackBatches: false, trackExpiry: false }],
      ['patch', `/api/v1/products/${productId}`, { changes: { sellingPrice: '1.00' } }],
      ['patch', `/api/v1/products/${productId}/status`, { status: 'inactive' }],
      ['post', '/api/v1/inventory/receive', { receivedDate: '2026-12-06', lines: [{ productId, quantity: 1, unitCost: '1' }] }],
      ['post', '/api/v1/inventory/adjustments', {}],
      ['get', '/api/v1/inventory/movements'],
      ['get', '/api/v1/inventory/reconciliation'],
      ['get', '/api/v1/batches'],
      ['get', '/api/v1/reports/sales'],
      ['get', '/api/v1/dashboard/summary'],
      ['put', '/api/v1/settings', {}],
      ['get', '/api/v1/backups/status'],
      ['get', '/api/v1/staff'],
      ['post', '/api/v1/staff', { username: 'sneaky', displayName: 'Sneaky', password: 'Sneaky-Pass-2026' }],
      ['post', `/api/v1/staff/${attendantId}/password`, { password: 'Other-Pass-2026' }],
    ];
    for (const [method, path, body] of refused) {
      const response = await (api() as unknown as Record<string, (path: string) => request.Test>)[method]!(path).set(kofi).send(body ?? {});
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.body.code, `${method} ${path}`).toBe('OWNER_ONLY');
    }
    // Nothing was changed by any of those attempts.
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId } })).sellingPrice.toFixed(2)).toBe('6.00');
    expect(await prisma.user.count({ where: { username: 'sneaky' } })).toBe(0);
  });

  it('disabling an attendant ends their session and their sign-in; a new password from the owner must be changed', async () => {
    const kofi = (await signIn('kofi.till', 'Kofi-Own-Pass-1')).headers;
    expect((await api().patch(`/api/v1/staff/${attendantId}`).set(owner).send({ status: 'disabled' })).body.data.status).toBe('disabled');
    expect((await api().get('/api/v1/products').set(kofi)).status).toBe(401);
    expect((await signIn('kofi.till', 'Kofi-Own-Pass-1')).status).toBe(401);
    expect((await api().patch(`/api/v1/staff/${attendantId}`).set(owner).send({ status: 'active' })).body.data.status).toBe('active');
    const back = await signIn('kofi.till', 'Kofi-Own-Pass-1');
    expect(back.status).toBe(200);

    // Forgot the password: the owner sets a new one; the open session ends; it must be changed at sign-in.
    const reset = await api().post(`/api/v1/staff/${attendantId}/password`).set(owner).send({ password: 'Temp-Pass-2026' });
    expect(reset.body.data.mustChangePassword).toBe(true);
    expect((await api().get('/api/v1/products').set(back.headers)).status).toBe(401);
    const again = await signIn('kofi.till', 'Temp-Pass-2026');
    expect(again.body.data.owner.mustChangePassword).toBe(true);
    expect((await api().post('/api/v1/sales').set(again.headers).send({})).body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    // The owner's own account can be neither disabled nor reset from here.
    const ownerId = (await api().get('/api/v1/auth/me').set(owner)).body.data.id;
    expect((await api().patch(`/api/v1/staff/${ownerId}`).set(owner).send({ status: 'disabled' })).status).toBe(400);
    expect((await api().post(`/api/v1/staff/${ownerId}/password`).set(owner).send({ password: 'Other-Pass-2026' })).status).toBe(400);
    const staff = (await api().get('/api/v1/staff').set(owner)).body.data;
    expect(staff.map((account: { displayName: string; role: string }) => `${account.role}:${account.displayName}`)).toEqual(['owner:Shop Owner', 'attendant:Ama Boateng', 'attendant:Kofi Mensah']);

    // Every staff change is in the audit log, with the owner as the actor.
    const actions = (await prisma.auditLog.findMany({ where: { action: { startsWith: 'staff.' } }, orderBy: { id: 'asc' } })).map((entry) => entry.action);
    expect(actions).toEqual(expect.arrayContaining(['staff.create', 'staff.disable', 'staff.enable', 'staff.password-reset']));
  });
});
