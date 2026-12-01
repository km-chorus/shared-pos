import { createHash, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { createApp } from './app.js';
import { createDatabaseGateway } from './database/database.js';
import { createBackupKey, readHeader } from './modules/backup/backup.crypto.js';
import { BackupService } from './modules/backup/backup.service.js';
import { CloudBackupService, EDITION_FOLDER } from './modules/backup/cloud/cloud.service.js';
import { clientHeaders, silentLogger, testConfig, isTestDatabaseUrl } from './test/helpers.js';

/**
 * The Supermarket edition (MartStock) end to end on its own throwaway database: the database is claimed
 * as SUPERMARKET, products follow the Supermarket rules, sales are numbered SM-…, and backups carry the
 * Supermarket edition and pass a full restore test. Runs when TEST_SUPER_DATABASE_URL points at a migrated
 * throwaway database whose name contains "test"; its data is deleted.
 */
const url = process.env.TEST_SUPER_DATABASE_URL?.trim() ?? '';
const enabled = isTestDatabaseUrl(url);
if (url && !enabled) throw new Error('TEST_SUPER_DATABASE_URL must be a file: URL whose name contains "test" (src/test/sqlite-setup.ts makes them).');

async function wipe(prisma: PrismaClient) {
  for (const table of ['auditLog', 'inventoryMovement', 'saleItemAllocation', 'payment', 'saleItem', 'sale', 'productBatch', 'product', 'documentCounter', 'session', 'user', 'businessSettings'] as const) {
    await (prisma[table] as unknown as { deleteMany: () => Promise<unknown> }).deleteMany();
  }
}

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

describe.skipIf(!enabled)('Supermarket edition (MartStock) on its own database', () => {
  let prisma: PrismaClient;
  let root: string;
  let backups: BackupService;
  let app: ReturnType<typeof createApp>;
  let headers: Record<string, string>;
  let database: ReturnType<typeof createDatabaseGateway>;

  beforeAll(async () => {
    prisma = createDatabaseClient(url);
    await wipe(prisma);
    root = await fs.mkdtemp(join(tmpdir(), 'pos-super-'));
    const config = testConfig({ BUSINESS_EDITION: 'supermarket', DATABASE_URL: url, BACKUP_ROOT: root, PRODUCT_IMAGES_DIR: join(root, 'photos') });
    database = createDatabaseGateway(config, silentLogger);
    backups = new BackupService({ config, database, logger: silentLogger, allowUsbOnSameDrive: true });
    await backups.init();
    backups.setKey(await createBackupKey('Recovery-Pass-2026', { N: 2 ** 14, r: 8, p: 1 }));
    app = createApp({ config, logger: silentLogger, database, backups, passwordAttempts: { windowMs: 60_000, max: 100 } });
    const setup = await request(app).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'mart.owner', displayName: 'Mart Owner', password: 'Owner-Pass-2026' });
    expect(setup.status, JSON.stringify(setup.body)).toBe(201);
    headers = { ...clientHeaders, authorization: `Bearer ${setup.body.data.session.token as string}` };
  }, 60_000);

  afterAll(async () => {
    await database?.disconnect();
    await wipe(prisma);
    await prisma.$disconnect();
    await fs.rm(root, { recursive: true, force: true });
  });

  it('claims the database as the Supermarket edition', async () => {
    expect(await prisma.businessSettings.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({ edition: 'SUPERMARKET', businessName: 'MartStock Supermarket' });
    const health = await request(app).get('/api/v1/health').set(clientHeaders);
    expect(health.body.data).toMatchObject({ edition: 'supermarket', database: 'connected' });
  });

  it('creates shop products with Supermarket rules and refuses other editions\' fields', async () => {
    const good = await request(app).post('/api/v1/products').set(headers).send({ name: 'Coca-Cola 330ml Can', sku: 'coke 330', barcode: '5449000000996', brand: 'Coca-Cola', costPrice: '4.20', sellingPrice: '6.00', unit: 'Can', reorderLevel: 24, trackBatches: false, trackExpiry: false });
    expect(good.status, JSON.stringify(good.body)).toBe(201);
    expect(good.body.data).toMatchObject({ sku: 'COKE-330', unit: 'Can', brand: 'Coca-Cola', genericName: null, productType: null });
    const medicine = await request(app).post('/api/v1/products').set(headers).send({ name: 'Paracetamol', sku: 'PCM-1', costPrice: '1', sellingPrice: '2', unit: 'Pack', reorderLevel: 1, trackBatches: false, trackExpiry: false, genericName: 'Paracetamol' });
    expect(medicine.status).toBe(400);
    const vial = await request(app).post('/api/v1/products').set(headers).send({ name: 'Wrong unit', sku: 'VIAL-1', costPrice: '1', sellingPrice: '2', unit: 'Vial', reorderLevel: 1, trackBatches: false, trackExpiry: false });
    expect(vial.status).toBe(400);
  });

  it('receives stock and sells it, numbering receipts SM-…, with exact stock and cost', async () => {
    const created = await request(app).post('/api/v1/products').set(headers).send({ name: 'Bread Loaf', sku: 'BREAD-1', costPrice: '9.00', sellingPrice: '12.00', unit: 'Loaf', reorderLevel: 5, trackBatches: false, trackExpiry: false });
    const productId = created.body.data.id as string;
    const received = await request(app).post('/api/v1/inventory/receive').set(headers).send({ receivedDate: today(), lines: [{ productId, quantity: 20, unitCost: '9.00' }] });
    expect(received.status, JSON.stringify(received.body)).toBeLessThan(300);
    const sale = await request(app).post('/api/v1/sales').set(headers).send({ clientRequestId: randomUUID(), lines: [{ productId, quantity: 3 }], payment: { method: 'cash', amountReceived: '40' }, expectedTotal: '36.00' });
    expect(sale.status, JSON.stringify(sale.body)).toBe(201);
    expect(sale.body.data.sale).toMatchObject({ receiptNumber: 'SM-000001', totalAmount: '36.00', changeGiven: '4.00' });
    expect(sale.body.data.sale.items[0]).toMatchObject({ quantity: 3, unitCost: '9.00' });
    const stock = await request(app).get(`/api/v1/inventory/products/${productId}`).set(headers);
    expect(JSON.stringify(stock.body.data)).toMatch(/"(available|onHand|quantity)[A-Za-z]*":17/);
  });

  it('records a product photo (names only), refuses names that do not match the photo, removes it, and audits both', async () => {
    const created = await request(app).post('/api/v1/products').set(headers).send({ name: 'Milo 400g', sku: 'MILO-400', costPrice: '38.00', sellingPrice: '45.00', unit: 'Tin', reorderLevel: 6, trackBatches: false, trackExpiry: false });
    const productId = created.body.data.id as string;
    expect(created.body.data.image).toBeNull();
    const sha = 'b'.repeat(64);
    const photo = { sha256: sha, fileName: `${sha}.jpg`, thumbFileName: `${sha}-thumb.jpg`, mimeType: 'image/jpeg', width: 800, height: 600, bytes: 52_000 };
    const saved = await request(app).put(`/api/v1/products/${productId}/image`).set(headers).send(photo);
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.image).toMatchObject({ fileName: `${sha}.jpg`, thumbFileName: `${sha}-thumb.jpg`, mimeType: 'image/jpeg', width: 800, height: 600 });
    expect((await request(app).get(`/api/v1/products/${productId}`).set(headers)).body.data.image.fileName).toBe(`${sha}.jpg`);
    expect((await request(app).get('/api/v1/products/image-files').set(headers)).body.data).toEqual(expect.arrayContaining([`${sha}.jpg`, `${sha}-thumb.jpg`]));
    for (const bad of [
      { ...photo, fileName: '../../secrets.jpg' },
      { ...photo, fileName: `${'c'.repeat(64)}.jpg` },
      { ...photo, thumbFileName: `${sha}-thumb.png` },
      { ...photo, sha256: 'not-a-hash' },
      { ...photo, bytes: 50 * 1024 * 1024 },
      { ...photo, path: 'C:/x.jpg' },
      { ...photo, mimeType: 'image/gif' },
      { ...photo, mimeType: 'image/png' },
      { ...photo, width: 4000 },
    ]) {
      expect((await request(app).put(`/api/v1/products/${productId}/image`).set(headers).send(bad)).status).toBe(400);
    }
    const png = 'd'.repeat(64);
    expect((await request(app).put(`/api/v1/products/${productId}/image`).set(headers).send({ ...photo, sha256: png, fileName: `${png}.webp`, thumbFileName: `${png}-thumb.webp`, mimeType: 'image/webp' })).body.data.image).toMatchObject({ mimeType: 'image/webp' });
    const removed = await request(app).delete(`/api/v1/products/${productId}/image`).set(headers);
    expect(removed.body.data.image).toBeNull();
    const audit = await prisma.auditLog.findMany({ where: { entityId: productId, action: { startsWith: 'product.image' } }, orderBy: { id: 'asc' } });
    expect(audit.map((row) => row.action)).toEqual(['product.image.set', 'product.image.set', 'product.image.remove']);
    expect((await request(app).put(`/api/v1/products/${productId}/image`).set(clientHeaders).send(photo)).status).toBe(401);
  });

  it('backs up as the Supermarket edition into its own folders, and the backup passes a full restore test', async () => {
    const backup = await backups.backupNow('manual');
    const manifest = (await backups.store.manifest(backup.id))!;
    expect(manifest.edition).toBe('supermarket');
    const file = backups.paths.backupFile(manifest.file);
    expect(file).toContain(join(root, 'supermarket'));
    expect((await readHeader(file)).header.edition).toBe('supermarket');
    const verified = await backups.verify(backup.id, 'restore-test');
    expect(verified.verification.level, verified.verification.message ?? '').toBe('restore-tested');
    expect(EDITION_FOLDER.supermarket).toBe('Supermarket');
    const cloud = new CloudBackupService({ backups, edition: 'supermarket', clientId: 'x.apps.googleusercontent.com', logger: silentLogger });
    expect((await cloud.status()).folder.path).toBe('Retail POS Backups/Supermarket/Daily Backups');
  }, 120_000);

  it('backs up product photos inside the encrypted backup and restores them with the products', async () => {
    const photos = join(root, 'photos');
    await fs.mkdir(photos, { recursive: true });
    /** A stored photo as the app writes it: named by the checksum of its bytes. */
    const store = async (bytes: Buffer, ext = 'jpg') => {
      const sha = createHash('sha256').update(bytes).digest('hex');
      await fs.writeFile(join(photos, `${sha}.${ext}`), bytes);
      await fs.writeFile(join(photos, `${sha}-thumb.${ext}`), bytes.subarray(0, 40));
      return { sha256: sha, fileName: `${sha}.${ext}`, thumbFileName: `${sha}-thumb.${ext}`, mimeType: ext === 'webp' ? 'image/webp' : 'image/jpeg', width: 1200, height: 900, bytes: bytes.length };
    };
    const make = async (name: string, sku: string) => (await request(app).post('/api/v1/products').set(headers).send({ name, sku, costPrice: '5.00', sellingPrice: '7.00', unit: 'Piece', reorderLevel: 2, trackBatches: false, trackExpiry: false })).body.data.id as string;
    const soapId = await make('Bath Soap', 'SOAP-1');
    const riceId = await make('Rice 5kg', 'RICE-5');
    const soap = await store(Buffer.from('soap picture '.repeat(300)));
    const rice = await store(Buffer.from('rice picture '.repeat(400)), 'webp');
    expect((await request(app).put(`/api/v1/products/${soapId}/image`).set(headers).send(soap)).status).toBe(200);
    expect((await request(app).put(`/api/v1/products/${riceId}/image`).set(headers).send(rice)).status).toBe(200);
    const originals = new Map(await Promise.all([soap.fileName, soap.thumbFileName, rice.fileName, rice.thumbFileName].map(async (name) => [name, await fs.readFile(join(photos, name))] as const)));

    // The backup carries all four files, checked; integrity and restore tests pass.
    const backup = await backups.backupNow('manual');
    const manifest = (await backups.store.manifest(backup.id))!;
    expect(manifest).toMatchObject({ images: 4, formatVersion: 3 });
    expect(manifest.verification.message).toMatch(/4 product photo files/);
    expect((await backups.verify(backup.id, 'integrity')).verification.message).toMatch(/4 product photo files/);
    expect((await backups.verify(backup.id, 'restore-test')).verification.level).toBe('restore-tested');
    // The photos are encrypted inside the file: no photo bytes appear in it.
    const raw = await fs.readFile(backups.paths.backupFile(manifest.file));
    expect(raw.includes(Buffer.from('soap picture soap picture'))).toBe(false);

    // Disaster: the photo folder is lost and a product loses its photo.
    await fs.rm(photos, { recursive: true, force: true });
    await request(app).delete(`/api/v1/products/${soapId}/image`).set(headers);

    // Restore: checks first, then the restore itself.
    const preflight = await backups.preflight({ backupId: backup.id });
    expect(preflight.checks.join(' ')).toMatch(/4 product photo files, each matching its checksum/);
    await backups.startRestore(preflight.token);
    let job = backups.restoreJob();
    for (let i = 0; i < 1200 && job?.state === 'running'; i += 1) { await new Promise((resolve) => setTimeout(resolve, 100)); job = backups.restoreJob(); }
    expect(job?.state, JSON.stringify(job)).toBe('succeeded');
    expect(JSON.stringify(job?.steps)).toMatch(/4 product photo files restored \(4 new on this computer\)/);

    // Every photo is back, byte for byte, and the products point at them again.
    for (const [name, bytes] of originals) expect(await fs.readFile(join(photos, name))).toEqual(bytes);
    const restored = await prisma.product.findMany({ where: { id: { in: [soapId, riceId] } }, select: { id: true, imageFileName: true, imageThumbFileName: true, imageMimeType: true } });
    expect(restored.find((row) => row.id === soapId)).toMatchObject({ imageFileName: soap.fileName, imageThumbFileName: soap.thumbFileName, imageMimeType: 'image/jpeg' });
    expect(restored.find((row) => row.id === riceId)).toMatchObject({ imageFileName: rice.fileName, imageMimeType: 'image/webp' });
    // No staging copies are left behind.
    expect((await fs.readdir(backups.paths.folder('staging'))).filter((name) => name.startsWith('photos-'))).toEqual([]);
  }, 180_000);
});
