import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Logger } from 'pino';
import type { BusinessEdition, CloudBackupDto, CloudStatusDto, RestorePreflightDto } from '@pos/shared-types';
import { AppError } from '../../../http/errors.js';
import { sameDigest, sha256File } from '../backup.crypto.js';
import { writeJsonAtomic, type BackupManifest } from '../backup.store.js';
import type { BackupService } from '../backup.service.js';
import { DriveClient, DriveError, driveEndpoints, TokenManager, type DriveFile } from './drive.client.js';

/**
 * Google Drive as an off-site destination for the backups the backup service already makes. Nothing here
 * makes or encrypts backups: it uploads the encrypted, verified .posbk files as they are, and downloads one
 * into the existing restore (preflight → safety backup → restore).
 *
 * Offline first: uploads run in the background from a queue saved on disk. A missing connection, an expired
 * token, a full Drive or a restart only delay them; nothing in the shop ever waits for Google.
 *
 * Each upload is resumable: the session address and the bytes Google has confirmed are saved after every
 * chunk, so an interrupted upload continues where it stopped, even after the app restarts.
 */

export const EDITION_FOLDER: Record<BusinessEdition, string> = { 'drug-store': 'Drug Store', 'agro-chemicals': 'Agro-Chemicals' };
export const ROOT_FOLDER = 'Retail POS Backups';
export const DAILY_FOLDER = 'Daily Backups';
/** 8 MiB: a multiple of 256 KiB, as Google requires for every chunk but the last. */
export const CHUNK_SIZE = 8 * 1024 * 1024;
const BASE_DELAY_MS = 30_000;
const MAX_DELAY_MS = 60 * 60_000;
const QUOTA_DELAY_MS = 6 * 60 * 60_000;

interface Job {
  backupId: string;
  status: 'pending' | 'uploading' | 'uploaded' | 'failed';
  attempts: number;
  nextAttemptAt: string;
  sessionUri: string | null;
  offset: number;
  fileId: string | null;
  uploadedAt: string | null;
  lastError: string | null;
}

interface CloudState {
  folders: { rootId: string; editionId: string; dailyId: string } | null;
  account: { email: string | null; name: string | null } | null;
  quota: { limit: number | null; usage: number | null } | null;
  lastUploadAt: string | null;
  lastError: { at: string; message: string; kind: string } | null;
  jobs: Record<string, Job>;
}

const EMPTY_STATE: CloudState = { folders: null, account: null, quota: null, lastUploadAt: null, lastError: null, jobs: {} };

export interface CloudOptions {
  backups: BackupService;
  edition: BusinessEdition;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  baseUrl?: string | undefined;
  logger: Logger;
  now?: () => Date;
  chunkSize?: number;
}

export class CloudBackupService {
  private credentials: { refreshToken: string } | null = null;
  private drive: DriveClient | null = null;
  private revoked = false;
  private running: Promise<void> | null = null;
  private progress: CloudStatusDto['progress'] = null;
  private readonly endpoints;
  private readonly now: () => Date;

  constructor(private readonly options: CloudOptions) {
    this.endpoints = driveEndpoints(options.baseUrl);
    this.now = options.now ?? (() => new Date());
  }

  get configured(): boolean {
    return Boolean(this.options.clientId);
  }

  /** Uploads are wanted when Drive is configured and an account was connected (even if it needs reconnecting). */
  get wanted(): boolean {
    return this.configured && (this.credentials !== null || this.revoked);
  }

  private file() {
    return join(this.options.backups.paths.dir, 'cloud.json');
  }

  private async state(): Promise<CloudState> {
    try {
      return { ...EMPTY_STATE, ...(JSON.parse(await fs.readFile(this.file(), 'utf8')) as Partial<CloudState>) };
    } catch {
      return { ...EMPTY_STATE, jobs: {} };
    }
  }

  private async save(state: CloudState): Promise<void> {
    await writeJsonAtomic(this.file(), state);
  }

