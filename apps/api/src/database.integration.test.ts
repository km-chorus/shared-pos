import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, Prisma, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { checkInstallation } from './database/edition-guard.js';
import { LOCK_MINUTES, MAX_FAILED_LOGINS } from './modules/auth/auth.service.js';
import { startServer, BIND_ADDRESS } from './server.js';
import { clientHeaders, memoryLogger, silentLogger, TEST_SECRET, testConfig, isTestDatabaseUrl } from './test/helpers.js';

/**
 * Integration tests against a real MySQL 8 database. They run only when TEST_DATABASE_URL points at a
 * migrated throwaway database whose name contains "test"; they delete that database's owner, session,
 * audit and settings rows (never anything else, and never any other database).
 */
const url = process.env.TEST_DATABASE_URL?.trim() || '';
const databaseName = url ? decodeURIComponent(new URL(url).pathname.slice(1)) : '';
const enabled = isTestDatabaseUrl(url);
if (url && !enabled) throw new Error('TEST_DATABASE_URL must be a file: URL whose name contains "test" (src/test/sqlite-setup.ts makes them).');

const PASSWORD = 'Owner-Pass-2026';
const owner = { username: 'ama.owner', displayName: 'Ama Mensah', password: PASSWORD };

describe.skipIf(!enabled)('MySQL integration', () => {
  let prisma: PrismaClient;

  async function clearAuthAndSettings() {
    await prisma.auditLog.deleteMany();
    await prisma.session.deleteMany();
    await prisma.user.deleteMany();
    await prisma.businessSettings.deleteMany();
  }

  beforeAll(async () => {
    prisma = createDatabaseClient(url);
    await prisma.$queryRaw`SELECT 1`;
  });
  afterAll(async () => {
    await clearAuthAndSettings();
    await prisma.$disconnect();
  });

  describe('edition guard', () => {
    beforeEach(clearAuthAndSettings);

    it('claims an unclaimed database, then matches the same edition and refuses the other', async () => {
      expect(await checkInstallation(prisma, 'drug-store')).toBe('claimed');
      const settings = await prisma.businessSettings.findUniqueOrThrow({ where: { id: 1 } });
      expect(settings).toMatchObject({ edition: 'DRUG_STORE', businessName: 'MedStock Drug Store', currencyCode: 'GHS' });
      expect(await checkInstallation(prisma, 'drug-store')).toBe('match');
      expect(await checkInstallation(prisma, 'agro-chemicals')).toBe('mismatch');
    });

    it('keeps the Supermarket edition and the other two apart, in both directions', async () => {
      expect(await checkInstallation(prisma, 'supermarket')).toBe('claimed');
      const settings = await prisma.businessSettings.findUniqueOrThrow({ where: { id: 1 } });
      expect(settings).toMatchObject({ edition: 'SUPERMARKET', businessName: 'MartStock Supermarket' });
      expect(await checkInstallation(prisma, 'supermarket')).toBe('match');
      expect(await checkInstallation(prisma, 'drug-store')).toBe('mismatch');
      expect(await checkInstallation(prisma, 'agro-chemicals')).toBe('mismatch');
      await clearAuthAndSettings();
      await checkInstallation(prisma, 'drug-store');
      expect(await checkInstallation(prisma, 'supermarket')).toBe('mismatch');
    });

    it('makes the API refuse the other edition’s database with 503', async () => {
      await checkInstallation(prisma, 'agro-chemicals');
      const config = testConfig({ DATABASE_URL: url });
      const database = createDatabaseGateway(config, silentLogger);
      const app = createApp({ config, logger: silentLogger, database });
      const health = await request(app).get('/api/v1/health').set('Host', clientHeaders.host);
      expect(health.status).toBe(503);
      expect(health.body.data.database).toBe('edition-mismatch');
      const state = await request(app).get('/api/v1/auth/state').set(clientHeaders);
      expect(state.body.code).toBe('DATABASE_EDITION_MISMATCH');
      expect(await prisma.user.count()).toBe(0);
      await database.disconnect();
    });

    it('keeps a single settings row (CHECK id = 1)', async () => {
      await checkInstallation(prisma, 'drug-store');
      await expect(prisma.businessSettings.create({ data: { id: 2, edition: 'DRUG_STORE', businessName: 'Second', preferences: {} } })).rejects.toThrow();
    });
  });

  describe('owner authentication', () => {
    let clock: Date;
    let config: ReturnType<typeof testConfig>;
    let database: ReturnType<typeof createDatabaseGateway>;
    let logs: ReturnType<typeof memoryLogger>;
    let app: ReturnType<typeof createApp>;

    beforeEach(async () => {
      await clearAuthAndSettings();
      clock = new Date('2026-11-17T09:00:00Z');
      config = testConfig({ DATABASE_URL: url, SESSION_IDLE_MINUTES: '30', SESSION_MAX_HOURS: '8' });
      logs = memoryLogger(config);
      database = createDatabaseGateway(config, logs.logger);
      app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 }, now: () => clock });
    });

    const api = () => request(app);
    const setup = () => api().post('/api/v1/auth/setup').set(clientHeaders).send(owner);
    const login = (password = PASSWORD, username = owner.username) => api().post('/api/v1/auth/login').set(clientHeaders).send({ username, password });
    const withToken = (token: string) => ({ ...clientHeaders, authorization: `Bearer ${token}` });

    it('reports that no owner exists before setup', async () => {
      const response = await api().get('/api/v1/auth/state').set(clientHeaders);
      expect(response.body).toMatchObject({ success: true, data: { ownerExists: false, owner: null } });
    });

    it('creates the owner once, signs them in, and refuses a second setup', async () => {
      const created = await setup();
      expect(created.status).toBe(201);
      expect(created.body.data.owner).toMatchObject({ username: 'ama.owner', displayName: 'Ama Mensah' });
      expect(created.body.data.session.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(JSON.stringify(created.body)).not.toMatch(/passwordHash|scrypt/);

      const stored = await prisma.user.findUniqueOrThrow({ where: { username: 'ama.owner' } });
      expect(stored.passwordHash.startsWith('scrypt$')).toBe(true);
      expect(stored.passwordHash).not.toContain(PASSWORD);
      const session = await prisma.session.findFirstOrThrow({ where: { userId: stored.id } });
      expect(session.tokenHash).not.toBe(created.body.data.session.token);

      const second = await api().post('/api/v1/auth/setup').set(clientHeaders).send({ ...owner, username: 'intruder' });
      expect(second.status).toBe(409);
      expect(second.body.code).toBe('SETUP_ALREADY_COMPLETED');
      expect(await prisma.user.count()).toBe(1);
    });

    it('refuses a second owner at the database level too', async () => {
      await setup();
      await expect(prisma.user.create({ data: { username: 'other', displayName: 'Other', passwordHash: 'x', role: 'OWNER', ownerSlot: 'owner' } })).rejects.toMatchObject({ code: 'P2002' });
    });

    it('signs in with the right password and gives the same message for a wrong password or unknown user', async () => {
      await setup();
      const ok = await login();
      expect(ok.status).toBe(200);
      expect(ok.body.data.owner.lastLoginAt).toBe(clock.toISOString());

      const wrong = await login('Wrong-Pass-2026');
      const unknown = await login(PASSWORD, 'nobody');
      expect(wrong.status).toBe(401);
      expect(unknown.status).toBe(401);
      expect(wrong.body.message).toBe(unknown.body.message);
      expect(wrong.body.message).toBe('The username or password is incorrect.');

      const audit = await prisma.auditLog.findMany({ where: { action: 'auth.login' } });
      expect(audit.map((entry) => entry.outcome).sort()).toEqual(['FAILURE', 'FAILURE', 'SUCCESS']);
    });

    it(`locks the account for ${LOCK_MINUTES} minutes after ${MAX_FAILED_LOGINS} wrong passwords`, async () => {
      await setup();
      for (let attempt = 1; attempt < MAX_FAILED_LOGINS; attempt += 1) expect((await login('Wrong-Pass-2026')).status).toBe(401);
      expect((await login('Wrong-Pass-2026')).status).toBe(429);
      const locked = await login();
      expect(locked.status).toBe(429);
      expect(locked.body.code).toBe('TOO_MANY_ATTEMPTS');

      clock = new Date(clock.getTime() + LOCK_MINUTES * 60_000 + 1000);
      expect((await login()).status).toBe(200);
      const user = await prisma.user.findUniqueOrThrow({ where: { username: owner.username } });
      expect(user).toMatchObject({ failedLoginCount: 0, lockedUntil: null });
    }, 30_000);

    it('limits password attempts per window across usernames', async () => {
      const limited = createApp({ config, logger: silentLogger, database, passwordAttempts: { windowMs: 60_000, max: 2 } });
      const attempt = () => request(limited).post('/api/v1/auth/login').set(clientHeaders).send({ username: 'someone', password: 'Wrong-Pass-1' });
      expect((await attempt()).status).toBe(401);
      expect((await attempt()).status).toBe(401);
      expect((await attempt()).status).toBe(429);
    });

    it('returns the owner for a live session and refuses bad tokens', async () => {
      const token = (await setup()).body.data.session.token as string;
      const me = await api().get('/api/v1/auth/me').set(withToken(token));
      expect(me.status).toBe(200);
      expect(me.body.data).toEqual({ id: expect.any(String), username: 'ama.owner', displayName: 'Ama Mensah', lastLoginAt: clock.toISOString(), role: 'owner', mustChangePassword: false });

      const state = await api().get('/api/v1/auth/state').set(withToken(token));
      expect(state.body.data).toMatchObject({ ownerExists: true, owner: { username: 'ama.owner' } });

      expect((await api().get('/api/v1/auth/me').set(withToken('A'.repeat(43)))).status).toBe(401);
      expect((await api().get('/api/v1/auth/me').set(clientHeaders)).status).toBe(401);
    });

    it('ends the session on logout', async () => {
      const token = (await setup()).body.data.session.token as string;
      expect((await api().post('/api/v1/auth/logout').set(withToken(token))).status).toBe(200);
      expect((await api().get('/api/v1/auth/me').set(withToken(token))).status).toBe(401);
      const session = await prisma.session.findFirstOrThrow();
      expect(session).toMatchObject({ revokeReason: 'logout' });
      expect(session.revokedAt).not.toBeNull();
    });

    it('ends idle sessions and keeps active ones alive', async () => {
      const token = (await setup()).body.data.session.token as string;
      clock = new Date(clock.getTime() + 20 * 60_000);
      expect((await api().get('/api/v1/auth/me').set(withToken(token))).status).toBe(200);
      clock = new Date(clock.getTime() + 20 * 60_000);
      expect((await api().get('/api/v1/auth/me').set(withToken(token))).status).toBe(200);
      clock = new Date(clock.getTime() + 31 * 60_000);
      const idle = await api().get('/api/v1/auth/me').set(withToken(token));
      expect(idle.status).toBe(401);
      expect(idle.body.message).toMatch(/session has ended/i);
      expect((await prisma.session.findFirstOrThrow()).revokeReason).toBe('idle');
    });

    it('ends sessions at the absolute limit even when active', async () => {
      const token = (await setup()).body.data.session.token as string;
      for (let step = 0; step < 17; step += 1) {
        clock = new Date(clock.getTime() + 29 * 60_000);
        const response = await api().get('/api/v1/auth/me').set(withToken(token));
        if (step < 16) expect(response.status).toBe(200);
        else expect(response.status).toBe(401);
      }
      expect((await prisma.session.findFirstOrThrow()).revokeReason).toBe('expired');
    });

    it('revokes every open session on restart', async () => {
      const token = (await setup()).body.data.session.token as string;
      await login();
      expect(await app.services.auth.revokeAll('restart')).toBe(2);
      expect((await api().get('/api/v1/auth/me').set(withToken(token))).status).toBe(401);
    });

    it('never writes passwords or tokens to the log', async () => {
      const token = (await setup()).body.data.session.token as string;
      await login();
      await login('Wrong-Pass-2026');
      await api().get('/api/v1/auth/me').set(withToken(token));
      const output = logs.text();
      expect(output).toMatch(/"role":"OWNER","msg":"Signed in"/);
      for (const secret of [PASSWORD, 'Wrong-Pass-2026', token, TEST_SECRET, 'mysql://']) expect(output).not.toContain(secret);
    });
  });

  describe('database constraints', () => {
    let productId: string;

    beforeAll(async () => {
      const product = await prisma.product.upsert({
        where: { sku: 'TEST-CONSTRAINT-1' },
        update: {},
        create: { name: 'Constraint probe', sku: 'TEST-CONSTRAINT-1', costPrice: '1.00', sellingPrice: '2.00', unit: 'Pack', reorderLevel: 1, trackBatches: true, trackExpiry: true },
      });
      productId = product.id;
    });
    afterAll(async () => {
      await prisma.productBatch.deleteMany({ where: { productId } });
      await prisma.product.deleteMany({ where: { id: productId } });
    });

    it('rejects a zero selling price and negative cost', async () => {
      await expect(prisma.product.update({ where: { id: productId }, data: { sellingPrice: '0.00' } })).rejects.toThrow();
      await expect(prisma.product.update({ where: { id: productId }, data: { costPrice: '-1.00' } })).rejects.toThrow();
    });

    it('rejects expiry tracking without batch tracking', async () => {
      await expect(prisma.product.update({ where: { id: productId }, data: { trackBatches: false } })).rejects.toThrow();
    });

    it('never lets a stock record go below zero (a count may find more than was received)', async () => {
      const batch = await prisma.productBatch.create({ data: { productId, batchNumber: 'B-1', quantityReceived: 10, quantityRemaining: 10, unitCost: '1.00', receivedAt: new Date('2026-11-01'), expiryDate: new Date('2028-01-01') } });
      await expect(prisma.productBatch.update({ where: { id: batch.id }, data: { quantityRemaining: -1 } })).rejects.toThrow();
      expect((await prisma.productBatch.update({ where: { id: batch.id }, data: { quantityRemaining: 11 } })).quantityRemaining).toBe(11);
      await expect(prisma.productBatch.create({ data: { productId, batchNumber: 'B-1', quantityReceived: 1, quantityRemaining: 1, unitCost: '1.00', receivedAt: new Date('2026-11-01') } })).rejects.toMatchObject({ code: 'P2002' });
    });

    it('ties each movement type to its direction and requires a reason on adjustments', async () => {
      const batch = await prisma.productBatch.create({ data: { productId, batchNumber: 'B-M', quantityReceived: 5, quantityRemaining: 5, unitCost: '1.00', receivedAt: new Date('2026-11-01') } });
      const base = { productId, batchId: batch.id, reference: 'T-1', occurredAt: new Date() };
      // Received stock can't go out; a decrease can't come in.
      await expect(prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_RECEIVED', quantityIn: 0, quantityOut: 1, previousStock: 5, newStock: 4 } })).rejects.toThrow();
      await expect(prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_ADJUSTMENT_DECREASE', adjustmentType: 'LOST', reason: 'x', quantityIn: 1, quantityOut: 0, previousStock: 5, newStock: 6 } })).rejects.toThrow();
      // An adjustment without a reason or category is refused by the database itself.
      await expect(prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_ADJUSTMENT_DECREASE', adjustmentType: 'LOST', reason: '  ', quantityOut: 1, previousStock: 5, newStock: 4 } })).rejects.toThrow();
      await expect(prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_ADJUSTMENT_INCREASE', reason: 'Found', quantityIn: 1, previousStock: 5, newStock: 6 } })).rejects.toThrow();
      // Balances must add up, and a delivery's unit cost can't be negative.
      await expect(prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_RECEIVED', quantityIn: 2, previousStock: 5, newStock: 8 } })).rejects.toThrow();
      await expect(prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_RECEIVED', quantityIn: 2, previousStock: 5, newStock: 7, unitCost: '-1.00' } })).rejects.toThrow();
      const valid = await prisma.inventoryMovement.create({ data: { ...base, type: 'STOCK_ADJUSTMENT_INCREASE', adjustmentType: 'CORRECTION', reason: 'Recount', quantityIn: 1, previousStock: 5, newStock: 6 } });
      await prisma.inventoryMovement.delete({ where: { id: valid.id } });
      await prisma.productBatch.delete({ where: { id: batch.id } });
    });

    it('stores money exactly as DECIMAL(12,2)', async () => {
      const updated = await prisma.product.update({ where: { id: productId }, data: { sellingPrice: new Prisma.Decimal('0.30') } });
      expect(updated.sellingPrice.toString()).toBe('0.3');
      expect(updated.sellingPrice.plus('0.10').toFixed(2)).toBe('0.40');
    });
  });

  describe('server', () => {
    let server: Server | null = null;
    afterAll(() => server?.close());

    it('listens on 127.0.0.1 only', async () => {
      const started = await startServer({ BUSINESS_EDITION: 'drug_store', API_PORT: '4398', API_CLIENT_SECRET: TEST_SECRET, LOG_LEVEL: 'silent', DATABASE_URL: url });
      server = started.server;
      const address = started.server.address() as AddressInfo;
      expect(BIND_ADDRESS).toBe('127.0.0.1');
      expect(address).toMatchObject({ address: '127.0.0.1', port: 4398, family: 'IPv4' });
      await started.close();
      server = null;
    });

    it('fails clearly when the port is taken', async () => {
      const blocker = createServer();
      await new Promise<void>((resolve) => blocker.listen(4397, '127.0.0.1', resolve));
      await expect(startServer({ BUSINESS_EDITION: 'drug_store', API_PORT: '4397', LOG_LEVEL: 'silent', DATABASE_URL: url })).rejects.toThrow(/already in use/);
      blocker.close();
    });
  });
});
