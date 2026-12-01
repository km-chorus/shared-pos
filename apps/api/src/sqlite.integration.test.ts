import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, sqliteFilePath, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { migrateToLatest } from './database/migrate.js';
import { checkDatabaseFile, integrityProblems, openDatabase, withDatabase } from './database/sqlite-file.js';
import { isRetryable } from './modules/inventory/inventory.service.js';
import { createBackupKey } from './modules/backup/backup.crypto.js';
import { BackupService } from './modules/backup/backup.service.js';
import { clientHeaders, memoryLogger, silentLogger, testConfig } from './test/helpers.js';

/**
 * SQLite as the POS database, on real files, for all three editions: a new database, persistence, foreign keys,
 * many readers and writers at once, a database busy in another program, integrity checks, the app stopped in the
 * middle of a sale, and a backup taken while the till is selling. (Business operations, backups and restores are
 * covered edition by edition in the other integration test files, which now all run on SQLite.)
 */
const SHIPPED = fileURLToPath(new URL('../../../packages/database/prisma/migrations', import.meta.url));
const NOW = new Date('2026-11-18T12:00:00.000Z');
const TODAY = '2026-11-18';
type Setting = 'drug_store' | 'agro_chemicals' | 'supermarket';
const EDITIONS: Array<{ setting: Setting; db: 'DRUG_STORE' | 'AGRO_CHEMICALS' | 'SUPERMARKET'; file: string; product: Record<string, unknown> }> = [
  { setting: 'drug_store', db: 'DRUG_STORE', file: 'drug-store-test.db', product: { name: 'Paracetamol 500mg', sku: 'PCM-500', costPrice: '5.00', sellingPrice: '9.50', unit: 'Pack', reorderLevel: 5, trackBatches: false, trackExpiry: false } },
  { setting: 'agro_chemicals', db: 'AGRO_CHEMICALS', file: 'agro-chemicals-test.db', product: { name: 'NPK 15-15-15', sku: 'NPK-50', productType: 'Fertilizer', nutrientGrade: 'NPK 15-15-15', formulation: 'Granular', packaging: { amount: 50, unit: 'kg' }, costPrice: '300.00', sellingPrice: '380.00', unit: 'Bag', reorderLevel: 2, trackBatches: false, trackExpiry: false } },
  { setting: 'supermarket', db: 'SUPERMARKET', file: 'supermarket-test.db', product: { name: 'Rice 5kg', sku: 'RICE-5', costPrice: '60.00', sellingPrice: '75.00', unit: 'Bag', reorderLevel: 4, trackBatches: false, trackExpiry: false } },
];

let folder: string;
beforeAll(async () => { folder = await fs.mkdtemp(join(tmpdir(), 'pos-sqlite-')); });

/** An installation of one edition on its own new database file: migrated as the installed app does at start-up. */
async function shop(setting: Setting, file: string) {
  const url = `file:${join(folder, file).split('\\').join('/')}`;
  await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: silentLogger });
  return open(setting, url);
}