  /* ---------- Credentials (from Electron main only) ---------- */

  /** The refresh token, handed over by Electron main (which keeps it protected by Windows). */
  async setCredentials(refreshToken: string): Promise<void> {
    if (!this.configured) throw new AppError(409, 'CLOUD_NOT_CONFIGURED', 'Google Drive is not configured for this installation.');
    this.credentials = { refreshToken };
    this.revoked = false;
    this.drive = new DriveClient(this.endpoints, new TokenManager({ endpoints: this.endpoints, clientId: this.options.clientId!, clientSecret: this.options.clientSecret, refreshToken }));
    // Backups made while disconnected are queued now.
    await this.enqueueAll();
    void this.processQueue();
  }

  async clearCredentials(): Promise<void> {
    this.credentials = null;
    this.drive = null;
    this.revoked = false;
    const state = await this.state();
    state.account = null;
    state.quota = null;
    await this.save(state);
    await this.options.backups.store.log({ type: 'settings', outcome: 'info', message: 'Google Drive disconnected. Backups stay on this computer and the USB drive.' });
  }

  /* ---------- Status ---------- */

  async status(): Promise<CloudStatusDto> {
    const state = await this.state();
    const jobs = Object.values(state.jobs);
    const waiting = jobs.filter((job) => job.status === 'pending' || job.status === 'uploading' || job.status === 'failed');
    return {
      state: !this.configured ? 'not-configured' : this.revoked ? 'reconnect-needed' : this.credentials ? 'connected' : 'disconnected',
      account: this.credentials || this.revoked ? state.account : null,
      folder: { ready: state.folders !== null, path: `${ROOT_FOLDER}/${EDITION_FOLDER[this.options.edition]}/${DAILY_FOLDER}` },
      quota: this.credentials ? state.quota : null,
      lastUploadAt: state.lastUploadAt,
      lastError: state.lastError,
      pending: jobs.filter((job) => job.status === 'pending' || job.status === 'uploading').length,
      failed: jobs.filter((job) => job.status === 'failed').length,
      uploaded: jobs.filter((job) => job.status === 'uploaded').length,
      progress: this.progress,
      nextAttemptAt: waiting.length > 0 ? waiting.map((job) => job.nextAttemptAt).sort()[0]! : null,
    };
  }

  /** Refreshes the account details and storage figures shown in Settings (and checks the connection). */
  async refreshAccount(): Promise<void> {
    if (!this.drive) return;
    try {
      const about = await this.drive.about();
      const state = await this.state();
      state.account = { email: about.email, name: about.name };
      state.quota = about.quota;
      await this.save(state);
    } catch (error) {
      await this.recordError(error);
    }
  }

  /* ---------- Queue ---------- */

  /** Queues one backup (daily or monthly; safety copies stay local, as with USB). Already uploaded: nothing to do. */
  async enqueue(manifest: BackupManifest): Promise<void> {
    if (!this.wanted || manifest.kind === 'pre-restore') return;
    const state = await this.state();
    if (state.jobs[manifest.id]?.status === 'uploaded') return;
    state.jobs[manifest.id] ??= { backupId: manifest.id, status: 'pending', attempts: 0, nextAttemptAt: this.now().toISOString(), sessionUri: null, offset: 0, fileId: null, uploadedAt: null, lastError: null };
    await this.save(state);
    await this.mirror(manifest.id, { status: 'pending', fileId: null, uploadedAt: null, message: null });
  }

  private async enqueueAll(): Promise<void> {
    for (const manifest of await this.options.backups.store.manifests()) {
      if (manifest.kind !== 'pre-restore' && manifest.verification.level !== 'failed' && manifest.cloud.status !== 'uploaded') await this.enqueue(manifest);
    }
  }

