import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { createBackupKey, decryptFile, readHeader, type BackupKey } from './modules/backup/backup.crypto.js';
import { applyMissingMigrations, findMysqlTools, parseDatabaseUrl, runSql, shippedMigrations } from './modules/backup/backup.mysql.js';
import { BackupService } from './modules/backup/backup.service.js';
import { clientHeaders, silentLogger, testConfig } from './test/helpers.js';

/**
 * The backup system against real MySQL with the real mysqldump and mysql tools. Runs when TEST_DATABASE_URL
 * (Drug Store) and TEST_AGRO_DATABASE_URL point at throwaway databases whose names contain "test", and the
 * MySQL account may create "<name>_restore" (the scratch database). Backups go to temporary folders.
 */
const drugUrl = process.env.TEST_DATABASE_URL?.trim() ?? '';
const agroUrl = process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '';
const usable = (url: string) => url.startsWith('mysql://') && /test/i.test(new URL(url).pathname);
const FAST = { N: 2 ** 14, r: 8, p: 1 };
const PASSWORD = 'Recovery-Pass-2026';

class Collect extends Writable {
  text = '';
  override _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void) { this.text += chunk.toString('utf8'); done(); }
}

async function wipe(prisma: PrismaClient) {
  for (const table of ['auditLog', 'inventoryMovement', 'saleItemAllocation', 'payment', 'saleItem', 'sale', 'productBatch', 'product', 'documentCounter', 'session', 'user', 'businessSettings'] as const) {
    await (prisma[table] as unknown as { deleteMany: () => Promise<unknown> }).deleteMany();
  }
}

/** An installation: its own backup folder, database and API. */
async function installation(url: string, setting: 'drug_store' | 'agro_chemicals', options: { key?: BackupKey | null; root?: string; migrationsDir?: string; clock?: { now: Date } } = {}) {
  const root = options.root ?? (await fs.mkdtemp(join(tmpdir(), 'pos-backups-')));
  const config = testConfig({ BUSINESS_EDITION: setting, DATABASE_URL: url, BACKUP_ROOT: root, ...(options.migrationsDir ? { MIGRATIONS_DIR: options.migrationsDir } : {}) });
  const database = createDatabaseGateway(config, silentLogger);
  const clock = options.clock ?? { now: new Date() };
  const backups = new BackupService({ config, database, logger: silentLogger, allowUsbOnSameDrive: true, now: () => clock.now });
  await backups.init();
  if (options.key) backups.setKey(options.key);
  const app = createApp({ config, logger: silentLogger, database, backups, passwordAttempts: { windowMs: 60_000, max: 1000 } });
  return { root, backups, app, database, clock };
}

async function signIn(app: ReturnType<typeof createApp>) {
  const state = await request(app).get('/api/v1/auth/state').set(clientHeaders);
  const route = state.body.data.ownerExists ? '/api/v1/auth/login' : '/api/v1/auth/setup';
  const body = state.body.data.ownerExists ? { username: 'backup.owner', password: 'Owner-Pass-2026' } : { username: 'backup.owner', displayName: 'Backup Owner', password: 'Owner-Pass-2026' };
  const response = await request(app).post(route).set(clientHeaders).send(body);
  return { ...clientHeaders, authorization: `Bearer ${response.body.data.session.token as string}` };
}

