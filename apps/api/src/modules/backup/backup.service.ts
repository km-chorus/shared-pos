import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, promises as fs } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, parse as parsePath, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Logger } from 'pino';
import { sqliteFilePath } from '@pos/database';
import type { BackupStatusDto, BackupSummaryDto, BusinessEdition, RestoreJobDto, RestorePreflightDto } from '@pos/shared-types';
import type { DatabaseGateway } from '../../database/database.js';
import { EDITION_LABEL, EDITION_TO_DB } from '../../database/edition-guard.js';
import {
  applyMigrationsToFileAsync, checkDatabaseFileAsync, copyDatabaseInto, CopyStuckError, integrityReportAsync, removeDatabaseFiles, shippedMigrations, SQLITE_HEADER, withDatabase, type Migration,
} from '../../database/sqlite-file.js';
import { AppError } from '../../http/errors.js';
import {
  BackupAuthError, BackupFormatError, decryptFile, encryptToFile, FORMAT_VERSION, keyFromPassword, keyIdOf, MYSQL_BACKUP_MESSAGE, MYSQL_FORMATS, PHOTO_NAME, readHeader, sameDigest, sha256File,
  type BackupHeader, type BackupImageEntry, type BackupImageSource, type BackupKey,
} from './backup.crypto.js';
import { decide, localDate, MAX_ATTEMPTS, RETRY_DELAY_MS } from './backup.schedule.js';
import { acquireLock, BackupPaths, BackupStore, defaultBackupRoot, isInside, writeJsonAtomic, type BackupConfig, type BackupKind, type BackupManifest } from './backup.store.js';

/**
 * The backup system for this installation's edition. Runs inside the local API process; Electron main only
 * provides the key (protected by Windows) and the folder and file pickers.
 *
 * A backup is a consistent copy of the SQLite database file (VACUUM INTO, taken while the till keeps working)
 * and the product photos, encrypted into one .posbk file (format 3, see backup.crypto.ts). Before a backup is
 * reported it is decrypted again and the copy inside is compared byte for byte with the one that was checked.
 *
 * A restore never writes into the live database until the very end: the backup is decrypted to a separate file,
 * brought up to this version's schema and checked there; only then is its content copied into the live database
 * with SQLite's online backup, as one transaction (all the old data or all the new, never a mixture). A plain copy
 * of the previous data is kept until the restored data has passed its checks.
 *
 * Every operation that reads or replaces the whole database runs one at a time (an in-process guard plus a
 * lock file shared with any other copy of the app). A restore puts the API in maintenance mode: every request
 * that could change data is refused, and while the file is swapped the database is closed to every request.
 */

export interface BackupServiceOptions {
  config: { DATABASE_URL?: string | undefined; edition: BusinessEdition; BACKUP_ROOT?: string | undefined; MIGRATIONS_DIR?: string | undefined; PRODUCT_IMAGES_DIR?: string | undefined; APP_VERSION: string };
  database: DatabaseGateway;
  logger: Logger;
  now?: () => Date;
  /** Tests only: allow a "USB" folder on the same drive as the backups. */
  allowUsbOnSameDrive?: boolean;
  /** Time limits for the restore's steps (tests use short ones). */
  restoreLimits?: Partial<RestoreLimits>;
}

/**
 * How long each restore step may take before it is stopped. Generous (a large shop's database takes minutes, not
 * hours); they exist so a step that hangs ends the restore cleanly, with the data as it was, instead of leaving
 * the app in maintenance for good. The copy into the live database is limited by progress instead: it is
 * cancelled when it makes none for `copyStallMs` (cancelling leaves the live database unchanged).
 */
export interface RestoreLimits { safetyBackupMs: number; checkMs: number; copyStallMs: number; reconnectMs: number; photosMs: number }
const DEFAULT_RESTORE_LIMITS: RestoreLimits = { safetyBackupMs: 20 * 60_000, checkMs: 15 * 60_000, copyStallMs: 2 * 60_000, reconnectMs: 2 * 60_000, photosMs: 15 * 60_000 };

/** `work`, or an error naming the step if it takes longer than `ms`. The work itself is not interrupted. */
async function limit<T>(work: Promise<T>, ms: number, step: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`${step} took longer than ${Math.round(ms / 1000)} s and was stopped.`)), ms); });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const MARKER = '.medstock-agrostock-backup.json';
const EDITION_CODE: Record<BusinessEdition, string> = { 'drug-store': 'ds', 'agro-chemicals': 'ag', supermarket: 'sm' };
const PREFLIGHT_TTL_MS = 15 * 60_000;
const RESTORE_STEPS = ['Pause changes', 'Safety backup of the current data', 'Prepare and check the backup\'s data', 'Replace the data', 'Check the restored data', 'Resume'] as const;
const DEFAULT_MIGRATIONS = fileURLToPath(new URL('../../../../../packages/database/prisma/migrations', import.meta.url));

const busy = (message: string) => new AppError(409, 'BACKUP_BUSY', message);
const mysqlBackup = () => new AppError(409, 'BACKUP_FORMAT_MYSQL', MYSQL_BACKUP_MESSAGE);

interface Preflight {
  token: string;
  /** The private copy of the .posbk file that was checked (its photos are read from it during the restore). */
  staged: string;
  /** The backup's database, decrypted, brought up to date and checked: the file that will be put in place. */
  prepared: string;
  header: BackupHeader;
  key: BackupKey;
  missing: Migration[];
  expiresAt: number;
  dto: RestorePreflightDto;
}

/**
 * Written before the live data is replaced; tells start-up how to put things back if the app stops part-way:
 * from the plain copy of the previous data (previousFile) if it is there and sound, otherwise the safety backup.
 */
interface Journal { startedAt: string; safetyBackupId: string; jobId: string; previousFile?: string | undefined }

/** Is the start of a file SQLite's header? */
async function looksLikeSqlite(file: string): Promise<boolean> {
  const handle = await fs.open(file, 'r');
  try {
    const head = Buffer.alloc(SQLITE_HEADER.length);
    await handle.read(head, 0, head.length, 0);
    return head.equals(SQLITE_HEADER);
  } finally {
    await handle.close();
  }
}

export class BackupService {
  readonly paths: BackupPaths;
  readonly store: BackupStore;
  maintenance = false;
  private key: BackupKey | null = null;
  private running: BackupStatusDto['running'] = null;
  private preflights = new Map<string, Preflight>();
  private job: RestoreJobDto | null = null;
  private interrupted: Journal | null = null;
  private inUse = new Set<string>();
  /** Google Drive uploads (Task 16C), attached after construction. */
  private cloud: { wanted: boolean; enqueue(manifest: BackupManifest): Promise<void>; processQueue(): Promise<void> } | null = null;
  private activeWrites = 0;
  private timer: NodeJS.Timeout | null = null;
  private readonly now: () => Date;
  private readonly limits: RestoreLimits;

  constructor(private readonly options: BackupServiceOptions) {
    this.limits = { ...DEFAULT_RESTORE_LIMITS, ...options.restoreLimits };
    this.paths = new BackupPaths(options.config.BACKUP_ROOT ?? defaultBackupRoot(), options.config.edition);
    this.store = new BackupStore(this.paths);
    this.now = options.now ?? (() => new Date());
  }

  /* ---------- Start-up, key, maintenance ---------- */

  async init(): Promise<void> {
    await this.paths.ensure();
    const journal = await fs.readFile(this.journalFile(), 'utf8').then((text) => JSON.parse(text) as Journal).catch(() => null);
    // Leftovers of a run that stopped part-way are never backups: remove them (but not the file an interrupted
    // restore set aside, which recovery puts back).
    for (const folder of ['tmp', 'staging'] as const) {
      for (const name of await fs.readdir(this.paths.folder(folder)).catch(() => [] as string[])) {
        const path = join(this.paths.folder(folder), name);
        if (name.startsWith('failed-') || (journal?.previousFile && resolve(path) === resolve(journal.previousFile))) continue;
        await fs.rm(path, { force: true, recursive: true }).catch(() => undefined);
      }
    }
    if (journal) {
      // A restore stopped while replacing data. Writes stay blocked until the previous data is put back.
      this.interrupted = journal;
      this.maintenance = true;
      this.options.logger.error({ safetyBackupId: journal.safetyBackupId }, 'A restore was interrupted; data changes are paused until recovery');
    }
  }