  /** Owner's "Upload now": every backup not yet in Drive is queued and due now. */
  async uploadNow(backupId?: string): Promise<CloudStatusDto> {
    this.requireConnected();
    if (backupId) {
      const manifest = await this.options.backups.store.manifest(backupId);
      if (!manifest) throw new AppError(404, 'BACKUP_NOT_FOUND', 'This backup was not found.');
      if (manifest.kind === 'pre-restore') throw new AppError(400, 'CLOUD_NOT_ELIGIBLE', 'Safety copies made before a restore stay on this computer.');
      await this.enqueue(manifest);
    } else {
      await this.enqueueAll();
    }
    await this.makeDue((job) => job.status !== 'uploaded');
    void this.processQueue();
    return this.status();
  }

  /** Owner's "Retry failed uploads". */
  async retryFailed(): Promise<CloudStatusDto> {
    this.requireConnected();
    await this.makeDue((job) => job.status === 'failed');
    void this.processQueue();
    return this.status();
  }

  private async makeDue(which: (job: Job) => boolean): Promise<void> {
    const state = await this.state();
    for (const job of Object.values(state.jobs)) if (which(job)) Object.assign(job, { status: 'pending', nextAttemptAt: this.now().toISOString() });
    await this.save(state);
  }

  private requireConnected(): DriveClient {
    if (!this.configured) throw new AppError(409, 'CLOUD_NOT_CONFIGURED', 'Google Drive is not configured for this installation. See GOOGLE_DRIVE_SETUP.md.');
    if (this.revoked) throw new AppError(409, 'CLOUD_RECONNECT_NEEDED', 'Google Drive access was revoked or has expired. Connect Google Drive again.');
    if (!this.drive) throw new AppError(409, 'CLOUD_NOT_CONNECTED', 'Connect Google Drive first.');
    return this.drive;
  }

  /** Uploads every job that is due, one at a time. Single-flight: a second call joins the running one. */
  processQueue(): Promise<void> {
    if (!this.drive || this.revoked || this.options.backups.maintenance) return Promise.resolve();
    this.running ??= this.runQueue().finally(() => { this.running = null; });
    return this.running;
  }

  private async runQueue(): Promise<void> {
    for (;;) {
      const state = await this.state();
      const now = this.now().toISOString();
      const job = Object.values(state.jobs).filter((item) => (item.status === 'pending' || item.status === 'failed' || item.status === 'uploading') && item.nextAttemptAt <= now).sort((a, b) => a.nextAttemptAt.localeCompare(b.nextAttemptAt))[0];
      if (!job || !this.drive || this.revoked || this.options.backups.maintenance) return;
      const ok = await this.uploadJob(job.backupId);
      if (!ok) return; // stop the round; later jobs wait for the next check
    }
  }

  private async updateJob(backupId: string, change: Partial<Job>): Promise<Job> {
    const state = await this.state();
    const job = { ...state.jobs[backupId]!, ...change };
    state.jobs[backupId] = job;
    await this.save(state);
    return job;
  }

  private async mirror(backupId: string, cloud: BackupManifest['cloud']): Promise<void> {
    const manifest = await this.options.backups.store.manifest(backupId);
    if (manifest) await this.options.backups.store.saveManifest({ ...manifest, cloud });
  }

  private async ensureFolders(drive: DriveClient): Promise<{ rootId: string; editionId: string; dailyId: string }> {
    const state = await this.state();
    if (state.folders) {
      // The owner may have deleted the folder in Drive: check it still exists and is not in the bin.
      const daily = await drive.getFile(state.folders.dailyId).catch((error: unknown) => (error instanceof DriveError && error.kind === 'not-found' ? null : Promise.reject(error)));
      if (daily && !daily.trashed) return state.folders;
    }
    const edition = this.options.edition;
    const root = (await drive.findFolder('root', null)) ?? (await drive.createFolder(ROOT_FOLDER, null, 'root'));
    const editionFolder = (await drive.findFolder(`edition:${edition}`, root.id)) ?? (await drive.createFolder(EDITION_FOLDER[edition], root.id, `edition:${edition}`));
    const daily = (await drive.findFolder(`daily:${edition}`, editionFolder.id)) ?? (await drive.createFolder(DAILY_FOLDER, editionFolder.id, `daily:${edition}`));
    const folders = { rootId: root.id, editionId: editionFolder.id, dailyId: daily.id };
    const fresh = await this.state();
    fresh.folders = folders;
    await this.save(fresh);
    return folders;
  }

