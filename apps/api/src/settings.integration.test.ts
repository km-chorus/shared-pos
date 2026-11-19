import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { clientHeaders, memoryLogger, testConfig } from './test/helpers.js';

/** Shop settings kept in the database (TEST_DATABASE_URL: a migrated throwaway database). */
const url = process.env.TEST_DATABASE_URL?.trim() ?? '';
const usable = url.startsWith('mysql://') && /test/i.test(decodeURIComponent(new URL(url).pathname));

const app = {
  display: { dateFormat: 'dd/MM/yyyy', timeFormat: '12h' },
  receipt: { header: 'Good Health', address: '', phone: '', showLogo: true, footer: 'Thank you', paperWidth: '58mm', showReference: true, showPaymentMethod: true, showAmountReceived: false, showChange: true },
  sales: { defaultPaymentMethod: 'Mobile Money', confirmBeforeComplete: false, printPreference: 'auto' },
  inventory: { defaultReorderLevel: 12, lowStockAlerts: true, expiryWarningDays: { critical: 5, first: 20, second: 45, third: 90 }, defaultTrackBatches: true, defaultUnit: 'Pack' },
  backup: { frequency: 'weekly' },
};
const business = { name: 'Good Health Pharmacy', address: '12 Ring Road, Accra', phone: '024 123 4567', email: 'shop@example.com', gpsAddress: 'GA-123-4567', logoDataUrl: `data:image/png;base64,${'A'.repeat(200_000)}` };

describe.skipIf(!usable)('Shop settings API (MySQL)', () => {
  const prisma = createDatabaseClient(url || 'mysql://x@127.0.0.1/x');
  let server: ReturnType<typeof createApp>;
  let headers: Record<string, string>;
  let close: () => Promise<void>;

  beforeAll(async () => {
    await prisma.auditLog.deleteMany(); await prisma.session.deleteMany(); await prisma.user.deleteMany(); await prisma.businessSettings.deleteMany();
    const config = testConfig({ DATABASE_URL: url });
    const logs = memoryLogger(config);
    const database = createDatabaseGateway(config, logs.logger);
    server = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 100 } });
    const setup = await request(server).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'settings.owner', displayName: 'Owner', password: 'Owner-Pass-2026' });
    headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
    close = async () => { await database.disconnect(); };
  });
  afterAll(async () => { await close(); await prisma.$disconnect(); });

  it('starts with the business row and no saved preferences', async () => {
    const response = await request(server).get('/api/v1/settings').set(headers);
    expect(response.status).toBe(200);
    expect(response.body.data).toMatchObject({ app: null, expiryWarningDays: [7, 30, 60, 90] });
  });

  it('saves every section, including a large logo, and returns it on the next read', async () => {
    const saved = await request(server).put('/api/v1/settings').set(headers).send({ business, app });
    expect(saved.status, JSON.stringify(saved.body).slice(0, 300)).toBe(200);
    const read = await request(server).get('/api/v1/settings').set(headers);
    expect(read.body.data.business).toEqual(business);
    expect(read.body.data.app).toEqual(app);
    // The batch service sees the same warning periods.
    expect(read.body.data.expiryWarningDays).toEqual([5, 20, 45, 90]);
    expect((await request(server).get('/api/v1/batches/settings').set(headers)).body.data.warningDays).toEqual([5, 20, 45, 90]);
    expect(await prisma.auditLog.count({ where: { action: 'settings.update' } })).toBe(1);
  });

  it('refuses bad values, unknown fields, scripts as logos, and requests without the owner', async () => {
    const put = (body: unknown) => request(server).put('/api/v1/settings').set(headers).send(body as object);
    expect((await put({ business: { ...business, name: '' }, app })).status).toBe(400);
    expect((await put({ business, app: { ...app, sales: { ...app.sales, defaultPaymentMethod: 'Card' } } })).status).toBe(400);
    expect((await put({ business, app, extra: true })).status).toBe(400);
    expect((await put({ business: { ...business, logoDataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }, app })).status).toBe(400);
    expect((await put({ business, app: { ...app, inventory: { ...app.inventory, expiryWarningDays: { critical: 30, first: 20, second: 45, third: 90 } } } })).status).toBe(400);
    expect((await request(server).get('/api/v1/settings').set(clientHeaders)).status).toBe(401);
  });

  it('keeps the 64 KB limit on every other route', async () => {
    const response = await request(server).post('/api/v1/products').set(headers).send({ name: 'x'.repeat(70_000) });
    expect(response.status).toBe(413);
  });
});