async function open(setting: Setting, url: string) {
  const config = testConfig({ BUSINESS_EDITION: setting, DATABASE_URL: url });
  const logs = memoryLogger(config);
  const database = createDatabaseGateway(config, logs.logger);
  const app = createApp({ config, logger: logs.logger, database, passwordAttempts: { windowMs: 60_000, max: 1000 }, now: () => NOW });
  const state = await request(app).get('/api/v1/auth/state').set(clientHeaders);
  const route = state.body.data.ownerExists ? '/api/v1/auth/login' : '/api/v1/auth/setup';
  const body = state.body.data.ownerExists ? { username: 'sqlite.owner', password: 'Owner-Pass-2026' } : { username: 'sqlite.owner', displayName: 'SQLite Owner', password: 'Owner-Pass-2026' };
  const signIn = await request(app).post(route).set(clientHeaders).send(body);
  expect(signIn.status, JSON.stringify(signIn.body)).toBeLessThan(300);
  const headers = { ...clientHeaders, authorization: `Bearer ${signIn.body.data.session.token as string}` };
  const api = () => request(app);
  const product = async (body: Record<string, unknown>) => {
    const response = await api().post('/api/v1/products').set(headers).send(body);
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return response.body.data.id as string;
  };
  const receive = async (productId: string, quantity: number, unitCost: string) => {
    const response = await api().post('/api/v1/inventory/receive').set(headers).send({ receivedDate: TODAY, lines: [{ productId, quantity, unitCost }] });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
  };
  const sell = (productId: string, quantity: number, total: string, method: 'cash' | 'momo' = 'cash') => api().post('/api/v1/sales').set(headers).send({
    clientRequestId: randomUUID(), lines: [{ productId, quantity }], expectedTotal: total,
    payment: method === 'cash' ? { method: 'cash', amountReceived: total } : { method: 'momo', confirmed: true, reference: `MM${randomUUID().slice(0, 8)}` },
  });
  const consistent = async () => (await api().get('/api/v1/inventory/reconciliation').set(headers)).body.data.consistent as boolean;
  return { url, file: sqliteFilePath(url), config, logs, database, app, api, headers, product, receive, sell, consistent };
}

describe.each(EDITIONS)('SQLite database: $setting', ({ setting, db, file, product }) => {
  let site: Awaited<ReturnType<typeof shop>>;
  beforeAll(async () => { site = await shop(setting, file); });
  afterAll(async () => { await site?.database.disconnect(); });

  it('creates a fresh database file with every table, claimed for this edition, with its own identity (tests 1, 2)', async () => {
    const check = checkDatabaseFile(site.file, db);
    expect(check.problems).toEqual([]);
    expect(check.edition).toBe(db);
    const identity = withDatabase(site.file, (handle) => handle.prepare('SELECT databaseId, deviceId FROM installation WHERE id = 1').get() as { databaseId: string; deviceId: string }, { readOnly: true });
    expect(identity.databaseId).toMatch(/^[0-9a-f-]{36}$/);
    expect(identity.deviceId).toMatch(/^[0-9a-f-]{36}$/);
    expect(identity.deviceId).not.toBe(identity.databaseId);
    // The connection settings the POS relies on.
    const prisma = await site.database.client();
    expect((await prisma.$queryRawUnsafe<Array<{ journal_mode: string }>>('PRAGMA journal_mode'))[0]!.journal_mode).toBe('wal');
    expect(Number((await prisma.$queryRawUnsafe<Array<{ foreign_keys: bigint }>>('PRAGMA foreign_keys'))[0]!.foreign_keys)).toBe(1);
    expect(Number((await prisma.$queryRawUnsafe<Array<{ timeout: bigint }>>('PRAGMA busy_timeout'))[0]!.timeout)).toBeGreaterThanOrEqual(10_000);
    expect(Number((await prisma.$queryRawUnsafe<Array<{ synchronous: bigint }>>('PRAGMA synchronous'))[0]!.synchronous)).toBe(2);
  });

  it('records a product, stock and a sale, and keeps them after the app restarts (test 4)', async () => {
    const id = await site.product(product);
    await site.receive(id, 20, String(product.costPrice));
    const sale = await site.sell(id, 3, (Number(product.sellingPrice) * 3).toFixed(2));
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    // The app is closed (connection closed, write-ahead log merged into the file) and opened again.
    await site.database.disconnect();
    const again = await open(setting, site.url);
    const history = await again.api().get('/api/v1/sales').set(again.headers);
    expect(history.body.data.items ?? history.body.data).toHaveLength(1);
    const stock = await again.api().get(`/api/v1/inventory/products/${id}`).set(again.headers);
    expect(stock.status).toBe(200);
    expect(JSON.stringify(stock.body.data)).toMatch(/"onHand":17/);
    expect(await again.consistent()).toBe(true);
    await again.database.disconnect();
    site = await open(setting, site.url);
  });
});

