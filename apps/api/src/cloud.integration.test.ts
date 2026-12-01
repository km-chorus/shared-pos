import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { createBackupKey, type BackupKey } from './modules/backup/backup.crypto.js';
import { BackupService } from './modules/backup/backup.service.js';
import { CloudBackupService } from './modules/backup/cloud/cloud.service.js';
import { NetworkMonitor, type ProbeResult } from './modules/network/network.monitor.js';
import { FakeGoogle } from './test/fakeGoogle.js';
import { clientHeaders, memoryLogger, silentLogger, testConfig, isTestDatabaseUrl } from './test/helpers.js';

/**
 * Google Drive backups against a local fake of Google's OAuth and Drive endpoints (test/fakeGoogle.ts) and a
 * real SQLite test database for the backups themselves. Runs when TEST_DATABASE_URL and TEST_AGRO_DATABASE_URL
 * point at throwaway databases whose names contain "test". No real Google account is used.
 */
const drugUrl = process.env.TEST_DATABASE_URL?.trim() ?? '';
const agroUrl = process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '';
const usable = (url: string) => isTestDatabaseUrl(url);
const FAST = { N: 2 ** 14, r: 8, p: 1 };
const PASSWORD = 'Recovery-Pass-2026';
const CLIENT_ID = '123456789-test.apps.googleusercontent.com';

async function wipe(prisma: PrismaClient) {
  for (const table of ['auditLog', 'inventoryMovement', 'saleItemAllocation', 'payment', 'saleItem', 'sale', 'productBatch', 'product', 'documentCounter', 'session', 'user', 'businessSettings'] as const) {
    await (prisma[table] as unknown as { deleteMany: () => Promise<unknown> }).deleteMany();
  }
}