  attachCloud(cloud: NonNullable<BackupService['cloud']>): void {
    this.cloud = cloud;
  }

  /** Files being uploaded elsewhere are protected from retention while it runs. */
  markInUse(id: string): void { this.inUse.add(id); }
  releaseInUse(id: string): void { this.inUse.delete(id); }

  setKey(key: BackupKey): void {
    if (key.kek.length !== 32 || keyIdOf(key.kek) !== key.keyId) throw new AppError(400, 'BACKUP_KEY_INVALID', 'The backup key is not valid.');
    this.key = key;
  }

  hasKey(): boolean {
    return this.key !== null;
  }

  /** Middleware hook: counts requests that may write, so a restore can wait for them to finish. */
  trackWrite(): () => void {
    this.activeWrites += 1;
    let done = false;
    return () => { if (!done) { done = true; this.activeWrites -= 1; } };
  }

  private async waitForWrites(): Promise<void> {
    const until = Date.now() + 30_000;
    while (this.activeWrites > 0 && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 100));
  }

  private journalFile() { return join(this.paths.dir, 'restore-journal.json'); }
  /** The live database file. */
  private databaseFile(): string {
    if (!this.options.config.DATABASE_URL) throw new AppError(503, 'DATABASE_UNAVAILABLE', 'The database connection is not configured.');
    return sqliteFilePath(this.options.config.DATABASE_URL);
  }
  private requireKey(): BackupKey {
    if (!this.key) throw new AppError(409, 'BACKUP_KEY_MISSING', 'Set a backup recovery password in Settings before backups can run.');
    return this.key;
  }
  private log(type: Parameters<BackupStore['log']>[0]['type'], outcome: 'success' | 'failure' | 'info', message: string, backupId?: string) {
    this.options.logger[outcome === 'failure' ? 'warn' : 'info']({ backupType: type, backupId }, message);
    return this.store.log({ type, outcome, message, ...(backupId ? { backupId } : {}) });
  }

  /** One operation at a time, here and across app instances. */
  private async exclusive<T>(operation: NonNullable<BackupStatusDto['running']>['operation'], work: () => Promise<T>): Promise<T> {
    if (this.running) throw busy(this.running.operation === 'restore' ? 'A restore is running. Try again when it has finished.' : 'Another backup operation is running. Try again in a moment.');
    if (this.maintenance && operation !== 'restore') throw busy('The app is in maintenance mode while data is being restored.');
    this.running = { operation, startedAt: this.now().toISOString(), step: null };
    const release = await acquireLock(join(this.paths.dir, 'operation.lock'), operation).catch(() => null);
    if (!release) {
      this.running = null;
      throw busy('Another copy of the app is running a backup operation.');
    }
    try {
      return await work();
    } finally {
      await release();
      this.running = null;
    }
  }

  private step(name: string) { if (this.running) this.running.step = name; }

  /* ---------- Making backups ---------- */

  /** A backup now (owner's button, the schedule, or before a restore). Verified before it is reported. */
  async backupNow(trigger: 'manual' | 'scheduled', scheduledFor: string | null = null): Promise<BackupSummaryDto> {
    return this.exclusive('backup', async () => {
      const manifest = await this.makeBackup('daily', trigger, scheduledFor);
      await this.afterBackup(manifest, trigger === 'scheduled');
      return summary((await this.store.manifest(manifest.id)) ?? manifest);
    });
  }

  private async makeBackup(kind: BackupKind, trigger: BackupManifest['trigger'], scheduledFor: string | null): Promise<BackupManifest> {
    const key = this.requireKey();
    const databaseFile = this.databaseFile();
    if ((await this.options.database.status()) !== 'connected') throw new AppError(503, 'DATABASE_UNAVAILABLE', 'The database is not available, so no backup could be made.');
    const prisma = await this.options.database.client();
    const fileBytes = (await fs.stat(databaseFile).catch(() => ({ size: 0 }))).size + (await fs.stat(`${databaseFile}-wal`).catch(() => ({ size: 0 }))).size;
    // The copy, the encrypted file and the copy read back to verify it.
    await this.checkSpace(fileBytes * 3);

    const created = this.now();
    const stamp = `${localDate(created).replace(/-/g, '')}-${String(created.getHours()).padStart(2, '0')}${String(created.getMinutes()).padStart(2, '0')}${String(created.getSeconds()).padStart(2, '0')}`;
    const id = `${EDITION_CODE[this.options.config.edition]}-${kind}-${stamp}-${randomBytes(3).toString('hex')}`;
    const partial = this.paths.tempFile('.posbk.partial');
    const snapshot = this.paths.tempFile('.db');
    const readBack = this.paths.tempFile('.db');
    try {
      // 1. A consistent copy of the database as of this moment, through the service's own connection, so it is
      //    taken between two operations (never in the middle of a sale) and the till waits only for the copy.
      this.step('Copying the database');
      await prisma.$executeRawUnsafe(`VACUUM INTO '${snapshot.replace(/'/g, "''")}'`);
      // 2. The copy is checked before it is encrypted: SQLite's integrity and foreign-key checks, every table,
      //    the edition, and stock that agrees with its movement history.
      this.step('Checking the copy');
      const check = await checkDatabaseFileAsync(snapshot, EDITION_TO_DB[this.options.config.edition]);
      if (!check.ok) throw new Error(`The database copy failed its check: ${check.problems.join(' ')}`);
      const snapshotSha = await sha256File(snapshot);

      // 3. Encrypt the photos and the copy.
      this.step('Writing the encrypted backup');
      const photos = await this.photosToBackUp(prisma);
      await encryptToFile(createReadStream(snapshot), partial, key, {
        backupId: id, edition: this.options.config.edition, createdAt: created.toISOString(), database: basename(databaseFile), appVersion: this.options.config.APP_VERSION, migrations: check.migrations,
      }, photos.included);

      // 4. Not a backup until it has been read back: decrypt it fully (tamper check, every photo's checksum) and
      //    compare the database inside with the copy that was checked.
      this.step('Verifying the backup');
      const read = await decryptFile(partial, key, createWriteStream(readBack, { flags: 'wx' }));
      if (!sameDigest(await sha256File(readBack), snapshotSha)) throw new Error('The new backup failed its check: the database read back from it differs from the copy.');
      if (read.images.length !== photos.included.length) throw new Error('The new backup failed its check: its product photos are incomplete.');
      if (photos.missing.length > 0) await this.log('backup', 'failure', `${photos.missing.length} product photo file${photos.missing.length === 1 ? ' was' : 's were'} missing from this computer and could not be included (${photos.missing.slice(0, 3).join(', ')}${photos.missing.length > 3 ? '…' : ''}).`);
      const sha256 = await sha256File(partial);
      const { size } = await fs.stat(partial);
      const relativeFile = join(kind, `${id}.posbk`);
      await fs.rename(partial, this.paths.backupFile(relativeFile));
      const config = await this.store.readConfig();
      const manifest: BackupManifest = {
        id, kind, edition: this.options.config.edition, database: basename(databaseFile), createdAt: created.toISOString(), scheduledFor, trigger,
        appVersion: this.options.config.APP_VERSION, formatVersion: FORMAT_VERSION, encryption: 'aes-256-gcm+hkdf-sha256+scrypt/1', keyId: key.keyId, migrations: check.migrations,
        file: relativeFile, size, sha256, tables: check.tables, images: read.images.length,
        verification: { level: 'integrity-verified', checkedAt: this.now().toISOString(), message: `${check.tables} tables, ${check.products} products, ${check.sales} sales${read.images.length > 0 ? `, ${read.images.length} product photo files` : ''}; database checks pass, and it decrypts and passes its tamper check.` },
        usb: { status: config.usb && kind !== 'pre-restore' ? 'pending' : 'not-configured', copiedAt: null, message: null },
        cloud: { status: this.cloud?.wanted && kind !== 'pre-restore' ? 'pending' : 'not-configured', fileId: null, uploadedAt: null, message: null },
      };
      await this.store.saveManifest(manifest);
      await this.store.updateState({ lastSuccessAt: manifest.createdAt });
      await this.log('backup', 'success', `${kind === 'pre-restore' ? 'Safety backup' : 'Backup'} ${id} made and verified (${formatBytes(size)}).`, id);
      return manifest;
    } catch (error) {
      await fs.rm(partial, { force: true });
      const message = error instanceof AppError ? error.message : `Backup failed: ${(error as Error).message}`;
      await this.store.updateState({ lastFailure: { at: this.now().toISOString(), message } });
      await this.log('backup', 'failure', message);
      throw error instanceof AppError ? error : new AppError(500, 'BACKUP_FAILED', message);
    } finally {
      await removeDatabaseFiles(snapshot).catch(() => undefined);
      await removeDatabaseFiles(readBack).catch(() => undefined);
    }
  }

  /**
   * The product photos the database refers to, read from the photo folder: each one's name, size and SHA-256.
   * Files that are missing are listed, not fatal: the backup still protects every record.
   */
  private async photosToBackUp(prisma: Awaited<ReturnType<DatabaseGateway['client']>>): Promise<{ included: BackupImageSource[]; missing: string[] }> {
    const folder = this.options.config.PRODUCT_IMAGES_DIR;
    if (!folder) return { included: [], missing: [] };
    const rows = await prisma.product.findMany({ where: { imageFileName: { not: null } }, select: { imageFileName: true, imageThumbFileName: true } });
    const names = [...new Set(rows.flatMap((row) => [row.imageFileName, row.imageThumbFileName]).filter((name): name is string => Boolean(name && PHOTO_NAME.test(name))))].sort();
    const included: BackupImageSource[] = [];
    const missing: string[] = [];
    for (const name of names) {
      const path = join(folder, name);
      const data = await fs.readFile(path).catch(() => null);
      if (!data) { missing.push(name); continue; }
      included.push({ name, path, size: data.length, sha256: createHash('sha256').update(data).digest('hex') });
    }
    return { included, missing };
  }

  /**
   * Puts restored photos in the photo folder. Photos are named by their checksum, so a file already there is the
   * same picture and is kept; nothing in the folder is ever deleted or overwritten here.
   */
  private async placePhotos(stagingFolder: string, entries: BackupImageEntry[]): Promise<number> {
    const folder = this.options.config.PRODUCT_IMAGES_DIR;
    if (!folder || entries.length === 0) return 0;
    await fs.mkdir(folder, { recursive: true });
    let placed = 0;
    for (const entry of entries) {
      const target = join(folder, entry.name);
      if (existsSync(target)) continue;
      await fs.copyFile(join(stagingFolder, entry.name), `${target}.restoring`);
      await fs.rename(`${target}.restoring`, target);
      placed += 1;
    }
    return placed;
  }

  /** A decryption handler that writes each checked photo into a staging folder (used before photos are trusted). */
  private photoStager(stagingFolder: string): (entry: BackupImageEntry, data: Buffer) => Promise<void> {
    return async (entry, data) => {
      if (!PHOTO_NAME.test(entry.name)) throw new Error('Unexpected photo name in the backup.');
      await fs.mkdir(stagingFolder, { recursive: true });
      await fs.writeFile(join(stagingFolder, entry.name), data);
    };
  }

  /** Product photos the restored database refers to that are not in the photo folder (a count for the message). */
  private async missingPhotoCount(): Promise<number> {
    const folder = this.options.config.PRODUCT_IMAGES_DIR;
    if (!folder) return 0;
    const prisma = await this.options.database.client();
    const rows = await prisma.product.findMany({ where: { imageFileName: { not: null } }, select: { imageFileName: true, imageThumbFileName: true } });
    let missing = 0;
    for (const name of rows.flatMap((row) => [row.imageFileName, row.imageThumbFileName])) if (name && !existsSync(join(folder, name))) missing += 1;
    return missing;
  }

  private async afterBackup(manifest: BackupManifest, restoreTest: boolean): Promise<void> {
    if (restoreTest) {
      this.step('Test-restoring the backup');
      await this.restoreTest(manifest).catch(() => undefined);
    }
    this.step('Copying to the USB drive');
    await this.copyPending().catch(() => undefined);
    // Google Drive: queued now, uploaded in the background. Nothing waits for it.
    if (this.cloud) {
      await this.cloud.enqueue(manifest).catch(() => undefined);
      void this.cloud.processQueue().catch(() => undefined);
    }
    this.step('Removing expired backups');
    await this.applyRetention().catch(async (error: Error) => { await this.log('retention', 'failure', `Clean-up failed: ${error.message}`); });
  }

  private async checkSpace(databaseBytes: number): Promise<void> {
    const free = await this.freeBytes();
    const needed = Math.max(64 * 1024 * 1024, databaseBytes);
    if (free !== null && free < needed) throw new AppError(507, 'BACKUP_NO_SPACE', `Not enough free disk space for a backup (${formatBytes(free)} free, about ${formatBytes(needed)} needed).`);
  }

  private async freeBytes(): Promise<number | null> {
    try {
      const stats = await fs.statfs(this.paths.dir);
      return stats.bavail * stats.bsize;
    } catch {
      return null;
    }
  }

  /* ---------- Verification ---------- */

  async verify(id: string, level: 'integrity' | 'restore-test'): Promise<BackupSummaryDto> {
    const manifest = await this.store.manifest(id);
    if (!manifest) throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup was not found.');
    return this.exclusive('verify', async () => {
      if (level === 'restore-test') await this.restoreTest(manifest);
      else await this.integrityCheck(manifest);
      return summary((await this.store.manifest(id)) ?? manifest);
    });
  }

  /**
   * Decrypts a backup into a separate database file (`target`), checking its photos on the way. Refuses MySQL-era
   * backups. The file is a plain SQLite file afterwards; nothing else is touched.
   */
  private async decryptToFile(file: string, key: BackupKey, target: string, onImage?: (entry: BackupImageEntry, data: Buffer) => Promise<void>) {
    const { header } = await readHeader(file);
    if ((MYSQL_FORMATS as readonly number[]).includes(header.format)) throw mysqlBackup();
    const read = await decryptFile(file, key, createWriteStream(target, { flags: 'wx' }), onImage ? { onImage } : {});
    if (!(await looksLikeSqlite(target))) throw new BackupFormatError('The backup does not contain a database file.');
    return read;
  }

  private async integrityCheck(manifest: BackupManifest): Promise<void> {
    const file = this.paths.backupFile(manifest.file);
    const problems: string[] = [];
    let photos = 0;
    let tables = 0;
    const copy = this.paths.tempFile('.db');
    try {
      if (!existsSync(file)) throw new Error('The backup file is missing.');
      const { size } = await fs.stat(file);
      if (size !== manifest.size) throw new Error(`The file size has changed (${size} bytes, expected ${manifest.size}).`);
      if (!sameDigest(await sha256File(file), manifest.sha256)) throw new Error('The checksum does not match: the file has been changed or damaged.');
      const { header } = await readHeader(file);
      if (header.backupId !== manifest.id || header.edition !== manifest.edition) throw new Error('The file does not match its record.');
      if ((MYSQL_FORMATS as readonly number[]).includes(header.format)) throw new Error(MYSQL_BACKUP_MESSAGE);
      const key = this.key && this.key.keyId === header.keyId ? this.key : null;
      if (!key) throw new Error('This backup was made with a different recovery password; it can be checked when restoring with that password.');
      const read = await this.decryptToFile(file, key, copy);
      photos = read.images.length;
      if (read.images.length !== manifest.images) problems.push(`The backup holds ${read.images.length} product photo files; its record says ${manifest.images}.`);
      // SQLite's own checks on the database inside: page structure, indexes and foreign keys (in the worker thread).
      const report = await integrityReportAsync(copy);
      problems.push(...report.problems);
      tables = report.tables;
    } catch (error) {
      problems.push((error as Error).message);
    } finally {
      await removeDatabaseFiles(copy).catch(() => undefined);
    }
    const ok = problems.length === 0;
    await this.store.saveManifest({ ...manifest, verification: { level: ok ? (manifest.verification.level === 'restore-tested' ? 'restore-tested' : 'integrity-verified') : 'failed', checkedAt: this.now().toISOString(), message: ok ? `Checksum, tamper check${photos > 0 ? `, ${photos} product photo files` : ''} and the database's own checks (${tables} tables) all pass.` : problems.join(' ') } });
    await this.log('verify', ok ? 'success' : 'failure', ok ? `Backup ${manifest.id} verified.` : `Backup ${manifest.id} failed verification: ${problems.join(' ')}`, manifest.id);
    if (!ok) throw new AppError(422, 'BACKUP_DAMAGED', problems.join(' '));
  }

  /**
   * Restores the backup into a separate test file, brings it up to this version and checks it exactly as a real
   * restore would: the strongest proof that it can be restored. The live database is never touched.
   */
  private async restoreTest(manifest: BackupManifest): Promise<void> {
    await this.integrityCheck(manifest);
    const key = this.requireKey();
    const file = this.paths.backupFile(manifest.file);
    const test = this.paths.tempFile('.db');
    this.inUse.add(manifest.id);
    try {
      await this.decryptToFile(file, key, test);
      const check = await this.prepareFile(test, manifest.migrations);
      await this.store.saveManifest({ ...manifest, verification: { level: 'restore-tested', checkedAt: this.now().toISOString(), message: `Restored into a test copy: ${check.tables} tables, ${check.products} products, ${check.movements} stock movements, ${check.sales} sales.` } });
      await this.log('verify', 'success', `Backup ${manifest.id} restore-tested.`, manifest.id);
    } catch (error) {
      const message = error instanceof AppError ? error.message : `Test restore failed: ${(error as Error).message}`;
      const current = (await this.store.manifest(manifest.id)) ?? manifest;
      await this.store.saveManifest({ ...current, verification: { ...current.verification, checkedAt: this.now().toISOString(), message } });
      await this.log('verify', 'failure', `Backup ${manifest.id}: ${message}`, manifest.id);
      throw error instanceof AppError ? error : new AppError(422, 'BACKUP_RESTORE_TEST_FAILED', message);
    } finally {
      this.inUse.delete(manifest.id);
      await removeDatabaseFiles(test).catch(() => undefined);
    }
  }

  /**
   * Brings a restored database file up to this version (the shipped migrations it lacks, each in a transaction)
   * and checks it: integrity, foreign keys, every table, the edition and stock against its history.
   */
  private async prepareFile(file: string, backupMigrations: string[]) {
    const missing = await this.missingMigrations(backupMigrations);
    if (missing.length > 0) await applyMigrationsToFileAsync(file, missing);
    const check = await checkDatabaseFileAsync(file, EDITION_TO_DB[this.options.config.edition]);
    if (!check.ok) throw new Error(check.problems.join(' '));
    return check;
  }

  private async missingMigrations(backupMigrations: string[]): Promise<Migration[]> {
    const shipped = await shippedMigrations(this.options.config.MIGRATIONS_DIR ?? DEFAULT_MIGRATIONS);
    const known = new Set(shipped.map((migration) => migration.name));
    const unknown = backupMigrations.filter((name) => !known.has(name));
    if (unknown.length > 0) throw new AppError(409, 'BACKUP_SCHEMA_NEWER', 'This backup was made by a newer version of the app. Update the app before restoring it.');
    const have = new Set(backupMigrations);
    return shipped.filter((migration) => !have.has(migration.name));
  }

  /* ---------- USB copies ---------- */

  async configureUsb(folder: string): Promise<{ folder: string }> {
    if (!isAbsolute(folder) || folder.length > 240) throw new AppError(400, 'USB_FOLDER_INVALID', 'Choose a folder on the USB drive.');
    const full = resolve(folder);
    const stats = await fs.stat(full).catch(() => null);
    if (!stats?.isDirectory()) throw new AppError(400, 'USB_FOLDER_INVALID', 'That folder does not exist. Connect the USB drive and choose a folder on it.');
    if (isInside(this.paths.dir, full) || resolve(full) === resolve(this.paths.dir) || isInside(full, this.paths.dir)) throw new AppError(400, 'USB_FOLDER_INVALID', 'Choose a folder on the USB drive, not inside the app\'s own backup folder.');
    if (!this.options.allowUsbOnSameDrive && parsePath(full).root.toUpperCase() === parsePath(resolve(this.paths.dir)).root.toUpperCase()) {
      throw new AppError(400, 'USB_SAME_DRIVE', 'That folder is on this computer\'s own drive. Choose a folder on the USB drive, so the copy survives if this computer fails.');
    }
    const probe = join(full, `.write-test-${randomBytes(4).toString('hex')}`);
    try {
      await fs.writeFile(probe, 'ok');
      await fs.rm(probe, { force: true });
    } catch {
      throw new AppError(400, 'USB_FOLDER_NOT_WRITABLE', 'The app can\'t write to that folder. Check that the USB drive is not write-protected.');
    }
    const existing = await fs.readFile(join(full, MARKER), 'utf8').then((text) => JSON.parse(text) as { targetId?: string }).catch(() => null);
    const targetId = existing?.targetId && /^[a-f0-9]{32}$/.test(existing.targetId) ? existing.targetId : randomBytes(16).toString('hex');
    await writeJsonAtomic(join(full, MARKER), { targetId, app: 'MedStock-AgroStock', note: 'Marks this folder as a backup destination. Safe to keep.' });
    await fs.mkdir(join(full, this.options.config.edition), { recursive: true });
    const config = await this.store.readConfig();
    await this.store.writeConfig({ ...config, usb: { path: full, targetId } });
    // Backups made before the drive was set up are queued for copying too.
    for (const manifest of await this.store.manifests()) {
      if (manifest.kind !== 'pre-restore' && manifest.usb.status === 'not-configured') await this.store.saveManifest({ ...manifest, usb: { status: 'pending', copiedAt: null, message: null } });
    }
    await this.log('settings', 'info', 'USB backup folder set.');
    return { folder: full };
  }

  async clearUsb(): Promise<void> {
    const config = await this.store.readConfig();
    await this.store.writeConfig({ ...config, usb: null });
    await this.log('settings', 'info', 'USB backup folder removed from the settings (nothing on the drive was deleted).');
  }

  /** The configured folder, found by its marker even if Windows gave the drive another letter. */
  async locateUsb(): Promise<string | null> {
    const { usb } = await this.store.readConfig();
    if (!usb) return null;
    const matches = async (folder: string) => {
      const marker = await fs.readFile(join(folder, MARKER), 'utf8').then((text) => JSON.parse(text) as { targetId?: string }).catch(() => null);
      return marker?.targetId === usb.targetId;
    };
    if (await matches(usb.path)) return usb.path;
    if (process.platform === 'win32') {
      const rest = usb.path.slice(parsePath(usb.path).root.length);
      for (const letter of 'DEFGHIJKLMNOPQRSTUVWXYZ') {
        const candidate = `${letter}:\\${rest}`;
        if (candidate.toUpperCase() !== usb.path.toUpperCase() && (await matches(candidate))) {
          const config = await this.store.readConfig();
          await this.store.writeConfig({ ...config, usb: { ...usb, path: candidate } });
          await this.log('usb-copy', 'info', `The USB drive is now at ${letter}:.`);
          return candidate;
        }
      }
    }
    return null;
  }

  /** Copies verified backups that are not on the USB drive yet. Each copy is checksummed after writing. */
  async copyPending(): Promise<{ copied: number; pending: number; available: boolean }> {
    const pending = (await this.store.manifests()).filter((manifest) => (manifest.usb.status === 'pending' || manifest.usb.status === 'failed') && manifest.verification.level !== 'failed' && manifest.verification.level !== 'created');
    if (pending.length === 0) return { copied: 0, pending: 0, available: (await this.locateUsb()) !== null };
    const folder = await this.locateUsb();
    if (!folder) {
      for (const manifest of pending) if (manifest.usb.message !== 'The USB drive is not connected.') await this.store.saveManifest({ ...manifest, usb: { status: 'pending', copiedAt: null, message: 'The USB drive is not connected.' } });
      return { copied: 0, pending: pending.length, available: false };
    }
    const destination = join(folder, this.options.config.edition);
    await fs.mkdir(destination, { recursive: true });
    let copied = 0;
    for (const manifest of pending) {
      const source = this.paths.backupFile(manifest.file);
      const finalPath = join(destination, basename(source));
      const partial = `${finalPath}.partial`;
      this.inUse.add(manifest.id);
      try {
        await fs.copyFile(source, partial);
        if (!sameDigest(await sha256File(partial), manifest.sha256)) throw new Error('The copy on the USB drive does not match the original.');
        await fs.rename(partial, finalPath);
        // The manifest (no secrets) goes alongside, so the drive alone describes its backups.
        await writeJsonAtomic(`${finalPath}.json`, { ...manifest, file: basename(finalPath) });
        await this.store.saveManifest({ ...manifest, usb: { status: 'copied', copiedAt: this.now().toISOString(), message: null } });
        await this.log('usb-copy', 'success', `Backup ${manifest.id} copied to the USB drive and checked.`, manifest.id);
        copied += 1;
      } catch (error) {
        await fs.rm(partial, { force: true }).catch(() => undefined);
        await this.store.saveManifest({ ...manifest, usb: { status: 'failed', copiedAt: null, message: (error as Error).message.slice(0, 200) } });
        await this.log('usb-copy', 'failure', `Copying ${manifest.id} to the USB drive failed: ${(error as Error).message}`, manifest.id);
      } finally {
        this.inUse.delete(manifest.id);
      }
    }
    return { copied, pending: pending.length - copied, available: true };
  }

  async copyToUsbNow() {
    return this.exclusive('usb-copy', () => this.copyPending());
  }

  /* ---------- Retention ---------- */

  /**
   * Keeps the newest N daily backups; an expiring daily backup becomes its month's archive when that month has
   * none; keeps the newest M monthly archives. Never deletes safety (pre-restore) backups, the newest verified
   * backup, a backup in use, or anything that would leave no verified backup at all. Only files this app made,
   * listed in its manifests, are ever deleted, and never anything on the USB drive.
   */
  async applyRetention(): Promise<{ deleted: string[]; promoted: string[] }> {
    const { retention } = await this.store.readConfig();
    const all = await this.store.manifests();
    const verified = (manifest: BackupManifest) => manifest.verification.level === 'integrity-verified' || manifest.verification.level === 'restore-tested';
    const newestVerified = all.find(verified)?.id;
    let verifiedLeft = all.filter(verified).length;
    const deleted: string[] = [];
    const promoted: string[] = [];
    const monthOf = (manifest: BackupManifest) => localDate(new Date(manifest.createdAt)).slice(0, 7);
    const monthlyMonths = new Set(all.filter((manifest) => manifest.kind === 'monthly').map(monthOf));
    const protectedId = (manifest: BackupManifest) => manifest.id === newestVerified || this.inUse.has(manifest.id) || manifest.kind === 'pre-restore';

    const remove = async (manifest: BackupManifest) => {
      if (protectedId(manifest) || (verified(manifest) && verifiedLeft <= 1)) return;
      try {
        await fs.rm(this.paths.backupFile(manifest.file), { force: true });
        await this.store.removeManifest(manifest.id);
        if (verified(manifest)) verifiedLeft -= 1;
        deleted.push(manifest.id);
      } catch (error) {
        await this.log('retention', 'failure', `Could not remove expired backup ${manifest.id}: ${(error as Error).message}`, manifest.id);
      }
    };

    const daily = all.filter((manifest) => manifest.kind === 'daily');
    for (const manifest of daily.slice(retention.daily).reverse()) {
      const month = monthOf(manifest);
      if (retention.monthly > 0 && verified(manifest) && !monthlyMonths.has(month) && !this.inUse.has(manifest.id)) {
        const relativeFile = join('monthly', basename(manifest.file));
        await fs.rename(this.paths.backupFile(manifest.file), this.paths.backupFile(relativeFile));
        await this.store.saveManifest({ ...manifest, kind: 'monthly', file: relativeFile });
        monthlyMonths.add(month);
        promoted.push(manifest.id);
      } else {
        await remove(manifest);
      }
    }
    const monthly = (await this.store.manifests()).filter((manifest) => manifest.kind === 'monthly');
    for (const manifest of monthly.slice(retention.monthly)) await remove(manifest);
    if (deleted.length > 0 || promoted.length > 0) await this.log('retention', 'info', `Retention: ${deleted.length} expired backup(s) removed, ${promoted.length} kept as monthly archive(s).`);
    return { deleted, promoted };
  }

  /* ---------- Settings, status, listing ---------- */

  async updateSettings(change: { schedule?: Partial<BackupConfig['schedule']>; retention?: Partial<BackupConfig['retention']> }): Promise<BackupConfig> {
    const config = await this.store.readConfig();
    const next: BackupConfig = { ...config, schedule: { ...config.schedule, ...change.schedule }, retention: { ...config.retention, ...change.retention } };
    await this.store.writeConfig(next);
    await this.log('settings', 'info', `Backup settings changed: ${next.schedule.enabled ? `daily at ${next.schedule.time}` : 'automatic backups off'}; keep ${next.retention.daily} daily and ${next.retention.monthly} monthly.`);
    return next;
  }

  async status(): Promise<BackupStatusDto> {
    const [config, state, manifests] = await Promise.all([this.store.readConfig(), this.store.readState(), this.store.manifests()]);
    const usbFolder = config.usb ? await this.locateUsb() : null;
    const decision = decide(this.now(), config.schedule.time, state);
    const verified = manifests.find((manifest) => manifest.verification.level === 'integrity-verified' || manifest.verification.level === 'restore-tested');
    return {
      edition: this.options.config.edition,
      keyReady: this.key !== null,
      keyId: this.key?.keyId ?? null,
      // SQLite is built in: backups need no separate tools, and test restores use a file of their own.
      toolsFound: true,
      scratchAvailable: true,
      storage: { folder: this.paths.dir, freeBytes: await this.freeBytes() },
      schedule: { enabled: config.schedule.enabled, time: config.schedule.time, nextAt: config.schedule.enabled && this.key ? decision.nextAt.toISOString() : null, lastScheduledDate: state.lastScheduledDate },
      retention: config.retention,
      usb: { configured: config.usb !== null, available: usbFolder !== null, folder: usbFolder ?? config.usb?.path ?? null, pending: manifests.filter((manifest) => manifest.usb.status === 'pending' || manifest.usb.status === 'failed').length },
      lastSuccess: manifests[0] ? summary(manifests[0]) : null,
      lastVerified: verified ? summary(verified) : null,
      lastFailure: state.lastFailure,
      counts: { total: manifests.length, daily: manifests.filter((m) => m.kind === 'daily').length, monthly: manifests.filter((m) => m.kind === 'monthly').length, preRestore: manifests.filter((m) => m.kind === 'pre-restore').length },
      running: this.running,
      maintenance: this.maintenance,
      interruptedRestore: this.interrupted ? { startedAt: this.interrupted.startedAt, safetyBackupId: this.interrupted.safetyBackupId } : null,
    };
  }

  async list(): Promise<BackupSummaryDto[]> {
    return (await this.store.manifests()).map(summary);
  }

  async get(id: string): Promise<BackupSummaryDto> {
    const manifest = await this.store.manifest(id);
    if (!manifest) throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup was not found.');
    return summary(manifest);
  }

  history(limit?: number) {
    return this.store.history(limit);
  }

  /* ---------- Scheduler ---------- */

  /** Checks once a minute (and at start-up) whether a scheduled backup or a USB copy is due. */
  startScheduler(intervalMs = 60_000): void {
    if (this.timer) return;
    const tick = () => { void this.tick().catch((error: Error) => this.options.logger.warn({ err: error.message }, 'Backup scheduler check failed')); };
    this.timer = setInterval(tick, intervalMs);
    this.timer.unref();
    setTimeout(tick, 2_000).unref();
  }

  stopScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<'ran' | 'failed' | 'idle'> {
    if (!this.key || this.maintenance || this.running) return 'idle';
    const [config, state] = await Promise.all([this.store.readConfig(), this.store.readState()]);
    if (config.schedule.enabled) {
      const decision = decide(this.now(), config.schedule.time, state);
      if (decision.run) {
        const slot = decision.run;
        try {
          await this.backupNow('scheduled', slot);
          await this.store.updateState({ lastScheduledDate: slot, retry: null });
          await this.log('scheduler', 'info', `Scheduled backup for ${slot} done.`);
          return 'ran';
        } catch (error) {
          if (error instanceof AppError && error.code === 'BACKUP_BUSY') return 'idle';
          const attempts = (state.retry?.date === slot ? state.retry.attempts : 0) + 1;
          const nextAt = new Date(this.now().getTime() + RETRY_DELAY_MS).toISOString();
          await this.store.updateState({ retry: { date: slot, attempts, nextAt } });
          await this.log('scheduler', 'failure', attempts >= MAX_ATTEMPTS
            ? `Scheduled backup for ${slot} failed ${attempts} times; it will not be retried. Use Backup now.`
            : `Scheduled backup for ${slot} failed (attempt ${attempts} of ${MAX_ATTEMPTS}); retrying after ${new Date(nextAt).toLocaleTimeString()}.`);
          return 'failed';
        }
      }
    }
    // Google Drive uploads that were waiting (offline, retry time reached). Runs in the background.
    if (this.cloud) void this.cloud.processQueue().catch(() => undefined);
    // USB copies that were waiting for the drive.
    const status = (await this.store.manifests()).some((manifest) => manifest.usb.status === 'pending' || manifest.usb.status === 'failed');
    if (status && (await this.locateUsb())) await this.copyToUsbNow().catch(() => undefined);
    return 'idle';
  }


  /* ---------- Restore ---------- */

  async preflight(source: { backupId: string } | { filePath: string; from: 'usb' | 'file' | 'cloud' }, password?: string): Promise<RestorePreflightDto> {
    if (this.running) throw busy('Another backup operation is running. Try again in a moment.');
    if (this.interrupted) throw new AppError(409, 'RESTORE_INTERRUPTED', 'A previous restore was interrupted. Recover the safety backup first.');
    this.clearExpiredPreflights();
    let original: string;
    let manifest: BackupManifest | null = null;
    let sourceKind: 'internal' | 'usb' | 'file' | 'cloud' = 'internal';
    if ('backupId' in source) {
      manifest = await this.store.manifest(source.backupId);
      if (!manifest) throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup was not found.');
      original = this.paths.backupFile(manifest.file);
    } else {
      if (!isAbsolute(source.filePath) || extname(source.filePath).toLowerCase() !== '.posbk') throw new AppError(400, 'BACKUP_FILE_INVALID', 'Choose a backup file (.posbk) made by this app.');
      original = resolve(source.filePath);
      sourceKind = source.from;
    }
    const stats = await fs.stat(original).catch(() => null);
    if (!stats?.isFile() || stats.size === 0) throw new AppError(404, 'BACKUP_NOT_FOUND', 'The backup file is missing or empty.');
    if (stats.size > 20 * 1024 ** 3) throw new AppError(400, 'BACKUP_FILE_INVALID', 'The file is too large to be a backup of this app.');

    // Work on a private copy, so the file that is checked is exactly the file that is restored.
    const token = randomBytes(24).toString('hex');
    const staged = join(this.paths.folder('staging'), `${token}.posbk`);
    const prepared = join(this.paths.folder('staging'), `${token}.db`);
    await fs.copyFile(original, staged);
    const checks: string[] = [];
    try {
      const { header } = await readHeader(staged);
      if ((MYSQL_FORMATS as readonly number[]).includes(header.format)) throw mysqlBackup();
      checks.push(`Recognised backup format (version ${header.format}).`);
      if (header.edition !== this.options.config.edition) {
        throw new AppError(409, 'BACKUP_EDITION_MISMATCH', `This backup belongs to the ${EDITION_LABEL[header.edition as BusinessEdition] ?? 'another'} edition and can't be restored here.`);
      }
      checks.push('Made by this edition.');
      if (manifest) {
        if (!sameDigest(await sha256File(staged), manifest.sha256)) throw new AppError(422, 'BACKUP_DAMAGED', 'The checksum does not match: the backup file has been changed or damaged.');
        checks.push('Checksum matches its record.');
      }
      let key: BackupKey;
      if (password) {
        key = await keyFromPassword(password, header.kdf);
        if (key.keyId !== header.keyId) throw new AppError(400, 'BACKUP_WRONG_PASSWORD', 'That recovery password does not open this backup.');
      } else if (this.key && this.key.keyId === header.keyId) {
        key = this.key;
      } else {
        throw new AppError(400, 'BACKUP_PASSWORD_REQUIRED', 'Enter the recovery password that was set when this backup was made.');
      }
      let read: Awaited<ReturnType<typeof decryptFile>>;
      try {
        read = await this.decryptToFile(staged, key, prepared);
      } catch (error) {
        if (error instanceof BackupAuthError || error instanceof BackupFormatError) throw new AppError(422, 'BACKUP_DAMAGED', error.message);
        throw error;
      }
      checks.push('Decrypts and passes its tamper check.');
      if (read.images.length > 0) checks.push(`${read.images.length} product photo files, each matching its checksum.`);
      const missing = await this.missingMigrations(header.migrations);
      // The backup's data is brought up to date and checked in its own file now, before anything is replaced.
      let check: Awaited<ReturnType<BackupService['prepareFile']>>;
      try {
        check = await this.prepareFile(prepared, header.migrations);
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(422, 'BACKUP_DAMAGED', `The backup is not usable: ${(error as Error).message}`);
      }
      checks.push(`Complete database with ${check.tables} tables: ${check.products} products, ${check.sales} sales, ${check.movements} stock movements. Its integrity and stock checks pass.`);
      checks.push(missing.length === 0 ? 'Same database version as this app.' : `Older database version: ${missing.length} update(s) applied to the restored copy and checked.`);
      const newer = (await this.store.manifests()).filter((item) => item.kind !== 'pre-restore' && item.createdAt > header.createdAt).length;
      const warnings = ['Restoring replaces ALL current data (products, stock, sales, settings and the owner account) with the data in this backup.'];
      if (newer > 0) warnings.push(`There ${newer === 1 ? 'is 1 newer backup' : `are ${newer} newer backups`}: anything recorded after this backup was made will be lost.`);
      warnings.push('You will need to sign in again afterwards, with the owner account as it was when the backup was made.');
      const dto: RestorePreflightDto = {
        token, expiresAt: new Date(Date.now() + PREFLIGHT_TTL_MS).toISOString(),
        backup: { id: header.backupId, createdAt: header.createdAt, appVersion: header.appVersion, edition: header.edition as BusinessEdition, size: stats.size, source: sourceKind, fileName: basename(original) },
        schema: { status: missing.length === 0 ? 'same' : 'older', backupVersion: header.migrations.at(-1) ?? null, appVersion: (await shippedMigrations(this.options.config.MIGRATIONS_DIR ?? DEFAULT_MIGRATIONS)).at(-1)?.name ?? null, migrationsToApply: missing.length },
        checks, newerBackups: newer, warnings,
      };
      this.preflights.set(token, { token, staged, prepared, header, key, missing, expiresAt: Date.now() + PREFLIGHT_TTL_MS, dto });
      await this.log('restore', 'info', `Restore check passed for backup ${header.backupId} (${sourceKind}).`, header.backupId);
      return dto;
    } catch (error) {
      await fs.rm(staged, { force: true });
      await removeDatabaseFiles(prepared).catch(() => undefined);
      if (error instanceof AppError) {
        await this.log('restore', 'failure', `Restore check failed: ${error.message}`);
        throw error;
      }
      const message = error instanceof BackupFormatError || error instanceof BackupAuthError ? error.message : `The backup could not be checked: ${(error as Error).message}`;
      await this.log('restore', 'failure', `Restore check failed: ${message}`);
      throw new AppError(422, 'BACKUP_DAMAGED', message);
    }
  }

  private clearExpiredPreflights(): void {
    for (const [token, preflight] of this.preflights) {
      if (preflight.expiresAt < Date.now()) {
        this.preflights.delete(token);
        void fs.rm(preflight.staged, { force: true });
        void removeDatabaseFiles(preflight.prepared).catch(() => undefined);
      }
    }
  }

  restoreJob(): RestoreJobDto | null {
    return this.job;
  }

  /** Starts the restore of a checked backup. Returns at once; progress is read with restoreJob(). */
  async startRestore(token: string): Promise<RestoreJobDto> {
    this.clearExpiredPreflights();
    const preflight = this.preflights.get(token);
    if (!preflight) throw new AppError(410, 'RESTORE_CHECK_EXPIRED', 'This restore check has expired. Check the backup again.');
    if (this.running) throw busy('Another backup operation is running. Try again in a moment.');
    this.preflights.delete(token);
    const job: RestoreJobDto = {
      id: randomBytes(8).toString('hex'), state: 'running', step: RESTORE_STEPS[0],
      steps: RESTORE_STEPS.map((name) => ({ name, state: 'pending', message: null })), startedAt: this.now().toISOString(), finishedAt: null, message: null, safetyBackupId: null,
    };
    this.job = job;
    // Taken synchronously so nothing else can start in between.
    this.maintenance = true;
    // The outcome is published only after the operation has fully ended (lock released), so whatever the
    // screen does next (a backup, a check) is never refused as "busy".
    void this.exclusive('restore', () => this.runRestore(job, preflight))
      .then((outcome) => {
        this.maintenance = outcome.maintenance;
        this.finish(job, outcome.state, outcome.message);
      })
      .catch(async (error: Error) => {
        this.maintenance = this.interrupted !== null;
        if (job.state === 'running') this.finish(job, 'failed-unchanged', error.message);
        await fs.rm(preflight.staged, { force: true });
        await removeDatabaseFiles(preflight.prepared).catch(() => undefined);
      });
    return job;
  }

  private mark(job: RestoreJobDto, index: number, state: 'running' | 'done' | 'failed', message: string | null = null) {
    job.steps[index] = { name: RESTORE_STEPS[index]!, state, message };
    if (state === 'running') { job.step = RESTORE_STEPS[index]!; this.step(job.step); }
    // For the support log: each step and how long the restore has taken so far.
    this.options.logger.info({ restoreStep: RESTORE_STEPS[index], state, elapsedMs: Date.now() - Date.parse(job.startedAt) }, 'Restore step');  }

  private finish(job: RestoreJobDto, state: RestoreJobDto['state'], message: string) {
    job.state = state;
    job.message = message;
    job.finishedAt = this.now().toISOString();
  }

  /**
   * The restored data's last touches, in its own file before it is put in place: the sessions it holds are ended
   * (sign in again), and this device gets its own identity (the data keeps its identity; the computer the backup
   * came from may still be running).
   */
  private finishPreparedFile(file: string): void {
    withDatabase(file, (db) => {
      const now = this.now().getTime();
      db.prepare("UPDATE sessions SET revokedAt = ?, revokeReason = 'restore' WHERE revokedAt IS NULL").run(now);
      const identity = db.prepare('SELECT databaseId FROM installation WHERE id = 1').get() as { databaseId?: string } | undefined;
      if (identity?.databaseId) db.prepare('UPDATE installation SET deviceId = ?, deviceSince = ? WHERE id = 1').run(randomUUID(), now);
      else db.prepare('INSERT INTO installation (id, databaseId, deviceId, createdAt, deviceSince) VALUES (1, ?, ?, ?, ?)').run(randomUUID(), randomUUID(), now, now);
    });
  }

  private async runRestore(job: RestoreJobDto, preflight: Preflight): Promise<{ state: RestoreJobDto['state']; message: string; maintenance: boolean }> {
    const live = this.databaseFile();
    let current = 0;
    try {
      // 1. Pause changes: maintenance is already on; let requests already under way finish.
      this.mark(job, 0, 'running');
      await this.waitForWrites();
      this.mark(job, 0, 'done');

      // 2. Safety backup of what is there now, verified before anything else happens.
      current = 1;
      this.mark(job, 1, 'running');
      const safety = await limit(this.makeBackup('pre-restore', 'pre-restore', null), this.limits.safetyBackupMs, 'The safety backup');
      job.safetyBackupId = safety.id;
      this.mark(job, 1, 'done', `Safety backup ${safety.id} made and verified.`);

      // 3. The backup's data, already decrypted, brought up to date and checked in its own file: checked once more
      //    (nothing may have changed it since), then its sessions ended and this device's identity given to it.
      current = 2;
      this.mark(job, 2, 'running');
      const check = await limit(checkDatabaseFileAsync(preflight.prepared, EDITION_TO_DB[this.options.config.edition]), this.limits.checkMs, 'Checking the backup\'s data');
      if (!check.ok) throw new Error(`The backup's data did not pass its checks: ${check.problems.join(' ')}`);
      this.finishPreparedFile(preflight.prepared);
      this.mark(job, 2, 'done', `${check.tables} tables, ${check.products} products, ${check.sales} sales, ${check.movements} stock movements.`);
    } catch (error) {
      this.mark(job, current, 'failed', (error as Error).message);
      await this.log('restore', 'failure', `Restore stopped before any data was replaced: ${(error as Error).message}`, preflight.header.backupId);
      await this.cleanUpRestore(preflight, true);
      return { state: 'failed-unchanged', message: `Nothing was changed. ${(error as Error).message}`, maintenance: false };
    }

    // 4. Replace the live data. First a plain copy of what is there now (for a quick, exact rollback), then a
    //    journal records how to recover if the app stops part-way, then the restored data is copied in.
    const previousFile = join(this.paths.folder('staging'), `previous-${job.id}.db`);
    const journal: Journal = { startedAt: this.now().toISOString(), safetyBackupId: job.safetyBackupId!, jobId: job.id, previousFile };
    let photoStaging: string | null = null;
    let replaced = false;
    try {
      current = 3;
      this.mark(job, 3, 'running');
      const prisma = await this.options.database.client();
      await limit(prisma.$executeRaw`VACUUM INTO ${previousFile}`, this.limits.safetyBackupMs, 'Copying the current data');
      await writeJsonAtomic(this.journalFile(), journal);
      // The service's connection is closed while the data is replaced, and requests are answered "unavailable".
      await limit(this.options.database.suspend(), this.limits.reconnectMs, 'Closing the database');
      replaced = true;
      await this.copyInto(preflight.prepared, live);
      this.mark(job, 3, 'done');

      // 5. Check the restored database, reconnect; then put its photos in place.
      current = 4;
      this.mark(job, 4, 'running');
      await limit(this.validateLive(), this.limits.checkMs + this.limits.reconnectMs, 'Checking the restored data');
      photoStaging = join(this.paths.folder('staging'), `photos-${job.id}`);
      const scratch = this.paths.tempFile('.db');
      let photos: BackupImageEntry[] = [];
      try {
        photos = (await limit(this.decryptToFile(preflight.staged, preflight.key, scratch, this.photoStager(photoStaging)), this.limits.photosMs, 'Restoring the product photos')).images;
      } finally {
        await removeDatabaseFiles(scratch).catch(() => undefined);
      }
      const placed = await this.placePhotos(photoStaging, photos);
      const missingPhotos = await this.missingPhotoCount();
      this.mark(job, 4, 'done', photos.length > 0 || missingPhotos > 0
        ? `${photos.length} product photo files restored (${placed} new on this computer)${missingPhotos > 0 ? `; ${missingPhotos} referenced photo files are not available` : ''}.` : undefined);
    } catch (error) {
      this.mark(job, current, 'failed', (error as Error).message);
      await this.log('restore', 'failure', `Restore failed while replacing data: ${(error as Error).message}. Putting the previous data back.`, preflight.header.backupId);
      // Nothing was replaced yet (the copy of the previous data failed): the live data is as it was. A copy that
      // could not even be cancelled is left alone: putting data back while it might still be writing could mix the two.
      const rollback = error instanceof CopyStuckError ? Promise.reject(error) : replaced ? this.putBackPrevious(journal) : this.resumeUnchanged();
      const rolledBack = await rollback.then(() => true).catch(async (rollbackError: Error) => {
        await this.log('restore', 'failure', `Putting the previous data back failed: ${rollbackError.message}`);
        return false;
      });
      await this.cleanUpRestore(preflight, true);
      if (photoStaging) await fs.rm(photoStaging, { recursive: true, force: true }).catch(() => undefined);
      if (rolledBack) return { state: 'failed-rolled-back', message: `The restore failed and your data was put back as it was before. ${(error as Error).message}`, maintenance: false };
      this.interrupted = journal;
      this.options.database.resume();
      return { state: 'failed-needs-recovery', message: `The restore failed and the previous data could not be put back automatically. Data changes stay paused. Use "Recover" in Settings › Backup, or follow the recovery steps in the backup guide. Safety backup: ${journal.safetyBackupId}.`, maintenance: true };
    }

    // 6. Resume. The previous file is no longer needed: the verified safety backup holds the same data.
    if (photoStaging) await fs.rm(photoStaging, { recursive: true, force: true }).catch(() => undefined);
    this.mark(job, 5, 'running');
    await fs.rm(this.journalFile(), { force: true });
    await removeDatabaseFiles(previousFile).catch(() => undefined);
    await this.log('restore', 'success', `Backup ${preflight.header.backupId} restored. Safety backup of the previous data: ${job.safetyBackupId}.`, preflight.header.backupId);
    await this.cleanUpRestore(preflight, false);
    this.mark(job, 5, 'done');
    return { state: 'succeeded', message: 'Restore complete. Sign in again to continue.', maintenance: false };
  }

  /** Copies a checked database into the live one (SQLite's online backup), cancelled if it stops making progress. */
  private copyInto(source: string, destination: string): Promise<void> {
    return copyDatabaseInto(source, destination, { stallMs: this.limits.copyStallMs });
  }

  /** Reopens the live database after its file was replaced and checks it (the gateway re-checks the edition too). */
  private async validateLive(): Promise<void> {
    const check = await checkDatabaseFileAsync(this.databaseFile(), EDITION_TO_DB[this.options.config.edition]);
    if (!check.ok) throw new Error(`The restored database failed its checks: ${check.problems.join(' ')}`);
    this.options.database.resume();
    await this.options.database.reset();
    if ((await this.options.database.status()) !== 'connected') throw new Error('The app could not reconnect to the restored database.');
  }

  /**
   * Puts the data that was there before a restore back (after a failed or interrupted restore): from the plain copy
   * taken just before, if it is there and passes its checks, otherwise from the verified safety backup.
   */
  private async putBackPrevious(journal: Journal): Promise<void> {
    const live = this.databaseFile();
    await this.options.database.suspend();
    try {
      const previous = journal.previousFile && existsSync(journal.previousFile) ? await checkDatabaseFileAsync(journal.previousFile, EDITION_TO_DB[this.options.config.edition]) : null;
      if (journal.previousFile && previous?.ok) {
        await this.copyInto(journal.previousFile, live);
      } else {
        const manifest = await this.store.manifest(journal.safetyBackupId);
        if (!manifest) throw new Error('The safety backup record is missing.');
        const key = this.requireKey();
        const file = this.paths.backupFile(manifest.file);
        const staging = join(this.paths.folder('staging'), `photos-safety-${randomBytes(4).toString('hex')}`);
        const restored = join(this.paths.folder('staging'), `safety-${randomBytes(4).toString('hex')}.db`);
        try {
          const read = await this.decryptToFile(file, key, restored, this.photoStager(staging));
          await this.prepareFile(restored, read.migrations);
          await this.copyInto(restored, live);
          await this.placePhotos(staging, read.images);
        } finally {
          await fs.rm(staging, { recursive: true, force: true }).catch(() => undefined);
          await removeDatabaseFiles(restored).catch(() => undefined);
        }
      }
      await this.validateLive();
    } catch (error) {
      this.options.database.resume();
      throw error;
    }
    await fs.rm(this.journalFile(), { force: true });
    if (journal.previousFile) await removeDatabaseFiles(journal.previousFile).catch(() => undefined);
    this.interrupted = null;
  }

  /** A restore that stopped before the live data was touched: reconnect and carry on. */
  private async resumeUnchanged(): Promise<void> {
    this.options.database.resume();
    await this.options.database.reset();
    if ((await this.options.database.status()) !== 'connected') throw new Error('The app could not reconnect to the database.');
  }

  /** After an interrupted restore: put the previous data back and resume. */
  async recoverInterrupted(): Promise<void> {
    if (!this.interrupted) throw new AppError(409, 'NOTHING_TO_RECOVER', 'There is no interrupted restore to recover.');
    const journal = this.interrupted;
    await this.exclusive('restore', async () => {
      await this.putBackPrevious(journal);
      this.maintenance = false;
      await this.log('restore', 'success', `Recovered after an interrupted restore: the previous data was put back (safety backup ${journal.safetyBackupId}).`, journal.safetyBackupId);
    });
  }

  private async cleanUpRestore(preflight: Preflight, failed: boolean): Promise<void> {
    await removeDatabaseFiles(preflight.prepared).catch(() => undefined);
    // A backup that failed to restore is kept for diagnosis; a successful one's working copy is removed.
    if (failed) await fs.rename(preflight.staged, join(this.paths.folder('staging'), `failed-${basename(preflight.staged)}`)).catch(() => undefined);
    else await fs.rm(preflight.staged, { force: true });
  }
}

function summary(manifest: BackupManifest): BackupSummaryDto {
  return {
    id: manifest.id, kind: manifest.kind, trigger: manifest.trigger, createdAt: manifest.createdAt, scheduledFor: manifest.scheduledFor,
    appVersion: manifest.appVersion, schemaVersion: manifest.migrations.at(-1) ?? null, size: manifest.size, sha256: manifest.sha256,
    tables: manifest.tables, verification: manifest.verification, usb: manifest.usb,
    cloud: { status: manifest.cloud.status, uploadedAt: manifest.cloud.uploadedAt, message: manifest.cloud.message },
  };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