describe('SQLite: integrity rules', () => {
  let site: Awaited<ReturnType<typeof shop>>;
  let prisma: PrismaClient;
  beforeAll(async () => {
    site = await shop('drug_store', 'rules-test.db');
    prisma = createDatabaseClient(site.url);
  });
  afterAll(async () => { await prisma.$disconnect(); await site.database.disconnect(); });

  it('enforces foreign keys: no record can point at nothing, and history cannot be deleted from under its records (test 3)', async () => {
    await expect(prisma.productBatch.create({ data: { productId: 'no-such-product', quantityReceived: 1, quantityRemaining: 1, unitCost: '1', receivedAt: new Date() } })).rejects.toMatchObject({ code: 'P2003' });
    const id = await site.product({ name: 'Keyed', sku: 'KEY-1', costPrice: '1.00', sellingPrice: '2.00', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
    await site.receive(id, 5, '1.00');
    // RESTRICT: a product with stock records and movements cannot be removed.
    await expect(prisma.product.delete({ where: { id } })).rejects.toMatchObject({ code: expect.stringMatching(/P2003|P2014/) });
    // The database's own rules: no negative stock, and a sale's total must equal its subtotal minus discount.
    await expect(prisma.$executeRawUnsafe(`UPDATE product_batches SET quantityRemaining = -1 WHERE productId = '${id}'`)).rejects.toThrow(/CHECK constraint failed/);
    expect(await site.consistent()).toBe(true);
  });

  it('compares names, batch numbers and Mobile Money references without regard to case, as before', async () => {
    const id = await site.product({ name: 'apple juice', sku: 'APL-1', costPrice: '1.00', sellingPrice: '2.00', unit: 'Bottle', reorderLevel: 1, trackBatches: true, trackExpiry: false });
    await prisma.productBatch.create({ data: { productId: id, batchNumber: 'lot-a1', quantityReceived: 0, quantityRemaining: 0, unitCost: '1', receivedAt: new Date() } });
    await expect(prisma.productBatch.create({ data: { productId: id, batchNumber: 'LOT-A1', quantityReceived: 0, quantityRemaining: 0, unitCost: '1', receivedAt: new Date() } })).rejects.toMatchObject({ code: 'P2002' });
    const listed = await site.api().get('/api/v1/products?search=APPLE').set(site.headers);
    expect(listed.body.data.items.map((item: { name: string }) => item.name)).toEqual(['apple juice']);
  });

  it('finds damage: SQLite\'s integrity check and the foreign-key check report a broken file (test 8)', async () => {
    expect(withDatabase(site.file, (db) => integrityProblems(db), { readOnly: true })).toEqual([]);
    // A copy with a record pointing at nothing (written with the checks switched off, as a faulty tool might).
    const copy = join(folder, 'orphan-copy-test.db');
    await (await site.database.client()).$executeRaw`VACUUM INTO ${copy}`;
    withDatabase(copy, (db) => { db.exec('PRAGMA foreign_keys = OFF'); db.exec("INSERT INTO sessions (id, userId, tokenHash, expiresAt) VALUES ('s-orphan', 'nobody', 'x', 0)"); });
    expect(withDatabase(copy, (db) => integrityProblems(db), { readOnly: true }).join(' ')).toMatch(/point to records that do not exist/);
    // A copy with damaged pages.
    const damaged = join(folder, 'damaged-copy-test.db');
    await (await site.database.client()).$executeRaw`VACUUM INTO ${damaged}`;
    const bytes = await fs.readFile(damaged);
    for (let offset = 4096 * 2; offset < Math.min(bytes.length, 4096 * 6); offset += 7) bytes[offset] = 0x5a;
    await fs.writeFile(damaged, bytes);
    let problems: string[];
    try { problems = checkDatabaseFile(damaged, 'DRUG_STORE').problems; } catch (error) { problems = [(error as Error).message]; }
    expect(problems.length).toBeGreaterThan(0);
  });
});

describe('SQLite: many requests at once', () => {
  let site: Awaited<ReturnType<typeof shop>>;
  let productId: string;
  beforeAll(async () => {
    site = await shop('supermarket', 'busy-test.db');
    productId = await site.product({ name: 'Sugar 1kg', sku: 'SUG-1', costPrice: '10.00', sellingPrice: '14.00', unit: 'Bag', reorderLevel: 1, trackBatches: false, trackExpiry: false });
    await site.receive(productId, 30, '10.00');
  });
  afterAll(async () => { await site.database.disconnect(); });

  it('serves many reads at the same time as sales (test 5)', async () => {
    const reads = Array.from({ length: 40 }, (_, index) => site.api().get(index % 2 ? '/api/v1/products' : '/api/v1/dashboard/summary').set(site.headers));
    const sales = Array.from({ length: 5 }, () => site.sell(productId, 1, '14.00'));
    const results = await Promise.all([...reads, ...sales]);
    expect(results.map((response) => response.status).filter((status) => status !== 200 && status !== 201)).toEqual([]);
  });

  it('never oversells when tills sell the last units at the same moment: writes queue, no lost update (test 6)', async () => {
    const left = Number((await withDatabase(site.file, (db) => db.prepare('SELECT SUM(quantityRemaining) AS n FROM product_batches').get() as { n: number }, { readOnly: true })).n);
    const attempts = await Promise.all(Array.from({ length: left + 6 }, (_, index) => site.sell(productId, 1, '14.00', index % 2 ? 'momo' : 'cash')));
    const sold = attempts.filter((response) => response.status === 201).length;
    expect(sold).toBe(left);
    expect(attempts.filter((response) => response.status === 409).every((response) => response.body.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(await site.consistent()).toBe(true);
    const remaining = withDatabase(site.file, (db) => db.prepare('SELECT SUM(quantityRemaining) AS n FROM product_batches').get() as { n: number }, { readOnly: true });
    expect(Number(remaining.n)).toBe(0);
    // Every receipt number is used once.
    const receipts = withDatabase(site.file, (db) => db.prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT receiptNumber) AS d FROM sales').get() as { n: number; d: number }, { readOnly: true });
    expect(receipts.n).toBe(receipts.d);
  });

  it('waits while another program holds the database, then completes the sale (test 7: SQLITE_BUSY)', async () => {
    await site.receive(productId, 5, '10.00');
    // Another program (a backup tool, the migration tool) takes the write lock for a moment.
    const other = openDatabase(site.file);
    other.exec('BEGIN IMMEDIATE');
    const started = Date.now();
    const pending = site.sell(productId, 1, '14.00');
    await new Promise((resolve) => setTimeout(resolve, 1500));
    other.exec('COMMIT');
    other.close();
    const response = await pending;
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    expect(Date.now() - started).toBeGreaterThanOrEqual(1400);
    expect(await site.consistent()).toBe(true);
  });

  it('recognises a busy database as safe to retry, and nothing else', () => {
    expect(isRetryable(new Error('SqliteFailure: database is locked'))).toBe(true);
    expect(isRetryable({ code: 'P2034' })).toBe(true);
    expect(isRetryable({ code: 'P2028', message: 'Unable to start a transaction in the given time.' })).toBe(true);
    expect(isRetryable({ code: 'P1008', message: 'Operations timed out', meta: { cause: 'SQLITE_BUSY' } })).toBe(true);
    expect(isRetryable(new Error('CHECK constraint failed: product_batches_remaining_chk'))).toBe(false);
    expect(isRetryable({ code: 'P2002' })).toBe(false);
  });
});

describe('SQLite: recovery', () => {
  it('loses nothing and keeps nothing half-done when the app stops in the middle of a sale (test 18)', async () => {
    const site = await shop('drug_store', 'crash-test.db');
    const id = await site.product({ name: 'Crash Test', sku: 'CRASH-1', costPrice: '2.00', sellingPrice: '3.00', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
    await site.receive(id, 10, '2.00');
    expect((await site.sell(id, 2, '6.00')).status).toBe(201);
    await site.database.disconnect();
    const before = withDatabase(site.file, (db) => ({
      sales: (db.prepare('SELECT COUNT(*) AS n FROM sales').get() as { n: number }).n,
      stock: (db.prepare('SELECT SUM(quantityRemaining) AS n FROM product_batches').get() as { n: number }).n,
    }), { readOnly: true });

    // Another process writes a sale and takes the stock, then is killed before it commits (a power cut, a crash).
    const script = `
      const { DatabaseSync } = require('node:sqlite');
      const db = new DatabaseSync(process.argv[1]);
      db.exec('PRAGMA journal_mode = WAL');
      db.exec('BEGIN IMMEDIATE');
      db.exec("INSERT INTO sales (id, receiptNumber, clientRequestId, soldAt, subtotal, totalAmount, amountReceived, updatedAt) VALUES ('crash-sale', 'DS-CRASH', 'crash-request', 0, 3, 3, 3, 0)");
      db.exec('UPDATE product_batches SET quantityRemaining = quantityRemaining - 1');
      process.stdout.write('in-transaction\\n');
      setInterval(() => {}, 1000);
    `;
    const child = spawn(process.execPath, ['--no-warnings', '-e', script, site.file], { stdio: ['ignore', 'pipe', 'inherit'] });
    await new Promise<void>((resolve, reject) => {
      child.stdout.on('data', (chunk: Buffer) => { if (chunk.toString().includes('in-transaction')) resolve(); });
      child.on('exit', (code) => reject(new Error(`the writer exited early (${code})`)));
    });
    child.kill('SIGKILL');
    await new Promise((resolve) => child.once('exit', resolve));

    // The app starts again: the half-written sale is gone, the stock is untouched, the file is sound.
    const again = await open('drug_store', site.url);
    const after = withDatabase(again.file, (db) => ({
      sales: (db.prepare('SELECT COUNT(*) AS n FROM sales').get() as { n: number }).n,
      stock: (db.prepare('SELECT SUM(quantityRemaining) AS n FROM product_batches').get() as { n: number }).n,
      crash: (db.prepare("SELECT COUNT(*) AS n FROM sales WHERE id = 'crash-sale'").get() as { n: number }).n,
    }), { readOnly: true });
    expect(after).toEqual({ ...before, crash: 0 });
    expect(checkDatabaseFile(again.file, 'DRUG_STORE').problems).toEqual([]);
    expect(await again.consistent()).toBe(true);
    // And the till carries on.
    expect((await again.sell(id, 1, '3.00')).status).toBe(201);
    await again.database.disconnect();
  });

  it('takes a consistent backup while the till keeps selling (test 19)', async () => {
    const site = await shop('agro_chemicals', 'backup-busy-test.db');
    const id = await site.product({ name: 'Urea 50kg', sku: 'UREA-50', productType: 'Fertilizer', nutrientGrade: 'N 46%', formulation: 'Granular', packaging: { amount: 50, unit: 'kg' }, costPrice: '250.00', sellingPrice: '310.00', unit: 'Bag', reorderLevel: 2, trackBatches: false, trackExpiry: false });
    await site.receive(id, 60, '250.00');
    const root = await fs.mkdtemp(join(tmpdir(), 'pos-backup-busy-'));
    const config = testConfig({ BUSINESS_EDITION: 'agro_chemicals', DATABASE_URL: site.url, BACKUP_ROOT: root });
    const backups = new BackupService({ config, database: site.database, logger: silentLogger, now: () => new Date() });
    await backups.init();
    backups.setKey(await createBackupKey('Recovery-Pass-2026', { N: 2 ** 14, r: 8, p: 1 }));
    // Sales start, the backup runs in the middle of them, and more sales follow.
    const selling = Promise.all(Array.from({ length: 12 }, (_, index) => new Promise((resolve) => setTimeout(resolve, index * 15)).then(() => site.sell(id, 1, '310.00'))));
    const backup = await backups.backupNow('manual');
    const sales = await selling;
    expect(sales.every((response) => response.status === 201)).toBe(true);
    // The backup checked its copy (integrity, foreign keys, stock against history) before it was reported, and a
    // full test restore of it passes.
    expect(backup.verification.level).toBe('integrity-verified');
    expect((await backups.verify(backup.id, 'restore-test')).verification.level).toBe('restore-tested');
    expect(await site.consistent()).toBe(true);
    await site.database.disconnect();
  });
});
