import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, sqliteFilePath, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { copyDatabaseInto, CopyStalledError, openDatabase, withDatabase } from './database/sqlite-file.js';
import { createBackupKey, type BackupKey } from './modules/backup/backup.crypto.js';
import { BackupService, type RestoreLimits } from './modules/backup/backup.service.js';
import { clientHeaders, silentLogger, testConfig } from './test/helpers.js';

/**
 * A restore never hangs: every step has a time limit, the copy into the live database waits out a short lock by
 * another program and gives up cleanly on a long one, and a restore that is stopped leaves the data as it was.
 */
const url = process.env.TEST_DATABASE_URL!;
const live = sqliteFilePath(url);
const FAST = { N: 2 ** 14, r: 8, p: 1 };

async function installation(key: BackupKey, limits: Partial<RestoreLimits> = {}) {
  const root = await fs.mkdtemp(join(tmpdir(), 'pos-limits-'));
  const config = testConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: url, BACKUP_ROOT: root });
  const database = createDatabaseGateway(config, silentLogger);
  const backups = new BackupService({ config, database, logger: silentLogger, restoreLimits: limits });
  await backups.init();
  backups.setKey(key);
  const app = createApp({ config, logger: silentLogger, database, backups, passwordAttempts: { windowMs: 60_000, max: 1000 } });
  return { backups, app, database };
}