  /** Uploads one backup. Returns false when the round should stop (offline, quota, revoked). */
  private async uploadJob(backupId: string): Promise<boolean> {
    const drive = this.drive!;
    const manifest = await this.options.backups.store.manifest(backupId);
    if (!manifest || manifest.verification.level === 'failed' || manifest.verification.level === 'created') {
      await this.dropJob(backupId, manifest ? 'Not uploaded: the backup failed its check.' : 'Not uploaded: the backup was removed from this computer first.');
      return true;
    }
    const file = this.options.backups.paths.backupFile(manifest.file);
    this.options.backups.markInUse(backupId);
    try {
      await fs.access(file);
      let job = await this.updateJob(backupId, { status: 'uploading', attempts: ((await this.state()).jobs[backupId]?.attempts ?? 0) + 1 });
      await this.mirror(backupId, { status: 'uploading', fileId: null, uploadedAt: null, message: null });
      const folders = await this.ensureFolders(drive);

      // Already there (an earlier attempt finished but the app stopped before recording it)? Don't upload twice.
      const existing = (await drive.search(`${quote(folders.dailyId)} in parents and trashed = false and appProperties has { key='backupId' and value=${quote(backupId)} }`)).files;
      const match = existing.find((item) => this.matches(item, manifest));
      if (match) {
        await this.finish(backupId, match, manifest);
        return true;
      }

      // Resume a saved session, or start a new one.
      let offset = 0;
      let sessionUri = job.sessionUri;
      if (sessionUri) {
        const status = await drive.uploadStatus(sessionUri, manifest.size).catch(() => ({ expired: true as const }));
        if ('done' in status) return await this.complete(backupId, status.done, manifest, drive);
        if ('next' in status) offset = status.next;
        else sessionUri = null;
      }
      if (!sessionUri) {
        sessionUri = await drive.startUpload({
          name: basename(file),
          parents: [folders.dailyId],
          appProperties: { posBackup: '1', edition: this.options.edition, backupId, sha256: manifest.sha256, createdAt: manifest.createdAt, kind: manifest.kind },
          description: `${EDITION_FOLDER[this.options.edition]} backup made ${manifest.createdAt}. Encrypted; opens only with the recovery password.`,
        }, manifest.size);
        offset = 0;
      }
      job = await this.updateJob(backupId, { sessionUri, offset });

      const chunkSize = this.options.chunkSize ?? CHUNK_SIZE;
      const handle = await fs.open(file, 'r');
      try {
        for (;;) {
          this.progress = { backupId, sentBytes: offset, totalBytes: manifest.size };
          const length = Math.min(chunkSize, manifest.size - offset);
          const buffer = Buffer.alloc(length);
          await handle.read(buffer, 0, length, offset);
          const result = await drive.uploadChunk(sessionUri, buffer, offset, manifest.size);
          if ('done' in result) return await this.complete(backupId, result.done, manifest, drive);
          if ('expired' in result) {
            await this.updateJob(backupId, { sessionUri: null, offset: 0 });
            throw new DriveError('server', 'The upload session expired; starting again.');
          }
          offset = result.next;
          // Saved after every chunk: an interruption resumes from here, even after a restart.
          await this.updateJob(backupId, { offset });
        }
      } finally {
        await handle.close();
      }
    } catch (error) {
      return this.failJob(backupId, error);
    } finally {
      this.progress = null;
      this.options.backups.releaseInUse(backupId);
    }
  }

  private matches(item: DriveFile, manifest: BackupManifest): boolean {
    return !item.trashed && Number(item.size) === manifest.size && item.appProperties?.sha256 === manifest.sha256 && item.appProperties?.edition === this.options.edition;
  }