describe.skipIf(!usable(drugUrl) || !usable(agroUrl))('Google Drive backups (fake Google, real SQLite)', () => {
  let google: FakeGoogle;
  let prisma: PrismaClient;
  let key: BackupKey;
  const clock = { now: new Date() };
  /** Backup folders made by these tests, removed at the end. */
  const roots: string[] = [];
  const tempRoot = async () => { const root = await fs.mkdtemp(join(tmpdir(), 'pos-cloud-')); roots.push(root); return root; };
  /** What the network monitor's check finds (the real monitor, with a scripted check instead of Google's addresses). */
  const internet: { result: ProbeResult } = { result: { state: 'online' } };
  const ONLINE: ProbeResult = { state: 'online' };
  const OFFLINE: ProbeResult = { state: 'offline', reason: 'no-network' };

  /** An installation: its backup folder, backup service, Drive service and API. */
  async function installation(url: string, setting: 'drug_store' | 'agro_chemicals', options: { root?: string; withKey?: boolean; chunkSize?: number } = {}) {
    const root = options.root ?? (await tempRoot());
    const config = testConfig({ BUSINESS_EDITION: setting, DATABASE_URL: url, BACKUP_ROOT: root, GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID, GOOGLE_API_BASE_URL: google.baseUrl });
    const database = createDatabaseGateway(config, silentLogger);
    const logs = memoryLogger(config);
    const backups = new BackupService({ config, database, logger: logs.logger, allowUsbOnSameDrive: true, now: () => clock.now });
    await backups.init();
    if (options.withKey !== false) backups.setKey(key);
    const network = new NetworkMonitor({ logger: logs.logger, probe: async () => internet.result, intervalMs: 3_600_000, recheckMs: 3_600_000, now: () => clock.now });
    const cloud = new CloudBackupService({ backups, edition: config.edition, clientId: CLIENT_ID, baseUrl: google.baseUrl, logger: logs.logger, network, now: () => clock.now, chunkSize: options.chunkSize ?? 4096 });
    await cloud.recover();
    const app = createApp({ config, logger: logs.logger, database, backups, cloud, network, passwordAttempts: { windowMs: 60_000, max: 1000 } });
    const state = await request(app).get('/api/v1/auth/state').set(clientHeaders);
    const signIn = state.body.data.ownerExists
      ? await request(app).post('/api/v1/auth/login').set(clientHeaders).send({ username: 'cloud.owner', password: 'Owner-Pass-2026' })
      : await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'cloud.owner', displayName: 'Cloud Owner', password: 'Owner-Pass-2026' });
    const headers = { ...clientHeaders, authorization: `Bearer ${signIn.body.data.session.token as string}` };
    const site = { root, backups, cloud, app, headers, logs, network };
    lastSite = site;
    return site;
  }

  /** Lets background uploads finish (and moves the clock past any retry wait). */
  async function settle(cloud: CloudBackupService, advanceMs = 0) {
    clock.now = new Date(clock.now.getTime() + advanceMs);
    await cloud.processQueue();
  }

  /** The internet changes, as the monitor confirms it (two identical checks). */
  async function setInternet(site: { network: NetworkMonitor }, result: ProbeResult) {
    internet.result = result;
    await site.network.checkNow();
    await site.network.checkNow();
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let lastSite: any = null;
  async function eventually(check: () => Promise<boolean>, ms = 20_000) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (lastSite) console.log('DEBUG', JSON.stringify(await lastSite.cloud.status()), JSON.stringify(lastSite.network.status()), 'running=' + String(Boolean(lastSite.cloud.running)), await fs.readFile(join(lastSite.root, 'drug-store', 'cloud.json'), 'utf8').catch(() => 'none'), lastSite.logs.text().slice(-3000));
    throw new Error('timed out waiting');
  }

  beforeAll(async () => {
    google = new FakeGoogle();
    await google.start();
    prisma = createDatabaseClient(drugUrl);
    await wipe(prisma);
    key = await createBackupKey(PASSWORD, FAST);
  }, 60_000);
  afterAll(async () => {
    for (const root of roots) await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    await google.stop();
    await wipe(prisma);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    google.faults = { dropChunkNumber: 0, quota: false, corruptUpload: false, corruptDownload: false, omitSha256: false, unavailable: false, chunkDelayMs: 0 };
    internet.result = ONLINE;
    google.validRefreshTokens.add('refresh-token-1');
  });

  it('reports "not configured" without an OAuth client, and never claims a connection', async () => {
    const root = await tempRoot();
    const config = testConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: drugUrl, BACKUP_ROOT: root });
    const backups = new BackupService({ config, database: createDatabaseGateway(config, silentLogger), logger: silentLogger });
    const cloud = new CloudBackupService({ backups, edition: 'drug-store', logger: silentLogger });
    expect((await cloud.status()).state).toBe('not-configured');
    await expect(cloud.setCredentials('refresh-token-1')).rejects.toMatchObject({ code: 'CLOUD_NOT_CONFIGURED' });
    await expect(cloud.uploadNow()).rejects.toMatchObject({ code: 'CLOUD_NOT_CONFIGURED' });
  });

  it('connects, creates the edition\'s folders, uploads a verified backup and records it', async () => {
    const site = await installation(drugUrl, 'drug_store');
    expect((await site.cloud.status()).state).toBe('disconnected');
    await site.cloud.setCredentials('refresh-token-1');
    const status = await request(site.app).get('/api/v1/backups/cloud/status').set(site.headers);
    expect(status.body.data).toMatchObject({ state: 'connected', account: { email: 'owner.test@example.com' } });

    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    const after = await site.cloud.status();
    expect(after).toMatchObject({ pending: 0, failed: 0, uploaded: 1, folder: { ready: true, path: 'Retail POS Backups/Drug Store/Daily Backups' } });
    expect(after.lastUploadAt).not.toBeNull();
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');

    // Folders: Retail POS Backups / Drug Store / Daily Backups, and the file inside, byte for byte.
    const folders = [...google.files.values()].filter((file) => file.mimeType.endsWith('folder'));
    expect(folders.map((folder) => folder.name).sort()).toEqual(['Daily Backups', 'Drug Store', 'Retail POS Backups']);
    const uploaded = [...google.files.values()].find((file) => file.appProperties.backupId === backup.id)!;
    expect(uploaded.appProperties).toMatchObject({ edition: 'drug-store', posBackup: '1', sha256: backup.sha256 });
    const local = await fs.readFile(site.backups.paths.backupFile(`daily/${backup.id}.posbk`));
    expect(uploaded.content.equals(local)).toBe(true);
    // Only encrypted data leaves the computer.
    expect(uploaded.content.subarray(0, 8).toString()).toBe('POSBKUP1');
    expect(uploaded.content.includes(Buffer.from('INSERT INTO'))).toBe(false);
  });

  it('resumes an interrupted upload from the last confirmed byte, even after a restart', async () => {
    const site = await installation(drugUrl, 'drug_store', { chunkSize: 2048 });
    await site.cloud.setCredentials('refresh-token-1');
    await settle(site.cloud);
    google.counters.chunkStarts = [];
    google.counters.chunkRequests = 0;
    google.faults.dropChunkNumber = 3;
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    // A dropped connection pauses the upload (it is not a failure) and keeps its session.
    expect((await site.backups.get(backup.id)).cloud.status).toBe('paused');
    expect((await site.cloud.status()).lastError?.kind).toBe('network');
    google.faults.dropChunkNumber = 0;

    // The app restarts: a new process, same backup folder, same saved queue.
    const restarted = await installation(drugUrl, 'drug_store', { root: site.root, chunkSize: 2048 });
    await restarted.cloud.setCredentials('refresh-token-1');
    await settle(restarted.cloud, 2 * 60_000);
    expect((await restarted.backups.get(backup.id)).cloud.status).toBe('uploaded');
    // It continued from 4096 (two chunks Google had confirmed), it did not start again from 0.
    const afterDrop = google.counters.chunkStarts.slice(3);
    expect(afterDrop[0]).toBe(4096);
    expect(afterDrop).not.toContain(0);
    const uploaded = [...google.files.values()].find((file) => file.appProperties.backupId === backup.id)!;
    expect(uploaded.content.equals(await fs.readFile(restarted.backups.paths.backupFile(`daily/${backup.id}.posbk`)))).toBe(true);
  });

  it('keeps working offline and uploads when the connection comes back', async () => {
    const site = await installation(drugUrl, 'drug_store');
    // The monitor still believes the internet is up: only Google goes away.
    await setInternet(site, ONLINE);
    await site.cloud.setCredentials('refresh-token-1');
    await settle(site.cloud);
    await google.stop();
    // The backup itself is not held up by the missing connection.
    const started = Date.now();
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(backup.verification.level).toBe('integrity-verified');
    const offline = await site.cloud.status();
    expect(offline.pending).toBeGreaterThan(0);
    expect(offline.failed).toBe(0);
    expect(offline.lastError?.kind).toBe('network');
    expect(offline.nextAttemptAt).not.toBeNull();
    // The rest of the app is unaffected.
    expect((await request(site.app).get('/api/v1/products').set(site.headers)).status).toBe(200);

    await google.restart();
    // Each round asks Drive first; Drive could not be reached, so the upload was not even started (no backoff).
    expect((await site.backups.get(backup.id)).cloud.status).toBe('pending');
    expect(offline.drive).toMatchObject({ state: 'unavailable', message: 'Google Drive could not be reached.' });
    // The next round after Google answers again uploads it.
    await settle(site.cloud, 60_000);
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
  });

  it('never uploads the same backup twice', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    const sessions = google.counters.sessionsStarted;
    await site.cloud.uploadNow(backup.id);
    await settle(site.cloud);
    expect(google.counters.sessionsStarted).toBe(sessions);
    // Even if the local record is lost (say, a crash right after Google finished), the copy in Drive is found.
    await fs.rm(join(site.root, 'drug-store', 'cloud.json'));
    const fresh = await installation(drugUrl, 'drug_store', { root: site.root });
    await fresh.cloud.setCredentials('refresh-token-1');
    await settle(fresh.cloud);
    expect(google.counters.sessionsStarted).toBe(sessions);
    expect([...google.files.values()].filter((file) => file.appProperties.backupId === backup.id)).toHaveLength(1);
  });

  it('handles an expired access token by refreshing it', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    await settle(site.cloud);
    google.expireAccessTokens();
    const before = google.counters.tokenRequests;
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    expect(google.counters.tokenRequests).toBeGreaterThan(before);
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
  });

  it('asks to reconnect when access was revoked, keeps the backups queued, and resumes after reconnecting', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    await settle(site.cloud);
    google.revoke('refresh-token-1');
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    expect((await site.cloud.status()).state).toBe('reconnect-needed');
    expect((await request(site.app).post('/api/v1/backups/cloud/upload').set(site.headers).send({})).body.code).toBe('CLOUD_RECONNECT_NEEDED');
    google.validRefreshTokens.add('refresh-token-2');
    await site.cloud.setCredentials('refresh-token-2');
    await settle(site.cloud, 2 * 60_000);
    expect((await site.cloud.status()).state).toBe('connected');
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
  });

  it('reports a full Drive clearly and waits hours, not seconds, before trying again', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    await settle(site.cloud);
    google.faults.quota = true;
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    const status = await site.cloud.status();
    expect(status.lastError).toMatchObject({ kind: 'quota', message: expect.stringMatching(/Google Drive is full/) });
    expect(status.drive.state).toBe('quota-exceeded');
    expect(status.network.state).not.toBe('offline');
    expect(new Date(status.nextAttemptAt!).getTime() - clock.now.getTime()).toBeGreaterThan(5 * 3_600_000);
    // The owner frees space and retries by hand.
    google.faults.quota = false;
    expect((await request(site.app).post('/api/v1/backups/cloud/retry').set(site.headers)).status).toBe(200);
    await settle(site.cloud);
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
  });

  it('rejects a copy that arrived damaged, removes it from Drive and uploads again', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    await settle(site.cloud);
    google.faults.corruptUpload = true;
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    expect((await site.backups.get(backup.id)).cloud).toMatchObject({ status: 'failed', message: expect.stringMatching(/did not match/) });
    expect([...google.files.values()].filter((file) => file.appProperties.backupId === backup.id)).toHaveLength(0);
    google.faults.corruptUpload = false;
    await settle(site.cloud, 2 * 60_000);
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
  });

  it('checks uploads with MD5 when Google gives no SHA-256', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    google.faults.omitSha256 = true;
    const backup = await site.backups.backupNow('manual');
    await settle(site.cloud);
    expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
  });

  describe('restoring from Google Drive', () => {
    it('lists only this edition\'s backups and refuses files from anywhere else', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      await site.backups.backupNow('manual');
      await settle(site.cloud);
      const ourFolder = [...google.files.values()].find((file) => file.appProperties.posFolder === 'daily:drug-store')!;
      // A file in our folder that claims another edition, and an Agro file in the Agro folder.
      const foreign = google.addFile({ name: 'x.posbk', parents: [ourFolder.id], content: Buffer.from('POSBKUP1 not really'), appProperties: { posBackup: '1', edition: 'agro-chemicals', sha256: 'a'.repeat(64) } });
      const agroFolder = google.addFile({ name: 'Daily Backups', mimeType: 'application/vnd.google-apps.folder', parents: ['root'], content: Buffer.alloc(0), appProperties: { posFolder: 'daily:agro-chemicals' } });
      const agroFile = google.addFile({ name: 'ag.posbk', parents: [agroFolder.id], content: Buffer.from('x'), appProperties: { posBackup: '1', edition: 'agro-chemicals', sha256: 'a'.repeat(64) } });
      const listed = await request(site.app).get('/api/v1/backups/cloud/backups').set(site.headers);
      expect(listed.body.data.every((item: { edition: string }) => item.edition === 'drug-store')).toBe(true);
      expect(listed.body.data.map((item: { fileId: string }) => item.fileId)).not.toContain(foreign.id);
      expect((await request(site.app).post('/api/v1/backups/cloud/restore/preflight').set(site.headers).send({ fileId: agroFile.id })).body.code).toBe('CLOUD_FILE_NOT_ALLOWED');
      expect((await request(site.app).post('/api/v1/backups/cloud/restore/preflight').set(site.headers).send({ fileId: foreign.id })).body.code).toBe('BACKUP_EDITION_MISMATCH');
      expect((await request(site.app).post('/api/v1/backups/cloud/restore/preflight').set(site.headers).send({ fileId: '../../etc/passwd' })).status).toBe(400);
    });

    it('detects a backup damaged in the cloud', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      const backup = await site.backups.backupNow('manual');
      await settle(site.cloud);
      const fileId = (await site.backups.store.manifest(backup.id))!.cloud.fileId!;
      google.faults.corruptDownload = true;
      const result = await request(site.app).post('/api/v1/backups/cloud/restore/preflight').set(site.headers).send({ fileId });
      expect(result.body.code).toBe('BACKUP_DAMAGED');
    });

    it('restores on a replacement computer with the Google account and the recovery password only', async () => {
      // The shop's computer, with data, backed up to Drive.
      const shop = await installation(drugUrl, 'drug_store');
      await shop.cloud.setCredentials('refresh-token-1');
      await request(shop.app).post('/api/v1/products').set(shop.headers).send({ name: 'Cloud Product', sku: 'CLOUD-1', costPrice: '1', sellingPrice: '2', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
      const backup = await shop.backups.backupNow('manual');
      await settle(shop.cloud);
      const foldersBefore = [...google.files.values()].filter((file) => file.mimeType.endsWith('folder')).length;

      // The computer is lost. A new one: new backup folder, no backup key, an empty database.
      await wipe(prisma);
      const replacement = await installation(drugUrl, 'drug_store', { withKey: false });
      await replacement.cloud.setCredentials('refresh-token-1');
      const listed = await request(replacement.app).get('/api/v1/backups/cloud/backups').set(replacement.headers);
      const entry = listed.body.data.find((item: { backupId: string }) => item.backupId === backup.id);
      expect(entry).toBeTruthy();
      // The existing Drive folders were found, not created again.
      expect([...google.files.values()].filter((file) => file.mimeType.endsWith('folder')).length).toBe(foldersBefore);

      const wrong = await request(replacement.app).post('/api/v1/backups/cloud/restore/preflight').set(replacement.headers).send({ fileId: entry.fileId, password: 'Wrong-Pass-20261' });
      expect(wrong.body.code).toBe('BACKUP_WRONG_PASSWORD');
      const preflight = await request(replacement.app).post('/api/v1/backups/cloud/restore/preflight').set(replacement.headers).send({ fileId: entry.fileId, password: PASSWORD });
      expect(preflight.status).toBe(200);
      expect(preflight.body.data.backup).toMatchObject({ source: 'cloud', edition: 'drug-store' });
      // The existing restore takes over: safety backup (needs the key on this computer), scratch test, replace.
      replacement.backups.setKey(key);
      const started = await request(replacement.app).post('/api/v1/backups/restore').set(replacement.headers).send({ token: preflight.body.data.token, confirmation: 'RESTORE' });
      expect(started.body).toMatchObject({ success: true });
      let job;
      for (let i = 0; i < 600; i += 1) {
        job = (await request(replacement.app).get('/api/v1/backups/restore/job').set(clientHeaders)).body.data;
        if (job?.state !== 'running') break;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(job.state).toBe('succeeded');
      expect((await prisma.product.findMany({ select: { sku: true } })).map((row) => row.sku)).toContain('CLOUD-1');
    });
  });

  it('keeps tokens out of responses and logs, and requires the owner', async () => {
    const site = await installation(drugUrl, 'drug_store');
    await site.cloud.setCredentials('refresh-token-1');
    await site.backups.backupNow('manual');
    await settle(site.cloud);
    const status = await request(site.app).get('/api/v1/backups/cloud/status').set(site.headers);
    const text = JSON.stringify(status.body) + site.logs.text() + (await fs.readFile(join(site.root, 'drug-store', 'cloud.json'), 'utf8'));
    expect(text).not.toContain('refresh-token-1');
    expect(text).not.toMatch(/access-[0-9a-f]{12}/);
    for (const [method, path] of [['get', '/api/v1/backups/cloud/status'], ['post', '/api/v1/backups/cloud/upload'], ['get', '/api/v1/backups/cloud/backups'], ['post', '/api/v1/backups/cloud/restore/preflight']] as const) {
      expect((await request(site.app)[method](path).set(clientHeaders).send({})).status).toBe(401);
    }
  });

  describe('network monitoring and automatic synchronisation (Task 20)', () => {
    const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
    /** A product with stock, ready to sell (unique SKU per call). */
    async function stockedProduct(site: { app: Parameters<typeof request>[0]; headers: Record<string, string> }) {
      const sku = `NET-${randomUUID().slice(0, 8)}`;
      const created = await request(site.app).post('/api/v1/products').set(site.headers).send({ name: `Net Product ${sku}`, sku, costPrice: '1.00', sellingPrice: '2.00', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
      expect(created.status, JSON.stringify(created.body)).toBe(201);
      const received = await request(site.app).post('/api/v1/inventory/receive').set(site.headers).send({ receivedDate: today(), lines: [{ productId: created.body.data.id, quantity: 50, unitCost: '1.00' }] });
      expect(received.status, JSON.stringify(received.body)).toBeLessThan(300);
      return created.body.data.id as string;
    }
    const sell = (site: { app: Parameters<typeof request>[0]; headers: Record<string, string> }, productId: string) =>
      request(site.app).post('/api/v1/sales').set(site.headers).send({ clientRequestId: randomUUID(), lines: [{ productId, quantity: 1 }], payment: { method: 'cash', amountReceived: '5' }, expectedTotal: '2.00' });

    it('tells the internet and Google Drive apart: internet up but the Drive API down keeps backups queued', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await setInternet(site, ONLINE);
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      google.faults.unavailable = true;
      const sessions = google.counters.sessionsStarted;
      const backup = await site.backups.backupNow('manual');
      await settle(site.cloud, 11 * 60_000);
      const status = await site.cloud.status();
      expect(status.network.state).toBe('online');
      expect(status.drive).toMatchObject({ state: 'unavailable', message: expect.stringMatching(/temporarily unavailable/) });
      expect(status.pending + status.failed).toBe(1);
      expect(['pending', 'failed']).toContain((await site.backups.get(backup.id)).cloud.status);
      expect(google.counters.sessionsStarted).toBe(sessions);
      // Drive answers again: the next round checks it and uploads.
      google.faults.unavailable = false;
      await settle(site.cloud, 2 * 60_000);
      expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
      expect((await site.cloud.status()).drive.state).toBe('available');
    }, 90_000);

    it('expired access: uploads wait for reconnection, are not retried in a loop, the owner is told once', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      google.revoke('refresh-token-1');
      const first = await site.backups.backupNow('manual');
      await settle(site.cloud);
      const second = await site.backups.backupNow('manual');
      const status = await site.cloud.status();
      expect(status).toMatchObject({ state: 'reconnect-needed', authRequired: 2, pending: 0, drive: { state: 'auth-required' } });
      expect((await site.backups.get(first.id)).cloud.status).toBe('auth-required');
      expect((await site.backups.get(second.id)).cloud.status).toBe('auth-required');
      // Hours pass: nothing asks Google again until the owner reconnects.
      const tokenRequests = google.counters.tokenRequests;
      await settle(site.cloud, 3 * 3_600_000);
      await settle(site.cloud, 3 * 3_600_000);
      expect(google.counters.tokenRequests).toBe(tokenRequests);
      const notices = (await site.backups.history(100)).filter((entry) => /needs to be connected again/.test(entry.message));
      expect(notices).toHaveLength(1);
      // Reconnected through Settings: both upload.
      google.validRefreshTokens.add('refresh-token-3');
      await site.cloud.setCredentials('refresh-token-3');
      await settle(site.cloud);
      expect((await site.backups.get(first.id)).cloud.status).toBe('uploaded');
      expect((await site.backups.get(second.id)).cloud.status).toBe('uploaded');
      expect(await site.cloud.status()).toMatchObject({ state: 'connected', authRequired: 0, drive: { state: 'available' } });
    }, 90_000);

    it('backups made offline wait in the queue without trying Google, then all upload by themselves when the internet returns', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      await setInternet(site, OFFLINE);
      await google.stop();
      const before = { tokens: google.counters.tokenRequests, sessions: google.counters.sessionsStarted, chunks: google.counters.chunkRequests };
      const made = [await site.backups.backupNow('manual'), await site.backups.backupNow('manual'), await site.backups.backupNow('manual')];
      await settle(site.cloud, 5 * 60_000);
      const offline = await site.cloud.status();
      expect(offline.network).toMatchObject({ state: 'offline', reason: 'no-network' });
      expect(offline.pending).toBe(3);
      for (const backup of made) expect((await site.backups.get(backup.id)).cloud.status).toBe('pending');
      // Nothing was attempted while offline.
      expect({ tokens: google.counters.tokenRequests, sessions: google.counters.sessionsStarted, chunks: google.counters.chunkRequests }).toEqual(before);

      await google.restart();
      await setInternet(site, ONLINE); // no settle(): the monitor's change event starts the uploads
      await eventually(async () => (await site.cloud.status()).uploaded >= 3 && (await site.cloud.status()).pending === 0);
      for (const backup of made) expect((await site.backups.get(backup.id)).cloud.status).toBe('uploaded');
      expect(google.counters.sessionsStarted - before.sessions).toBe(3);
      for (const backup of made) expect([...google.files.values()].filter((file) => file.appProperties.backupId === backup.id)).toHaveLength(1);
    }, 90_000);

    it('connection lost halfway: the upload pauses with its session and resumes from the last confirmed byte when the internet is back', async () => {
      const site = await installation(drugUrl, 'drug_store', { chunkSize: 2048 });
      await setInternet(site, ONLINE);
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      google.counters.chunkStarts = [];
      google.counters.chunkRequests = 0;
      google.faults.dropChunkNumber = 3;
      const backup = await site.backups.backupNow('manual');
      await settle(site.cloud);
      expect((await site.backups.get(backup.id)).cloud.status).toBe('paused');
      const job = JSON.parse(await fs.readFile(join(site.root, 'drug-store', 'cloud.json'), 'utf8')).jobs[backup.id];
      expect(job).toMatchObject({ status: 'paused', offset: 4096, attempts: 0, lastErrorKind: 'network' });
      expect(job.sessionUri).toMatch(/upload_id=/);
      google.faults.dropChunkNumber = 0;
      // The monitor sees the internet drop and return; no clock change needed.
      await setInternet(site, OFFLINE);
      await setInternet(site, ONLINE);
      await eventually(async () => (await site.backups.get(backup.id)).cloud.status === 'uploaded');
      expect(google.counters.chunkStarts.slice(3)[0]).toBe(4096);
    }, 90_000);

    it('app or computer restarted during an upload: the queue survives, the upload resumes, nothing is made or uploaded twice', async () => {
      const site = await installation(drugUrl, 'drug_store', { chunkSize: 2048 });
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      google.counters.chunkStarts = [];
      google.counters.chunkRequests = 0;
      google.faults.dropChunkNumber = 3;
      const interrupted = await site.backups.backupNow('manual');
      await settle(site.cloud);
      google.faults.dropChunkNumber = 0;
      await setInternet(site, OFFLINE);
      const waiting = await site.backups.backupNow('manual');
      // The process stopped mid-upload (power cut): the record still says "uploading".
      const file = join(site.root, 'drug-store', 'cloud.json');
      const saved = JSON.parse(await fs.readFile(file, 'utf8'));
      saved.jobs[interrupted.id].status = 'uploading';
      await fs.writeFile(file, JSON.stringify(saved));
      const backupsBefore = (await site.backups.list()).length;
      const sessionsBefore = google.counters.sessionsStarted;

      // Restart: a new process on the same folders.
      const restarted = await installation(drugUrl, 'drug_store', { root: site.root, chunkSize: 2048 });
      const queue = JSON.parse(await fs.readFile(file, 'utf8')).jobs;
      expect(queue[interrupted.id]).toMatchObject({ status: 'pending', offset: 4096 });
      expect(queue[waiting.id]).toMatchObject({ status: 'pending' });
      await restarted.cloud.setCredentials('refresh-token-1');
      await settle(restarted.cloud);
      expect((await restarted.backups.get(interrupted.id)).cloud.status).toBe('uploaded');
      expect((await restarted.backups.get(waiting.id)).cloud.status).toBe('uploaded');
      // The interrupted one continued its session; only the waiting one needed a new session.
      expect(google.counters.sessionsStarted - sessionsBefore).toBe(1);
      expect(google.counters.chunkStarts.slice(3)[0]).toBe(4096);
      expect((await restarted.backups.list()).length).toBe(backupsBefore);
      for (const backup of [interrupted, waiting]) expect([...google.files.values()].filter((item) => item.appProperties.backupId === backup.id)).toHaveLength(1);
    }, 90_000);

    it('a local backup file that has gone missing is reported, not uploaded and not retried in a loop', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      await setInternet(site, OFFLINE);
      const backup = await site.backups.backupNow('manual');
      await fs.rm(site.backups.paths.backupFile(`daily/${backup.id}.posbk`));
      const sessions = google.counters.sessionsStarted;
      await setInternet(site, ONLINE);
      await site.cloud.processQueue();
      const summary = await site.backups.get(backup.id);
      expect(summary.cloud).toMatchObject({ status: 'failed', message: expect.stringMatching(/no longer on this computer/) });
      const job = JSON.parse(await fs.readFile(join(site.root, 'drug-store', 'cloud.json'), 'utf8')).jobs[backup.id];
      expect(job).toMatchObject({ lastErrorKind: 'missing', nextAttemptAt: null });
      await settle(site.cloud, 24 * 3_600_000);
      expect(google.counters.sessionsStarted).toBe(sessions);
      // At start-up the same is found without trying.
      const restarted = await installation(drugUrl, 'drug_store', { root: site.root });
      expect((await restarted.backups.get(backup.id)).cloud.status).toBe('failed');
    }, 90_000);

    it('a backup file whose checksum no longer matches is never uploaded', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      await setInternet(site, OFFLINE);
      const backup = await site.backups.backupNow('manual');
      const path = site.backups.paths.backupFile(`daily/${backup.id}.posbk`);
      const bytes = await fs.readFile(path);
      bytes[bytes.length - 20] = bytes[bytes.length - 20]! ^ 0xff;
      await fs.writeFile(path, bytes);
      const sessions = google.counters.sessionsStarted;
      await setInternet(site, ONLINE);
      await site.cloud.processQueue();
      expect((await site.backups.get(backup.id)).cloud).toMatchObject({ status: 'failed', message: expect.stringMatching(/no longer matches the checksum/) });
      expect(google.counters.sessionsStarted).toBe(sessions);
      expect([...google.files.values()].filter((file) => file.appProperties.backupId === backup.id)).toHaveLength(0);
      expect((await site.backups.history(20)).some((entry) => entry.type === 'cloud' && entry.outcome === 'failure' && /checksum/.test(entry.message))).toBe(true);
    }, 90_000);

    it('many simultaneous upload requests start one upload, and one file in Drive', async () => {
      const site = await installation(drugUrl, 'drug_store');
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      await setInternet(site, OFFLINE);
      const backup = await site.backups.backupNow('manual');
      const sessions = google.counters.sessionsStarted;
      await setInternet(site, ONLINE);
      await Promise.all([site.cloud.processQueue(), site.cloud.processQueue(), site.cloud.uploadNow(backup.id), site.cloud.uploadNow(), site.cloud.retryFailed(), site.cloud.processQueue()]);
      await eventually(async () => (await site.backups.get(backup.id)).cloud.status === 'uploaded');
      await settle(site.cloud);
      expect(google.counters.sessionsStarted - sessions).toBe(1);
      expect([...google.files.values()].filter((file) => file.appProperties.backupId === backup.id)).toHaveLength(1);
    }, 90_000);

    it('sales, stock and receipts keep working while an upload runs, and while offline', async () => {
      const site = await installation(drugUrl, 'drug_store', { chunkSize: 512 });
      await site.cloud.setCredentials('refresh-token-1');
      await settle(site.cloud);
      const productId = await stockedProduct(site);
      // A slow upload: about 200 ms per chunk.
      google.faults.chunkDelayMs = 200;
      await site.backups.backupNow('manual');
      const upload = site.cloud.processQueue();
      await eventually(async () => (await site.cloud.status()).progress !== null);
      const started = Date.now();
      const sale = await sell(site, productId);
      const receipt = await request(site.app).get(`/api/v1/sales/${sale.body.data.sale.id as string}`).set(site.headers);
      const product = await request(site.app).post('/api/v1/products').set(site.headers).send({ name: 'During Upload', sku: `UP-${randomUUID().slice(0, 8)}`, costPrice: '1', sellingPrice: '2', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false });
      const elapsed = Date.now() - started;
      expect(sale.status, JSON.stringify(sale.body)).toBe(201);
      expect(receipt.status).toBe(200);
      expect(receipt.body.data.receiptNumber).toBe(sale.body.data.sale.receiptNumber);
      expect(product.status).toBe(201);
      expect((await site.cloud.status()).progress).not.toBeNull(); // the upload was still running throughout
      expect(elapsed).toBeLessThan(3_000);
      google.faults.chunkDelayMs = 0;
      await upload;

      // Offline: checkout and the receipt's data need nothing from the internet.
      await setInternet(site, OFFLINE);
      await google.stop();
      const offlineSale = await sell(site, productId);
      expect(offlineSale.status, JSON.stringify(offlineSale.body)).toBe(201);
      expect((await request(site.app).get(`/api/v1/sales/${offlineSale.body.data.sale.id as string}`).set(site.headers)).status).toBe(200);
      await google.restart();
    }, 90_000);

    it('a slow internet check never holds up the shop, and the status route needs the app\'s secret', async () => {
      const site = await installation(drugUrl, 'drug_store');
      let release!: () => void;
      const hanging = new NetworkMonitor({ logger: silentLogger, probe: () => new Promise<ProbeResult>((resolve) => { release = () => resolve(ONLINE); }) });
      const app = createApp({ config: testConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: drugUrl, BACKUP_ROOT: site.root }), logger: silentLogger, database: createDatabaseGateway(testConfig({ DATABASE_URL: drugUrl }), silentLogger), backups: site.backups, cloud: site.cloud, network: hanging });
      const check = hanging.checkNow();
      const started = Date.now();
      const status = await request(app).get('/api/v1/network/status').set(clientHeaders);
      const health = await request(app).get('/api/v1/health').set(clientHeaders);
      expect(Date.now() - started).toBeLessThan(2_000);
      expect(status.body.data).toMatchObject({ state: 'checking', reason: null });
      expect(health.status).toBe(200);
      release();
      await check;
      expect((await request(app).get('/api/v1/network/status').set(clientHeaders)).body.data.state).toBe('online');
      expect((await request(app).get('/api/v1/network/status')).status).toBe(403);
    }, 90_000);
  });

});