async function waitForJob(backups: BackupService, maxMs = 60_000) {
  const started = Date.now();
  for (;;) {
    const job = backups.restoreJob();
    if (job && job.state !== 'running') return { job, ms: Date.now() - started };
    if (Date.now() - started > maxMs) throw new Error(`restore still running after ${maxMs} ms`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** Another program holds the live database's write lock for `ms`. */
function holdLock(file: string, ms: number): Promise<void> {
  const other = openDatabase(file);
  other.exec('BEGIN IMMEDIATE');
  return new Promise((resolve) => setTimeout(() => { other.exec('ROLLBACK'); other.close(); resolve(); }, ms));
}

describe('restore time limits', () => {
  let prisma: PrismaClient;
  let key: BackupKey;
  let headers: Record<string, string>;
  let site: Awaited<ReturnType<typeof installation>>;
  const skus = () => prisma.product.findMany({ orderBy: { sku: 'asc' }, select: { sku: true } }).then((rows) => rows.map((row) => row.sku));

  beforeAll(async () => {
    prisma = createDatabaseClient(url);
    key = await createBackupKey('Recovery-Pass-2026', FAST);
    site = await installation(key);
    const setup = await request(site.app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'limits.owner', displayName: 'Limits Owner', password: 'Owner-Pass-2026' });
    headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
    for (const sku of ['AAA-1', 'BBB-2']) {
      expect((await request(site.app).post('/api/v1/products').set(headers).send({ name: `Product ${sku}`, sku, costPrice: '1.00', sellingPrice: '2.00', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false })).status).toBe(201);
    }
  });
  afterAll(async () => { await prisma.$disconnect(); await site.database.disconnect(); });

  it('the copy waits out a short lock by another program, and gives up cleanly on a long one', async () => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-copy-'));
    const destination = join(folder, 'destination-test.db');
    const source = join(folder, 'source-test.db');
    withDatabase(destination, (db) => { db.exec("PRAGMA journal_mode = WAL; CREATE TABLE t(x); INSERT INTO t VALUES ('old')"); });
    withDatabase(source, (db) => { db.exec("CREATE TABLE t(x); INSERT INTO t VALUES ('new')"); });
    const read = () => withDatabase(destination, (db) => (db.prepare('SELECT group_concat(x) AS v FROM t').get() as { v: string }).v, { readOnly: true });

    // Locked for longer than allowed: refused, and the destination is exactly as it was.
    const long = holdLock(destination, 2500);
    await expect(copyDatabaseInto(source, destination, { stallMs: 1000 })).rejects.toBeInstanceOf(CopyStalledError);
    await long;
    expect(read()).toBe('old');

    // Locked for a moment: the copy waits, then completes.
    const short = holdLock(destination, 700);
    const started = Date.now();
    await copyDatabaseInto(source, destination, { stallMs: 5000 });
    await short;
    expect(Date.now() - started).toBeGreaterThanOrEqual(600);
    expect(read()).toBe('new');
    await fs.rm(folder, { recursive: true, force: true });
  });

  it('a safety backup that hangs ends the restore within its limit, with nothing changed', async () => {
    const quick = await installation(key, { safetyBackupMs: 1500 });
    const backup = await quick.backups.backupNow('manual');
    const before = await skus();
    const internals = quick.backups as unknown as { makeBackup: (...args: unknown[]) => Promise<unknown> };
    const original = internals.makeBackup.bind(quick.backups);
    internals.makeBackup = (...args: unknown[]) => (args[0] === 'pre-restore' ? new Promise(() => undefined) : original(...args));
    const preflight = await quick.backups.preflight({ backupId: backup.id });
    await quick.backups.startRestore(preflight.token);
    const { job, ms } = await waitForJob(quick.backups, 15_000);
    internals.makeBackup = original;
    expect(job.state).toBe('failed-unchanged');
    expect(job.message).toMatch(/took longer than 2 s and was stopped/);
    expect(ms).toBeLessThan(10_000);
    expect(await skus()).toEqual(before);
    expect((await quick.backups.status()).maintenance).toBe(false);
    await quick.database.disconnect();
  });

  it('a restore whose copy is blocked by another program rolls back by itself, data intact, and the app goes on', async () => {
    const blocked = await installation(key, { copyStallMs: 1500 });
    const backup = await blocked.backups.backupNow('manual');
    // Data added after the backup: a restore would remove it; the stopped restore must keep it.
    expect((await request(blocked.app).post('/api/v1/products').set(headers).send({ name: 'Kept', sku: 'KEPT-1', costPrice: '1.00', sellingPrice: '2.00', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false })).status).toBe(201);
    const before = await skus();
    const preflight = await blocked.backups.preflight({ backupId: backup.id });
    // Another program takes the file just as the restore reaches the copy, and lets go 2.2 s later.
    const internals = blocked.backups as unknown as { copyInto: (source: string, destination: string) => Promise<void> };
    const original = internals.copyInto.bind(blocked.backups);
    let locked: Promise<void> | null = null;
    internals.copyInto = (source: string, destination: string) => { locked ??= holdLock(live, 2200); return original(source, destination); };
    await blocked.backups.startRestore(preflight.token);
    const { job } = await waitForJob(blocked.backups, 30_000);
    await locked;
    internals.copyInto = original;
    expect(job.state, JSON.stringify(job)).toBe('failed-rolled-back');
    expect(job.message).toMatch(/locked by another program/);
    expect(await skus()).toEqual(before);
    expect((await blocked.backups.status()).maintenance).toBe(false);
    // The app carries on with the same data.
    const login = await request(blocked.app).post('/api/v1/auth/login').set(clientHeaders).send({ username: 'limits.owner', password: 'Owner-Pass-2026' });
    expect(login.status).toBe(200);
    await blocked.database.disconnect();
  });

  it('many restores in a row, with the till reading all the time, each finish quickly', async () => {
    const stress = await installation(key);
    const backup = await stress.backups.backupNow('manual');
    let reading = true;
    const reads = (async () => { let n = 0; while (reading) { await request(stress.app).get('/api/v1/health').set(clientHeaders); n += 1; await new Promise((resolve) => setTimeout(resolve, 20)); } return n; })();
    const times: number[] = [];
    for (let round = 0; round < 12; round += 1) {
      const preflight = await stress.backups.preflight({ backupId: backup.id });
      await stress.backups.startRestore(preflight.token);
      const { job, ms } = await waitForJob(stress.backups, 60_000);
      expect(job.state, JSON.stringify(job)).toBe('succeeded');
      times.push(ms);
    }
    reading = false;
    const served = await reads;
    console.info(`12 restores: slowest ${Math.max(...times)} ms, average ${Math.round(times.reduce((a, b) => a + b, 0) / times.length)} ms; ${served} requests served meanwhile`);
    expect(Math.max(...times)).toBeLessThan(20_000);
    await stress.database.disconnect();
  }, 300_000);
});