  /** Checks what Google stored against the local file before calling it uploaded. */
  private async complete(backupId: string, uploaded: DriveFile, manifest: BackupManifest, drive: DriveClient): Promise<boolean> {
    const stored = await drive.getFile(uploaded.id);
    const sizeOk = Number(stored.size) === manifest.size;
    let digestOk: boolean;
    if (stored.sha256Checksum) digestOk = sameDigest(stored.sha256Checksum, manifest.sha256);
    else if (stored.md5Checksum) digestOk = stored.md5Checksum === (await md5File(this.options.backups.paths.backupFile(manifest.file)));
    else digestOk = false;
    if (!sizeOk || !digestOk || !this.matches(stored, manifest)) {
      await drive.deleteFile(stored.id).catch(() => undefined);
      await this.updateJob(backupId, { sessionUri: null, offset: 0 });
      throw new DriveError('server', 'The uploaded copy did not match the backup; it was removed and will be uploaded again.');
    }
    await this.finish(backupId, stored, manifest);
    return true;
  }

  private async finish(backupId: string, stored: DriveFile, manifest: BackupManifest): Promise<void> {
    const at = this.now().toISOString();
    await this.updateJob(backupId, { status: 'uploaded', fileId: stored.id, uploadedAt: at, sessionUri: null, offset: manifest.size, lastError: null });
    const state = await this.state();
    state.lastUploadAt = at;
    state.lastError = null;
    await this.save(state);
    await this.mirror(backupId, { status: 'uploaded', fileId: stored.id, uploadedAt: at, message: null });
    await this.options.backups.store.log({ type: 'usb-copy', outcome: 'success', backupId, message: `Backup ${backupId} uploaded to Google Drive and checked.` });
    this.options.logger.info({ backupId }, 'Backup uploaded to Google Drive');
  }

  private async dropJob(backupId: string, message: string): Promise<void> {
    const state = await this.state();
    delete state.jobs[backupId];
    await this.save(state);
    this.options.logger.info({ backupId }, message);
  }