async function waitForJob(app: ReturnType<typeof createApp>) {
  for (let i = 0; i < 600; i += 1) {
    const job = (await request(app).get('/api/v1/backups/restore/job').set(clientHeaders)).body.data;
    if (job && job.state !== 'running') return job;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('restore did not finish');
}

describe.skipIf(!usable(drugUrl) || !usable(agroUrl))('Backup and restore (real MySQL)', () => {
  let prisma: PrismaClient;
  let key: BackupKey;
  let main: Awaited<ReturnType<typeof installation>>;
  let headers: Record<string, string>;
  const products = () => prisma.product.findMany({ orderBy: { sku: 'asc' }, select: { sku: true } }).then((rows) => rows.map((row) => row.sku));
  const api = () => request(main.app);

  beforeAll(async () => {
    expect(await findMysqlTools()).not.toBeNull();
    prisma = createDatabaseClient(drugUrl);
    await wipe(prisma);
    key = await createBackupKey(PASSWORD, FAST);
    main = await installation(drugUrl, 'drug_store', { key });
    headers = await signIn(main.app);
    for (const [sku, name] of [['PCM-500', 'Paracetamol 500mg'], ['AMX-250', 'Amoxicillin 250mg']]) {
      const product = await api().post('/api/v1/products').set(headers).send({ name, sku, costPrice: '8.00', sellingPrice: '12.50', unit: 'Pack', reorderLevel: 5, trackBatches: false, trackExpiry: false });
      await api().post('/api/v1/inventory/receive').set(headers).send({ receivedDate: new Date().toISOString().slice(0, 10), lines: [{ productId: product.body.data.id, quantity: 40, unitCost: '7.00' }] });
    }
  }, 60_000);
  afterAll(async () => {
    main?.backups.stopScheduler();
    await wipe(prisma);
    await prisma.$disconnect();
  });

  describe('making backups', () => {
    it('makes an encrypted, verified backup containing the data, with a correct manifest', async () => {
      const response = await api().post('/api/v1/backups').set(headers);
      expect(response.status).toBe(201);
      const backup = response.body.data;
      expect(backup).toMatchObject({ kind: 'daily', trigger: 'manual', verification: { level: 'integrity-verified' }, usb: { status: 'not-configured' } });
      expect(backup.tables).toBeGreaterThanOrEqual(13);
      expect(backup.schemaVersion).toBe((await shippedMigrations(join(process.cwd(), '../../packages/database/prisma/migrations'))).at(-1)!.name);
      const manifest = (await main.backups.store.manifest(backup.id))!;
      const file = main.backups.paths.backupFile(manifest.file);
      const raw = await fs.readFile(file);
      expect(raw.length).toBe(backup.size);
      expect(raw.includes(Buffer.from('Paracetamol'))).toBe(false);
      expect(JSON.stringify(manifest)).not.toMatch(/Owner-Pass|Recovery-Pass|password|mysql:\/\//i);
      const { header } = await readHeader(file);
      expect(header).toMatchObject({ edition: 'drug-store', database: 'pos_test_db', backupId: backup.id });
      const dump = new Collect();
      await decryptFile(file, key, dump);
      expect(dump.text).toMatch(/^-- MySQL dump/);
      expect(dump.text).toContain('Paracetamol 500mg');
      expect(dump.text).not.toMatch(/^USE |CREATE DATABASE/m);
      // No plaintext or work files left behind.
      expect(await fs.readdir(main.backups.paths.folder('tmp'))).toEqual([]);
    });

    it('marks nothing as a backup when the dump fails part-way', async () => {
      const broken = await installation(drugUrl.replace('pos_test_db', 'pos_missing_test_db'), 'drug_store', { key });
      await expect(broken.backups.backupNow('manual')).rejects.toMatchObject({ code: expect.stringMatching(/BACKUP_FAILED|DATABASE_UNAVAILABLE/) });
      expect(await broken.backups.store.manifests()).toEqual([]);
      expect(await fs.readdir(broken.backups.paths.folder('daily'))).toEqual([]);
      expect(await fs.readdir(broken.backups.paths.folder('tmp'))).toEqual([]);
    });

    it('refuses to run without a recovery password, and refuses overlapping runs', async () => {
      const keyless = await installation(drugUrl, 'drug_store', { key: null });
      await expect(keyless.backups.backupNow('manual')).rejects.toMatchObject({ code: 'BACKUP_KEY_MISSING' });
      const [first, second] = await Promise.allSettled([main.backups.backupNow('manual'), main.backups.backupNow('manual')]);
      expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
      expect(((first.status === 'rejected' ? first : second) as PromiseRejectedResult).reason).toMatchObject({ code: 'BACKUP_BUSY' });
    });

    it('needs the owner for every backup route', async () => {
      for (const [method, path] of [['get', '/api/v1/backups/status'], ['get', '/api/v1/backups'], ['post', '/api/v1/backups'], ['post', '/api/v1/backups/restore/preflight'], ['post', '/api/v1/backups/restore']] as const) {
        expect((await api()[method](path).set(clientHeaders).send({})).status).toBe(401);
      }
    });
  });

  describe('schedule (Scenario A)', () => {
    it('backs up at the scheduled time, once, and catches up a missed slot at start-up', async () => {
      const clock = { now: new Date(2026, 10, 18, 19, 0) };
      const site = await installation(drugUrl, 'drug_store', { key, clock });
      // A new installation with no backups yet catches up the most recent slot (yesterday's) straight away.
      expect(await site.backups.tick()).toBe('ran');
      expect(await site.backups.tick()).toBe('idle');
      clock.now = new Date(2026, 10, 18, 20, 1);
      expect(await site.backups.tick()).toBe('ran');
      expect(await site.backups.tick()).toBe('idle');
      expect((await site.backups.store.manifests()).map((m) => m.scheduledFor)).toEqual(['2026-11-18', '2026-11-17']);
      // The app was closed at 8 PM on the 19th and 20th; it starts on the 21st at 9 AM (a new process).
      clock.now = new Date(2026, 10, 21, 9, 0);
      const restarted = await installation(drugUrl, 'drug_store', { key, clock, root: site.root });
      expect(await restarted.backups.tick()).toBe('ran');
      expect((await restarted.backups.store.manifests())[0]!.scheduledFor).toBe('2026-11-20');
      expect(await restarted.backups.tick()).toBe('idle');
      const status = await restarted.backups.status();
      expect(status.schedule.nextAt).toBe(new Date(2026, 10, 21, 20, 0).toISOString());
      expect(status.lastSuccess?.scheduledFor).toBe('2026-11-20');
    });

    it('records a failed scheduled backup and retries it later, not straight away', async () => {
      const clock = { now: new Date(2026, 10, 18, 20, 5) };
      const site = await installation(drugUrl.replace('pos_test_db', 'pos_missing_test_db'), 'drug_store', { key, clock });
      expect(await site.backups.tick()).toBe('failed');
      expect(await site.backups.tick()).toBe('idle');
      clock.now = new Date(2026, 10, 18, 20, 21);
      expect(await site.backups.tick()).toBe('failed');
      expect((await site.backups.store.readState()).retry).toMatchObject({ date: '2026-11-18', attempts: 2 });
      expect((await site.backups.history()).some((entry) => entry.type === 'scheduler' && entry.outcome === 'failure')).toBe(true);
    });
  });

  describe('USB copies (Scenario B)', () => {
    it('copies verified backups, checks the copy, and waits while the drive is missing', async () => {
      const usb = await fs.mkdtemp(join(tmpdir(), 'pos-usb-'));
      const site = await installation(drugUrl, 'drug_store', { key });
      await site.backups.configureUsb(usb);
      const marker = JSON.parse(await fs.readFile(join(usb, '.medstock-agrostock-backup.json'), 'utf8'));
      expect(marker.targetId).toMatch(/^[a-f0-9]{32}$/);
      const first = await site.backups.backupNow('manual');
      expect((await site.backups.get(first.id)).usb.status).toBe('copied');
      expect(await fs.readdir(join(usb, 'drug-store'))).toEqual(expect.arrayContaining([`${first.id}.posbk`, `${first.id}.posbk.json`]));

      // Unplug: the internal backup still succeeds; the copy waits.
      await fs.rename(usb, `${usb}-away`);
      const second = await site.backups.backupNow('manual');
      expect(second.verification.level).toBe('integrity-verified');
      expect((await site.backups.get(second.id)).usb).toMatchObject({ status: 'pending', message: 'The USB drive is not connected.' });
      expect((await site.backups.status()).usb).toMatchObject({ configured: true, available: false, pending: 1 });
      await expect(fs.stat(site.backups.paths.backupFile(`daily/${second.id}.posbk`))).resolves.toBeTruthy();

      // Plug back in: the waiting copy is made.
      await fs.rename(`${usb}-away`, usb);
      expect(await site.backups.copyToUsbNow()).toMatchObject({ copied: 1, pending: 0, available: true });
      expect((await site.backups.get(second.id)).usb.status).toBe('copied');
      // The internal backup is never removed by copying.
      await expect(fs.stat(site.backups.paths.backupFile(`daily/${second.id}.posbk`))).resolves.toBeTruthy();
    });

    it('refuses a folder that is not usable', async () => {
      await expect(main.backups.configureUsb('relative\\folder')).rejects.toMatchObject({ code: 'USB_FOLDER_INVALID' });
      await expect(main.backups.configureUsb(join(tmpdir(), 'does-not-exist-pos'))).rejects.toMatchObject({ code: 'USB_FOLDER_INVALID' });
      await expect(main.backups.configureUsb(main.backups.paths.folder('daily'))).rejects.toMatchObject({ code: 'USB_FOLDER_INVALID' });
      const strict = new BackupService({ config: { edition: 'drug-store', BACKUP_ROOT: main.root, APP_VERSION: '0.1.0' }, database: main.database, logger: silentLogger });
      const sameDrive = await fs.mkdtemp(join(tmpdir(), 'pos-same-drive-'));
      await expect(strict.configureUsb(sameDrive)).rejects.toMatchObject({ code: 'USB_SAME_DRIVE' });
    });
  });

  describe('verification', () => {
    it('restore-tests a backup in the scratch database', async () => {
      const backup = await main.backups.backupNow('manual');
      const tested = await api().post(`/api/v1/backups/${backup.id}/verify`).set(headers).send({ level: 'restore-test' });
      expect(tested.status).toBe(200);
      expect(tested.body.data.verification).toMatchObject({ level: 'restore-tested', message: expect.stringMatching(/2 products/) });
    });

    it('detects a damaged backup without touching the others (Scenario D)', async () => {
      const good = await main.backups.backupNow('manual');
      const bad = await main.backups.backupNow('manual');
      const file = main.backups.paths.backupFile(`daily/${bad.id}.posbk`);
      const raw = await fs.readFile(file);
      raw[raw.length - 100] = raw[raw.length - 100]! ^ 0xff;
      await fs.writeFile(file, raw);
      const verify = await api().post(`/api/v1/backups/${bad.id}/verify`).set(headers).send({ level: 'integrity' });
      expect(verify.status).toBe(422);
      expect(verify.body.code).toBe('BACKUP_DAMAGED');
      expect((await main.backups.get(bad.id)).verification.level).toBe('failed');
      const preflight = await api().post('/api/v1/backups/restore/preflight').set(headers).send({ backupId: bad.id });
      expect(preflight.status).toBe(422);
      expect((await api().post(`/api/v1/backups/${good.id}/verify`).set(headers).send({})).status).toBe(200);
    });
  });

  describe('restore', () => {
    it('restores a backup: safety backup first, data replaced, sessions ended, history kept', async () => {
      const backup = await main.backups.backupNow('manual');
      await api().post('/api/v1/products').set(headers).send({ name: 'Added Later', sku: 'LATER-1', costPrice: '1', sellingPrice: '2', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
      expect(await products()).toContain('LATER-1');

      const preflight = await api().post('/api/v1/backups/restore/preflight').set(headers).send({ backupId: backup.id });
      expect(preflight.status).toBe(200);
      expect(preflight.body.data).toMatchObject({ schema: { status: 'same', migrationsToApply: 0 }, backup: { edition: 'drug-store' } });
      expect(preflight.body.data.checks.join(' ')).toMatch(/tamper check/);
      expect((await api().post('/api/v1/backups/restore').set(headers).send({ token: preflight.body.data.token, confirmation: 'yes' })).status).toBe(400);
      const started = await api().post('/api/v1/backups/restore').set(headers).send({ token: preflight.body.data.token, confirmation: 'RESTORE' });
      expect(started.status).toBe(202);
      // While it runs, data routes are refused.
      const during = await api().get('/api/v1/products').set(headers);
      expect([503, 200]).toContain(during.status);
      if (during.status === 503) expect(during.body.code).toBe('MAINTENANCE');

      const job = await waitForJob(main.app);
      expect(job).toMatchObject({ state: 'succeeded' });
      expect(job.steps.every((step: { state: string }) => step.state === 'done')).toBe(true);
      expect(await products()).toEqual(['AMX-250', 'PCM-500']);
      // The safety backup of the data as it was (with LATER-1) exists and is verified.
      const safety = await main.backups.store.manifest(job.safetyBackupId);
      expect(safety).toMatchObject({ kind: 'pre-restore', verification: { level: 'integrity-verified' } });
      const safetyDump = new Collect();
      await decryptFile(main.backups.paths.backupFile(safety!.file), key, safetyDump);
      expect(safetyDump.text).toContain('LATER-1');
      // Sessions in the restored data are ended; the owner signs in again.
      expect((await api().get('/api/v1/auth/me').set(headers)).status).toBe(401);
      headers = await signIn(main.app);
      expect((await api().get('/api/v1/inventory/reconciliation').set(headers)).body.data.consistent).toBe(true);
      expect((await main.backups.status()).maintenance).toBe(false);
    });

    it('refuses the wrong recovery password, the other edition and a newer schema', async () => {
      const backup = await main.backups.backupNow('manual');
      const file = main.backups.paths.backupFile(`daily/${backup.id}.posbk`);
      const wrong = await api().post('/api/v1/backups/restore/preflight').set(headers).send({ filePath: file, from: 'file', password: 'Not-The-Password-1' });
      expect(wrong.body.code).toBe('BACKUP_WRONG_PASSWORD');

      // An Agro-Chemicals backup offered to the Drug Store.
      const agroPrisma = createDatabaseClient(agroUrl);
      await wipe(agroPrisma);
      await agroPrisma.$disconnect();
      const agro = await installation(agroUrl, 'agro_chemicals', { key });
      await signIn(agro.app);
      const agroBackup = await agro.backups.backupNow('manual');
      const mismatch = await api().post('/api/v1/backups/restore/preflight').set(headers).send({ filePath: agro.backups.paths.backupFile(`daily/${agroBackup.id}.posbk`), from: 'usb' });
      expect(mismatch.body.code).toBe('BACKUP_EDITION_MISMATCH');

      // An app that knows fewer migrations than the backup has: "made by a newer version".
      const older = await fs.mkdtemp(join(tmpdir(), 'pos-old-migrations-'));
      const shipped = join(process.cwd(), '../../packages/database/prisma/migrations');
      const first = (await fs.readdir(shipped)).filter((name) => /^\d{14}_/.test(name)).sort()[0]!;
      await fs.cp(join(shipped, first), join(older, first), { recursive: true });
      const oldApp = await installation(drugUrl, 'drug_store', { key, migrationsDir: older, root: main.root });
      await expect(oldApp.backups.preflight({ backupId: backup.id })).rejects.toMatchObject({ code: 'BACKUP_SCHEMA_NEWER' });

      // Not a .posbk, or a relative path.
      expect((await api().post('/api/v1/backups/restore/preflight').set(headers).send({ filePath: 'C:\\Windows\\win.ini', from: 'file' })).body.code).toBe('BACKUP_FILE_INVALID');
      expect((await api().post('/api/v1/backups/restore/preflight').set(headers).send({ filePath: '..\\x.posbk', from: 'file' })).body.code).toBe('BACKUP_FILE_INVALID');
    });

    it('puts the data back automatically when replacing it fails', async () => {
      const backup = await main.backups.backupNow('manual');
      await api().post('/api/v1/products').set(headers).send({ name: 'Kept After Failure', sku: 'KEEP-1', costPrice: '1', sellingPrice: '2', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
      const before = await products();
      // Fail the first check after the live data was replaced (as a crash or a bad disk would).
      const internals = main.backups as unknown as { validateLive: (...args: unknown[]) => Promise<void> };
      const original = internals.validateLive.bind(main.backups);
      let calls = 0;
      internals.validateLive = async (...args: unknown[]) => { calls += 1; if (calls === 1) throw new Error('simulated failure after replacing'); return original(...args); };
      try {
        const preflight = await main.backups.preflight({ backupId: backup.id });
        await main.backups.startRestore(preflight.token);
        const job = await waitForJob(main.app);
        expect(job.state).toBe('failed-rolled-back');
        expect(job.message).toMatch(/put back as it was/);
      } finally {
        internals.validateLive = original;
      }
      expect(await products()).toEqual(before);
      expect((await main.backups.status()).maintenance).toBe(false);
      headers = await signIn(main.app);
    });

    it('stops before touching anything when the backup fails in the scratch database', async () => {
      const backup = await main.backups.backupNow('manual');
      const before = await products();
      const preflight = await main.backups.preflight({ backupId: backup.id });
      const internals = main.backups as unknown as { prepareScratch: (...args: unknown[]) => Promise<void> };
      const original = internals.prepareScratch.bind(main.backups);
      // As if the MySQL account had not been granted the scratch database.
      internals.prepareScratch = async () => { throw new Error('scratch database unavailable (simulated)'); };
      try {
        await main.backups.startRestore(preflight.token);
        const job = await waitForJob(main.app);
        expect(job.state).toBe('failed-unchanged');
        expect(job.steps[2]).toMatchObject({ state: 'failed' });
      } finally {
        internals.prepareScratch = original;
      }
      expect(await products()).toEqual(before);
      expect((await api().get('/api/v1/auth/me').set(headers)).status).toBe(200);
    });

    it('recovers after a restore that was interrupted (Scenario E)', async () => {
      // A verified safety backup of the current data, then a "crash" while replacing: the journal is left behind.
      const safety = await main.backups.backupNow('manual');
      const tools = (await findMysqlTools())!;
      const target = parseDatabaseUrl(drugUrl);
      await runSql(tools, target, target.database, 'SET FOREIGN_KEY_CHECKS = 0; DROP TABLE inventory_movements; SET FOREIGN_KEY_CHECKS = 1;', join(main.backups.paths.folder('tmp'), 'c3.cnf'));
      await fs.writeFile(join(main.backups.paths.dir, 'restore-journal.json'), JSON.stringify({ startedAt: new Date().toISOString(), safetyBackupId: safety.id, jobId: 'crashed' }));
      const restarted = await installation(drugUrl, 'drug_store', { key, root: main.root });
      const status = await restarted.backups.status();
      expect(status).toMatchObject({ maintenance: true, interruptedRestore: { safetyBackupId: safety.id } });
      // Nothing writes to the uncertain database.
      const owner = await signIn(restarted.app).catch(() => null);
      expect(owner === null || (await request(restarted.app).get('/api/v1/products').set(owner)).status === 503).toBe(true);
      await restarted.backups.recoverInterrupted();
      expect((await restarted.backups.status()).maintenance).toBe(false);
      expect(await prisma.inventoryMovement.count()).toBeGreaterThan(0);
      main = await installation(drugUrl, 'drug_store', { key, root: main.root });
      headers = await signIn(main.app);
    });

    it('restores a USB backup on a replacement computer with only the recovery password (Scenario C)', async () => {
      const usb = await fs.mkdtemp(join(tmpdir(), 'pos-usb-'));
      await main.backups.configureUsb(usb);
      const backup = await main.backups.backupNow('manual');
      const onUsb = join(usb, 'drug-store', `${backup.id}.posbk`);
      // The original computer is gone. A new one: new backup folder, no stored key; the database is empty.
      await wipe(prisma);
      const replacement = await installation(drugUrl, 'drug_store', { key: null });
      const newHeaders = await signIn(replacement.app);
      const noPassword = await request(replacement.app).post('/api/v1/backups/restore/preflight').set(newHeaders).send({ filePath: onUsb, from: 'usb' });
      expect(noPassword.body.code).toBe('BACKUP_PASSWORD_REQUIRED');
      const preflight = await request(replacement.app).post('/api/v1/backups/restore/preflight').set(newHeaders).send({ filePath: onUsb, from: 'usb', password: PASSWORD });
      expect(preflight.status).toBe(200);
      // The safety backup on the new computer needs a key: the owner sets the recovery password there first.
      replacement.backups.setKey(await createBackupKey(PASSWORD, FAST));
      await request(replacement.app).post('/api/v1/backups/restore').set(newHeaders).send({ token: preflight.body.data.token, confirmation: 'RESTORE' });
      const job = await waitForJob(replacement.app);
      expect(job.state).toBe('succeeded');
      expect(await products()).toEqual(expect.arrayContaining(['AMX-250', 'PCM-500']));
      main = await installation(drugUrl, 'drug_store', { key, root: main.root });
      headers = await signIn(main.app);
    });

    it('restores an older backup and brings it up to the current schema', async () => {
      // A database at the first migration only, as an older version of the app would have left it.
      const oldUrl = drugUrl.replace('pos_test_db', 'pos_old_test_db');
      const tools = (await findMysqlTools())!;
      const target = parseDatabaseUrl(oldUrl);
      await runSql(tools, target, null, 'DROP DATABASE IF EXISTS `pos_old_test_db`; CREATE DATABASE `pos_old_test_db` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;', join(main.backups.paths.folder('tmp'), 'c4.cnf'));
      const shipped = await shippedMigrations(join(process.cwd(), '../../packages/database/prisma/migrations'));
      await runSql(tools, target, 'pos_old_test_db', 'CREATE TABLE _prisma_migrations (id VARCHAR(36) NOT NULL, checksum VARCHAR(64) NOT NULL, finished_at DATETIME(3) NULL, migration_name VARCHAR(255) NOT NULL, logs TEXT NULL, rolled_back_at DATETIME(3) NULL, started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3), applied_steps_count INTEGER UNSIGNED NOT NULL DEFAULT 0, PRIMARY KEY (id)) DEFAULT CHARACTER SET utf8mb4;', join(main.backups.paths.folder('tmp'), 'c5.cnf'));
      await applyMissingMigrations(tools, target, 'pos_old_test_db', shipped.slice(0, 1), () => join(main.backups.paths.folder('tmp'), `m-${Math.random()}.cnf`));
      await runSql(tools, target, 'pos_old_test_db', "INSERT INTO business_settings (id, edition, businessName, currencyCode, timeZone, preferences, updatedAt) VALUES (1, 'DRUG_STORE', 'Old Shop', 'GHS', 'Africa/Accra', '{}', NOW(3)); INSERT INTO products (id, name, sku, costPrice, sellingPrice, unit, reorderLevel, updatedAt) VALUES ('00000000-0000-4000-8000-0000000000aa', 'Old Product', 'OLD-1', 1, 2, 'Pack', 1, NOW(3));", join(main.backups.paths.folder('tmp'), 'c6.cnf'));
      const old = await installation(oldUrl, 'drug_store', { key, root: await fs.mkdtemp(join(tmpdir(), 'pos-old-')) });
      const oldBackup = await old.backups.backupNow('manual');
      expect(oldBackup.schemaVersion).toBe(shipped[0]!.name);

      const preflight = await main.backups.preflight({ filePath: old.backups.paths.backupFile(`daily/${oldBackup.id}.posbk`), from: 'file' });
      expect(preflight.schema).toMatchObject({ status: 'older', migrationsToApply: shipped.length - 1 });
      await main.backups.startRestore(preflight.token);
      const job = await waitForJob(main.app);
      expect(job.state).toBe('succeeded');
      expect(await products()).toEqual(['OLD-1']);
      const applied = await prisma.$queryRaw<Array<{ name: string }>>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`;
      expect(applied.map((row) => row.name)).toEqual(shipped.map((migration) => migration.name));
      await runSql(tools, target, null, 'DROP DATABASE IF EXISTS `pos_old_test_db`;', join(main.backups.paths.folder('tmp'), 'c7.cnf'));
      headers = await signIn(main.app);
      // A full backup, restore and every migration since the first: slower than the default limit.
    }, 60_000);
  });

  it('survives an app update: a new installation of the app finds the existing backups (Scenario F)', async () => {
    const before = await main.backups.list();
    const updated = await installation(drugUrl, 'drug_store', { key, root: main.root });
    const after = await updated.backups.list();
    expect(after.map((backup) => backup.id)).toEqual(before.map((backup) => backup.id));
    const newest = after.find((backup) => backup.verification.level !== 'failed')!;
    expect((await updated.backups.verify(newest.id, 'integrity')).verification.level).not.toBe('failed');
  });
});
