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
import { FakeGoogle } from './test/fakeGoogle.js';
import { clientHeaders, memoryLogger, silentLogger, testConfig } from './test/helpers.js';

/**
 * Google Drive backups against a local fake of Google's OAuth and Drive endpoints (test/fakeGoogle.ts) and a
 * real MySQL test database for the backups themselves. Runs when TEST_DATABASE_URL and TEST_AGRO_DATABASE_URL
 * point at throwaway databases whose names contain "test". No real Google account is used.
 */
const drugUrl = process.env.TEST_DATABASE_URL?.trim() ?? '';
const agroUrl = process.env.TEST_AGRO_DATABASE_URL?.trim() ?? '';
const usable = (url: string) => url.startsWith('mysql://') && /test/i.test(new URL(url).pathname);
const FAST = { N: 2 ** 14, r: 8, p: 1 };
const PASSWORD = 'Recovery-Pass-2026';
const CLIENT_ID = '123456789-test.apps.googleusercontent.com';

async function wipe(prisma: PrismaClient) {
  for (const table of ['auditLog', 'inventoryMovement', 'saleItemAllocation', 'payment', 'saleItem', 'sale', 'productBatch', 'product', 'documentCounter', 'session', 'user', 'businessSettings'] as const) {
    await (prisma[table] as unknown as { deleteMany: () => Promise<unknown> }).deleteMany();
  }
}

describe.skipIf(!usable(drugUrl) || !usable(agroUrl))('Google Drive backups (fake Google, real MySQL)', () => {
  let google: FakeGoogle;
  let prisma: PrismaClient;
  let key: BackupKey;
  const clock = { now: new Date() };

  /** An installation: its backup folder, backup service, Drive service and API. */
  async function installation(url: string, setting: 'drug_store' | 'agro_chemicals', options: { root?: string; withKey?: boolean; chunkSize?: number } = {}) {
    const root = options.root ?? (await fs.mkdtemp(join(tmpdir(), 'pos-cloud-')));
    const config = testConfig({ BUSINESS_EDITION: setting, DATABASE_URL: url, BACKUP_ROOT: root, GOOGLE_OAUTH_CLIENT_ID: CLIENT_ID, GOOGLE_API_BASE_URL: google.baseUrl });
    const database = createDatabaseGateway(config, silentLogger);
    const logs = memoryLogger(config);
    const backups = new BackupService({ config, database, logger: logs.logger, allowUsbOnSameDrive: true, now: () => clock.now });
    await backups.init();
    if (options.withKey !== false) backups.setKey(key);
    const cloud = new CloudBackupService({ backups, edition: config.edition, clientId: CLIENT_ID, baseUrl: google.baseUrl, logger: logs.logger, now: () => clock.now, chunkSize: options.chunkSize ?? 4096 });
    const app = createApp({ config, logger: logs.logger, database, backups, cloud, passwordAttempts: { windowMs: 60_000, max: 1000 } });
    const state = await request(app).get('/api/v1/auth/state').set(clientHeaders);
    const signIn = state.body.data.ownerExists
      ? await request(app).post('/api/v1/auth/login').set(clientHeaders).send({ username: 'cloud.owner', password: 'Owner-Pass-2026' })
      : await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'cloud.owner', displayName: 'Cloud Owner', password: 'Owner-Pass-2026' });
    const headers = { ...clientHeaders, authorization: `Bearer ${signIn.body.data.session.token as string}` };
    return { root, backups, cloud, app, headers, logs };
  }

  /** Lets background uploads finish (and moves the clock past any retry wait). */
  async function settle(cloud: CloudBackupService, advanceMs = 0) {
    clock.now = new Date(clock.now.getTime() + advanceMs);
    await cloud.processQueue();
  }

  beforeAll(async () => {
    google = new FakeGoogle();
    await google.start();
    prisma = createDatabaseClient(drugUrl);
    await wipe(prisma);
    key = await createBackupKey(PASSWORD, FAST);
  }, 60_000);
  afterAll(async () => {
    await google.stop();
    await wipe(prisma);
    await prisma.$disconnect();
  });
  beforeEach(() => {
    google.faults = { dropChunkNumber: 0, quota: false, corruptUpload: false, corruptDownload: false, omitSha256: false };
    google.validRefreshTokens.add('refresh-token-1');
  });

  it('reports "not configured" without an OAuth client, and never claims a connection', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'pos-cloud-'));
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
    expect((await site.backups.get(backup.id)).cloud.status).toBe('failed');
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
    expect(offline.failed).toBeGreaterThan(0);
    expect(offline.lastError?.kind).toBe('network');
    expect(offline.nextAttemptAt).not.toBeNull();
    // The rest of the app is unaffected.
    expect((await request(site.app).get('/api/v1/products').set(site.headers)).status).toBe(200);

    await google.restart();
    // Not before the retry time...
    await settle(site.cloud);
    expect((await site.backups.get(backup.id)).cloud.status).toBe('failed');
    // ...then automatically.
    await settle(site.cloud, 2 * 60_000);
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
});