  /** Records a failure and decides when to try again: sooner for a dropped connection, much later for a full Drive. */
  private async failJob(backupId: string, error: unknown): Promise<boolean> {
    const drive = error instanceof DriveError ? error : new DriveError('server', (error as Error).message);
    const state = await this.state();
    const job = state.jobs[backupId];
    if (!job) return false;
    const delay = drive.kind === 'quota' ? QUOTA_DELAY_MS : Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** Math.max(0, job.attempts - 1));
    const jitter = Math.floor(Math.random() * Math.min(15_000, delay / 4));
    Object.assign(job, { status: 'failed', nextAttemptAt: new Date(this.now().getTime() + delay + jitter).toISOString(), lastError: drive.message });
    state.lastError = { at: this.now().toISOString(), message: drive.message, kind: drive.kind };
    await this.save(state);
    await this.mirror(backupId, { status: 'failed', fileId: null, uploadedAt: null, message: drive.message });
    if (drive.kind === 'revoked') {
      this.revoked = true;
      this.drive = null;
    }
    await this.options.backups.store.log({ type: 'usb-copy', outcome: 'failure', backupId, message: `Google Drive upload of ${backupId} failed: ${drive.message}` });
    this.options.logger.warn({ backupId, kind: drive.kind }, 'Google Drive upload failed; will retry');
    // A dropped connection, a full Drive or revoked access affects every job: stop this round.
    return !['network', 'quota', 'revoked', 'auth'].includes(drive.kind);
  }

  private async recordError(error: unknown): Promise<void> {
    const drive = error instanceof DriveError ? error : new DriveError('server', (error as Error).message);
    if (drive.kind === 'revoked') { this.revoked = true; this.drive = null; }
    const state = await this.state();
    state.lastError = { at: this.now().toISOString(), message: drive.message, kind: drive.kind };
    await this.save(state);
  }

  /* ---------- Cloud backups and restore ---------- */

  /** Backups in this installation's own Drive folder, marked with its edition. Nothing else is listed. */
  async list(): Promise<CloudBackupDto[]> {
    const drive = this.requireConnected();
    try {
      const folders = await this.ensureFolders(drive);
      const result: CloudBackupDto[] = [];
      let pageToken: string | undefined;
      do {
        const page = await drive.search(`${quote(folders.dailyId)} in parents and trashed = false and appProperties has { key='posBackup' and value='1' }`, pageToken);
        for (const item of page.files) {
          if (item.appProperties?.edition !== this.options.edition) continue;
          result.push({ fileId: item.id, name: item.name, backupId: item.appProperties?.backupId ?? null, createdAt: item.appProperties?.createdAt ?? item.createdTime ?? null, size: item.size ? Number(item.size) : null, edition: item.appProperties?.edition ?? null });
        }
        pageToken = page.nextPageToken;
      } while (pageToken);
      return result.sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
    } catch (error) {
      await this.recordError(error);
      throw toAppError(error);
    }
  }

  /**
   * Downloads a cloud backup and hands it to the existing restore check. Only files in this installation's
   * own folder, made for this edition, can be downloaded; the download is checked against the checksum
   * recorded at upload before anything else looks at it.
   */
  async preflightRestore(fileId: string, password?: string): Promise<RestorePreflightDto> {
    const drive = this.requireConnected();
    if (!/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) throw new AppError(400, 'CLOUD_FILE_INVALID', 'Not a valid cloud backup.');
    const target = join(this.options.backups.paths.folder('staging'), `cloud-${randomBytes(8).toString('hex')}.posbk`);
    try {
      const folders = await this.ensureFolders(drive);
      const meta = await drive.getFile(fileId);
      if (meta.trashed || !(meta.parents ?? []).includes(folders.dailyId) || meta.appProperties?.posBackup !== '1') {
        throw new AppError(403, 'CLOUD_FILE_NOT_ALLOWED', 'That file is not one of this installation\'s cloud backups.');
      }
      if (meta.appProperties?.edition !== this.options.edition) {
        throw new AppError(409, 'BACKUP_EDITION_MISMATCH', 'This cloud backup belongs to the other business edition and can\'t be restored here.');
      }
      await drive.download(fileId, target);
      const expected = meta.appProperties?.sha256;
      const actual = await sha256File(target);
      if (!expected || !sameDigest(actual, expected) || (meta.sha256Checksum && !sameDigest(actual, meta.sha256Checksum))) {
        throw new AppError(422, 'BACKUP_DAMAGED', 'The downloaded backup does not match the checksum recorded when it was uploaded: it is damaged.');
      }
      return await this.options.backups.preflight({ filePath: target, from: 'cloud' }, password);
    } catch (error) {
      await this.recordError(error).catch(() => undefined);
      throw toAppError(error);
    } finally {
      await fs.rm(target, { force: true });
    }
  }
}

function toAppError(error: unknown): unknown {
  if (!(error instanceof DriveError)) return error;
  const codes: Record<string, [number, string]> = {
    revoked: [409, 'CLOUD_RECONNECT_NEEDED'], auth: [409, 'CLOUD_RECONNECT_NEEDED'], quota: [507, 'CLOUD_QUOTA_EXCEEDED'], network: [503, 'CLOUD_OFFLINE'],
    rate: [503, 'CLOUD_BUSY'], server: [503, 'CLOUD_UNAVAILABLE'], 'not-found': [404, 'CLOUD_FILE_NOT_FOUND'], permission: [403, 'CLOUD_FILE_NOT_ALLOWED'], 'bad-request': [400, 'CLOUD_REQUEST_REFUSED'],
  };
  const [status, code] = codes[error.kind] ?? [503, 'CLOUD_UNAVAILABLE'];
  return new AppError(status, code, error.message);
}

const quote = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

async function md5File(file: string): Promise<string> {
  const hash = createHash('md5');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}
