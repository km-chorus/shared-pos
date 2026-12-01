import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createReadStream, promises as fs } from 'node:fs';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Logger } from 'pino';
import type { BusinessEdition, CloudBackupDto, CloudStatusDto, NetworkStatusDto, RestorePreflightDto } from '@pos/shared-types';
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
 * Offline first: uploads run in the background from a queue saved on disk (cloud.json, one record per backup).
 * A missing connection, an expired token, a full Drive or a restart only delay them; nothing in the shop ever
 * waits for Google.
 *
 * - **Internet and Drive are separate.** The network monitor says whether the internet is reachable; whether
 *   Google Drive accepts the access and answers is checked on its own (`drive` in the status).
 * - **When the internet comes back** (the monitor's change event), uploads held back only by the connection are
 *   due at once, Drive is checked, and the queue runs.
 * - **Resumable.** The session address and the bytes Google has confirmed are saved after every chunk, so an
 *   interrupted upload continues where it stopped, even after the app restarts.
 * - **One at a time.** A single worker uploads in order; a second request joins it. Before uploading, Drive is
 *   searched for the backup, so a copy that finished just before a crash is never uploaded twice.
 * - **Only intact files.** The local file's checksum is compared with the one recorded when it was verified,
 *   before every upload. A missing or changed file is never uploaded.
 */

export const EDITION_FOLDER: Record<BusinessEdition, string> = { 'drug-store': 'Drug Store', 'agro-chemicals': 'Agro-Chemicals', supermarket: 'Supermarket' };
export const ROOT_FOLDER = 'Retail POS Backups';
export const DAILY_FOLDER = 'Daily Backups';
/** 8 MiB: a multiple of 256 KiB, as Google requires for every chunk but the last. */
export const CHUNK_SIZE = 8 * 1024 * 1024;
export const BASE_DELAY_MS = 30_000;
export const MAX_DELAY_MS = 60 * 60_000;
export const QUOTA_DELAY_MS = 6 * 60 * 60_000;
/** A lost connection is retried soon (and at once when the network monitor sees the internet come back). */
export const PAUSED_RETRY_MS = 60_000;
/** How long a successful Drive check is trusted before the next round checks again. */
export const DRIVE_CHECK_TTL_MS = 10 * 60_000;
/** Upload records kept for backups that are no longer on this computer (history only). */
const HISTORY_KEPT = 200;

type JobStatus = 'pending' | 'uploading' | 'paused' | 'uploaded' | 'failed' | 'auth-required';
/** Why a job is not uploaded: Google's error kinds, plus problems with the local file. */
type FailureKind = DriveError['kind'] | 'missing' | 'checksum' | 'not-verified';

/** One upload in the persistent queue. */
export interface Job {
  /** Queue record id. */
  id: string;
  backupId: string;
  fileName: string;
  /** Where the file was when queued (for support). Uploads always read the path from the backup's manifest. */
  localPath: string;
  createdAt: string;
  size: number;
  sha256: string;
  status: JobStatus;
  /** Upload attempts that ended in an error (a dropped connection is not counted). */
  attempts: number;
  lastAttemptAt: string | null;
  /** When the next automatic attempt may start; null when it waits for the owner (or for reconnection). */
  nextAttemptAt: string | null;
  sessionUri: string | null;
  offset: number;
  fileId: string | null;
  uploadedAt: string | null;
  lastError: string | null;
  lastErrorKind: FailureKind | null;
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
const WAITING: JobStatus[] = ['pending', 'uploading', 'paused', 'failed'];
/** Failures that are about the connection or a passing Google problem: retried as soon as the internet is back. */
const TRANSIENT: FailureKind[] = ['network', 'server', 'rate'];
const CHECKING: NetworkStatusDto = { state: 'checking', reason: null, checkedAt: null, changedAt: null };

/** What the cloud service needs from the network monitor. */
export interface NetworkView {
  readonly online: boolean;
  status(): NetworkStatusDto;
  checkNow(): Promise<unknown>;
}

export interface CloudOptions {
  backups: BackupService;
  edition: BusinessEdition;
  clientId?: string | undefined;
  clientSecret?: string | undefined;
  baseUrl?: string | undefined;
  logger: Logger;
  /** The internet monitor. Without one (tests), the internet is assumed and only Google's answers count. */
  network?: NetworkView;
  now?: () => Date;
  chunkSize?: number;
}

export class CloudBackupService {
  private credentials: { refreshToken: string } | null = null;
  private drive: DriveClient | null = null;
  private revoked = false;
  private running: Promise<void> | null = null;
  private progress: CloudStatusDto['progress'] = null;
  private driveHealth: CloudStatusDto['drive'] = { state: 'unknown', checkedAt: null, message: null };
  private lock: Promise<void> = Promise.resolve();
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
      const saved = JSON.parse(await fs.readFile(this.file(), 'utf8')) as Partial<CloudState>;
      const state = { ...EMPTY_STATE, ...saved, jobs: { ...(saved.jobs ?? {}) } };
      // Records written by the first version of the queue lack some fields.
      for (const [id, job] of Object.entries(state.jobs)) state.jobs[id] = withDefaults(job);
      return state;
    } catch {
      return { ...EMPTY_STATE, jobs: {} };
    }
  }

  /**
   * Every change to the queue file goes through here, one at a time: read, change, write (atomically).
   * Without it, two changes made at the same moment (a new backup queued while an upload records its progress)
   * could each overwrite the other's.
   */
  private mutate<T>(change: (state: CloudState) => T | Promise<T>): Promise<T> {
    const run = this.lock.then(async () => {
      const state = await this.state();
      const result = await change(state);
      await writeJsonAtomic(this.file(), state);
      return result;
    });
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Reads the queue in turn with the changes, so a read never holds the file while it is being replaced. */
  private read(): Promise<CloudState> {
    const run = this.lock.then(() => this.state());
    this.lock = run.then(() => undefined, () => undefined);
    return run;
  }

  /* ---------- Start-up ---------- */

  /**
   * After a restart (or a crash, or a power cut): an upload that was running is set back to pending with its
   * session kept, so it resumes from the last byte Google confirmed; records whose backup file has gone are
   * marked; old history is trimmed. Nothing is uploaded twice and no backup is made because of this.
   */
  async recover(): Promise<{ resumed: number; missing: number }> {
    const manifests = new Map((await this.options.backups.store.manifests()).map((manifest) => [manifest.id, manifest]));
    const at = this.now().toISOString();
    const result = await this.mutate(async (state) => {
      let resumed = 0;
      const missing: string[] = [];
      for (const job of Object.values(state.jobs)) {
        const manifest = manifests.get(job.backupId);
        if (manifest) Object.assign(job, { fileName: basename(manifest.file), localPath: this.options.backups.paths.backupFile(manifest.file), createdAt: manifest.createdAt, size: manifest.size, sha256: manifest.sha256 });
        if (job.status === 'uploading') {
          Object.assign(job, { status: 'pending', nextAttemptAt: at });
          resumed += 1;
        }
        if (job.status !== 'uploaded' && job.status !== 'auth-required') {
          const present = manifest ? await fs.access(this.options.backups.paths.backupFile(manifest.file)).then(() => true, () => false) : false;
          if (!present) {
            Object.assign(job, { status: 'failed', nextAttemptAt: null, sessionUri: null, offset: 0, lastError: 'Not uploaded: the backup file is no longer on this computer.', lastErrorKind: 'missing' });
            missing.push(job.backupId);
          }
        }
      }
      // History of uploads whose backups were removed by the retention rules: keep the newest few.
      const gone = Object.values(state.jobs).filter((job) => job.status === 'uploaded' && !manifests.has(job.backupId)).sort((a, b) => (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''));
      for (const job of gone.slice(HISTORY_KEPT)) delete state.jobs[job.backupId];
      return { resumed, missing };
    });
    for (const id of result.missing) await this.mirror(id, { status: 'failed', fileId: null, uploadedAt: null, message: 'Not uploaded: the backup file is no longer on this computer.' });
    if (result.resumed > 0 || result.missing.length > 0) this.options.logger.info({ resumed: result.resumed, missing: result.missing.length }, 'Google Drive upload queue recovered');
    return { resumed: result.resumed, missing: result.missing.length };
  }

  /* ---------- Credentials (from Electron main only) ---------- */

  /** The refresh token, handed over by Electron main (which keeps it protected by Windows). */
  async setCredentials(refreshToken: string): Promise<void> {
    if (!this.configured) throw new AppError(409, 'CLOUD_NOT_CONFIGURED', 'Google Drive is not configured for this installation.');
    this.credentials = { refreshToken };
    this.revoked = false;
    this.drive = new DriveClient(this.endpoints, new TokenManager({ endpoints: this.endpoints, clientId: this.options.clientId!, clientSecret: this.options.clientSecret, refreshToken }));
    this.driveHealth = { state: 'unknown', checkedAt: null, message: null };
    // Uploads that waited for reconnection are due again, and backups made while disconnected are queued now.
    const resumed = await this.mutate((state) => {
      const ids: string[] = [];
      for (const job of Object.values(state.jobs)) {
        if (job.status !== 'auth-required') continue;
        Object.assign(job, { status: 'pending', nextAttemptAt: this.now().toISOString(), lastError: null, lastErrorKind: null });
        ids.push(job.backupId);
      }
      return ids;
    });
    for (const id of resumed) await this.mirror(id, { status: 'pending', fileId: null, uploadedAt: null, message: null });
    await this.enqueueAll();
    void this.processQueue();
  }

  async clearCredentials(): Promise<void> {
    this.credentials = null;
    this.drive = null;
    this.revoked = false;
    this.driveHealth = { state: 'unknown', checkedAt: null, message: null };
    await this.mutate((state) => { state.account = null; state.quota = null; });
    await this.options.backups.store.log({ type: 'cloud', outcome: 'info', message: 'Google Drive disconnected. Backups stay on this computer and the USB drive.' });
  }

  /* ---------- Status ---------- */

  async status(): Promise<CloudStatusDto> {
    const state = await this.read();
    const jobs = Object.values(state.jobs);
    const count = (...statuses: JobStatus[]) => jobs.filter((job) => statuses.includes(job.status)).length;
    const retries = jobs.filter((job) => WAITING.includes(job.status) && job.nextAttemptAt).map((job) => job.nextAttemptAt!).sort();
    return {
      state: !this.configured ? 'not-configured' : this.revoked ? 'reconnect-needed' : this.credentials ? 'connected' : 'disconnected',
      account: this.credentials || this.revoked ? state.account : null,
      folder: { ready: state.folders !== null, path: `${ROOT_FOLDER}/${EDITION_FOLDER[this.options.edition]}/${DAILY_FOLDER}` },
      quota: this.credentials ? state.quota : null,
      lastUploadAt: state.lastUploadAt,
      lastError: state.lastError,
      pending: count('pending', 'uploading', 'paused'),
      failed: count('failed'),
      uploaded: count('uploaded'),
      authRequired: count('auth-required'),
      drive: this.revoked ? { ...this.driveHealth, state: 'auth-required' } : this.credentials ? { ...this.driveHealth } : { state: 'unknown', checkedAt: null, message: null },
      network: this.options.network?.status() ?? CHECKING,
      progress: this.progress,
      nextAttemptAt: retries[0] ?? null,
    };
  }

  /**
   * Asks Google Drive itself: is the stored access still accepted (the token refresh) and does the Drive API
   * answer? Also refreshes the account name and storage figures shown in Settings. True when Drive is usable.
   */
  async checkDrive(): Promise<boolean> {
    const drive = this.drive;
    if (!drive) return false;
    try {
      const about = await drive.about();
      await this.mutate((state) => { state.account = { email: about.email, name: about.name }; state.quota = about.quota; });
      this.driveHealth = { state: 'available', checkedAt: this.now().toISOString(), message: null };
      return true;
    } catch (error) {
      await this.recordError(error);
      return false;
    }
  }

  /** Kept for the status route: the first look after connecting fetches the account details. */
  async refreshAccount(): Promise<void> {
    await this.checkDrive();
  }

  /* ---------- Network ---------- */

  /**
   * The network monitor's change event. When the internet comes back: uploads held back only by the connection
   * (or by Google being briefly unavailable) become due, Drive is checked again, and the queue runs.
   */
  async onNetworkChange(status: NetworkStatusDto, previous: NetworkStatusDto): Promise<void> {
    if (status.state !== 'online' || previous.state === 'online') return;
    const due = await this.mutate((state) => {
      let count = 0;
      for (const job of Object.values(state.jobs)) {
        const heldBack = job.status === 'paused' || (job.status === 'pending' && job.lastErrorKind !== null) || (job.status === 'failed' && job.lastErrorKind !== null && TRANSIENT.includes(job.lastErrorKind));
        if (!heldBack) continue;
        Object.assign(job, { status: 'pending', nextAttemptAt: this.now().toISOString() });
        count += 1;
      }
      return count;
    });
    // Whatever Drive said before the connection dropped is out of date.
    if (this.driveHealth.state !== 'quota-exceeded') this.driveHealth = { ...this.driveHealth, checkedAt: null };
    if (due > 0) this.options.logger.info({ due }, 'Internet is back: waiting Google Drive uploads resume');
    await this.processQueue();
  }

  /* ---------- Queue ---------- */

  /**
   * Queues one backup that was made and verified (daily or monthly; safety copies stay local, as with USB).
   * Already queued or uploaded: nothing to do, so a backup is never queued twice.
   */
  async enqueue(manifest: BackupManifest): Promise<void> {
    if (!this.wanted || manifest.kind === 'pre-restore') return;
    if (manifest.verification.level === 'failed' || manifest.verification.level === 'created') return;
    const status: JobStatus = this.revoked ? 'auth-required' : 'pending';
    const added = await this.mutate((state) => {
      if (state.jobs[manifest.id]) return false;
      state.jobs[manifest.id] = {
        id: randomUUID(), backupId: manifest.id, fileName: basename(manifest.file), localPath: this.options.backups.paths.backupFile(manifest.file), createdAt: manifest.createdAt,
        size: manifest.size, sha256: manifest.sha256, status, attempts: 0, lastAttemptAt: null, nextAttemptAt: status === 'pending' ? this.now().toISOString() : null,
        sessionUri: null, offset: 0, fileId: null, uploadedAt: null, lastError: null, lastErrorKind: null,
      };
      return true;
    });
    if (added) await this.mirror(manifest.id, { status, fileId: null, uploadedAt: null, message: status === 'auth-required' ? 'Waiting for Google Drive to be connected again.' : null });
  }

  private async enqueueAll(): Promise<void> {
    for (const manifest of await this.options.backups.store.manifests()) {
      if (manifest.kind !== 'pre-restore' && manifest.verification.level !== 'failed' && manifest.cloud.status !== 'uploaded') await this.enqueue(manifest);
    }
  }

  /** Owner's "Upload now": every backup not yet in Drive is queued and due now. Tried even if the monitor says offline. */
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
    await this.makeDue((job) => job.status !== 'uploaded' && job.status !== 'uploading');
    void this.processQueue({ evenOffline: true });
    return this.status();
  }

  /** Owner's "Retry failed uploads". */
  async retryFailed(): Promise<CloudStatusDto> {
    this.requireConnected();
    await this.makeDue((job) => job.status === 'failed' || job.status === 'paused');
    this.driveHealth = { ...this.driveHealth, checkedAt: null };
    void this.processQueue({ evenOffline: true });
    return this.status();
  }

  private async makeDue(which: (job: Job) => boolean): Promise<void> {
    await this.mutate((state) => {
      for (const job of Object.values(state.jobs)) if (which(job)) Object.assign(job, { status: 'pending', nextAttemptAt: this.now().toISOString() });
    });
  }

  private requireConnected(): DriveClient {
    if (!this.configured) throw new AppError(409, 'CLOUD_NOT_CONFIGURED', 'Google Drive is not configured for this installation. See GOOGLE_DRIVE_SETUP.md.');
    if (this.revoked) throw new AppError(409, 'CLOUD_RECONNECT_NEEDED', 'Google Drive access was revoked or has expired. Connect Google Drive again.');
    if (!this.drive) throw new AppError(409, 'CLOUD_NOT_CONNECTED', 'Connect Google Drive first.');
    return this.drive;
  }

  /**
   * Uploads every job that is due, one at a time. Single worker: a second call while one runs joins it, so two
   * uploads of the same backup can never run together. Skipped while the internet is known to be down (the
   * monitor starts it again when it returns), during a restore, and while Drive needs reconnecting.
   */
  processQueue(options: { evenOffline?: boolean } = {}): Promise<void> {
    if (!this.drive || this.revoked || this.options.backups.maintenance) return Promise.resolve();
    if (!options.evenOffline && this.options.network && !this.options.network.online) return Promise.resolve();
    this.running ??= this.runQueue().finally(() => { this.running = null; });
    return this.running;
  }

  private async runQueue(): Promise<void> {
    let driveChecked = false;
    for (;;) {
      const state = await this.read();
      const now = this.now().toISOString();
      const job = Object.values(state.jobs)
        .filter((item) => (item.status === 'pending' || item.status === 'paused' || item.status === 'failed') && item.nextAttemptAt !== null && item.nextAttemptAt <= now)
        .sort((a, b) => a.nextAttemptAt!.localeCompare(b.nextAttemptAt!) || a.createdAt.localeCompare(b.createdAt))[0];
      if (!job || !this.drive || this.revoked || this.options.backups.maintenance) return;
      // Before the first upload of a round: is the access still accepted and does Drive answer? (Cached briefly.)
      if (!driveChecked) {
        const fresh = this.driveHealth.state === 'available' && this.driveHealth.checkedAt !== null && this.now().getTime() - new Date(this.driveHealth.checkedAt).getTime() < DRIVE_CHECK_TTL_MS;
        if (!fresh && !(await this.checkDrive())) return;
        driveChecked = true;
      }
      const ok = await this.uploadJob(job.backupId);
      if (!ok) return; // stop the round; later jobs wait for the next check
    }
  }

  private async updateJob(backupId: string, change: Partial<Job> | ((job: Job) => Partial<Job>)): Promise<Job | null> {
    return this.mutate((state) => {
      const job = state.jobs[backupId];
      if (!job) return null;
      Object.assign(job, typeof change === 'function' ? change(job) : change);
      return { ...job };
    });
  }

  private async mirror(backupId: string, cloud: BackupManifest['cloud']): Promise<void> {
    const manifest = await this.options.backups.store.manifest(backupId);
    if (manifest) await this.options.backups.store.saveManifest({ ...manifest, cloud });
  }

  private async ensureFolders(drive: DriveClient): Promise<{ rootId: string; editionId: string; dailyId: string }> {
    const state = await this.read();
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
    await this.mutate((fresh) => { fresh.folders = folders; });
    return folders;
  }

  /** Uploads one backup. Returns false when the round should stop (offline, Drive unavailable, quota, revoked). */
  private async uploadJob(backupId: string): Promise<boolean> {
    const drive = this.drive!;
    const manifest = await this.options.backups.store.manifest(backupId);
    if (!manifest) {
      await this.block(backupId, 'missing', 'Not uploaded: the backup is no longer on this computer.');
      return true;
    }
    if (manifest.verification.level === 'failed' || manifest.verification.level === 'created') {
      await this.block(backupId, 'not-verified', 'Not uploaded: only backups that passed their check are uploaded.');
      return true;
    }
    const file = this.options.backups.paths.backupFile(manifest.file);
    this.options.backups.markInUse(backupId);
    try {
      // The file must still be here, and exactly as it was when it was verified: a missing, partial or changed
      // file is never uploaded.
      const actual = await sha256File(file).catch(() => null);
      if (actual === null) {
        await this.block(backupId, 'missing', 'Not uploaded: the backup file is no longer on this computer.');
        return true;
      }
      if (!sameDigest(actual, manifest.sha256)) {
        await this.block(backupId, 'checksum', 'Not uploaded: the backup file on this computer no longer matches the checksum recorded when it was made, so it may be damaged. Make a new backup.');
        return true;
      }

      let job = await this.updateJob(backupId, { status: 'uploading', lastAttemptAt: this.now().toISOString() });
      if (!job) return true;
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
        const status = await drive.uploadStatus(sessionUri, manifest.size).catch((error: unknown) => (error instanceof DriveError && ['network', 'revoked', 'auth'].includes(error.kind) ? Promise.reject(error) : { expired: true as const }));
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

  /** Recorded as uploaded only here, after Google returned the file and its size and checksum matched. */
  private async finish(backupId: string, stored: DriveFile, manifest: BackupManifest): Promise<void> {
    const at = this.now().toISOString();
    await this.mutate((state) => {
      const job = state.jobs[backupId];
      if (job) Object.assign(job, { status: 'uploaded', fileId: stored.id, uploadedAt: at, sessionUri: null, offset: manifest.size, nextAttemptAt: null, lastError: null, lastErrorKind: null });
      state.lastUploadAt = at;
      state.lastError = null;
    });
    this.driveHealth = { state: 'available', checkedAt: at, message: null };
    await this.mirror(backupId, { status: 'uploaded', fileId: stored.id, uploadedAt: at, message: null });
    await this.options.backups.store.log({ type: 'cloud', outcome: 'success', backupId, message: `Backup ${backupId} uploaded to Google Drive and checked.` });
    this.options.logger.info({ backupId }, 'Backup uploaded to Google Drive');
  }

  /** A problem with the local file: not retried automatically (the owner can retry, or make a new backup). */
  private async block(backupId: string, kind: FailureKind, message: string): Promise<void> {
    const job = await this.updateJob(backupId, { status: 'failed', nextAttemptAt: null, sessionUri: null, offset: 0, lastError: message, lastErrorKind: kind, lastAttemptAt: this.now().toISOString() });
    if (!job) return;
    await this.mirror(backupId, { status: 'failed', fileId: null, uploadedAt: null, message });
    await this.options.backups.store.log({ type: 'cloud', outcome: 'failure', backupId, message: `Google Drive upload of ${backupId}: ${message}` });
    this.options.logger.warn({ backupId, kind }, 'Backup not uploaded: problem with the local file');
  }

  /**
   * Records a failure and decides what happens next:
   * - connection lost: paused, resumed as soon as the internet is back (not counted as a failed attempt);
   * - access revoked or expired: every waiting upload waits for reconnection, never retried in a loop;
   * - Drive full: retried after hours, not seconds;
   * - anything else (Drive unavailable, a damaged copy): retried with exponential backoff, at most an hour apart.
   */
  private async failJob(backupId: string, error: unknown): Promise<boolean> {
    const drive = error instanceof DriveError ? error : new DriveError('server', (error as Error).message);
    if (drive.kind === 'revoked' || drive.kind === 'auth') {
      await this.recordError(drive);
      return false;
    }
    const now = this.now();
    const job = await this.updateJob(backupId, (current) => {
      if (drive.kind === 'network') {
        return { status: 'paused', nextAttemptAt: new Date(now.getTime() + PAUSED_RETRY_MS).toISOString(), lastError: drive.message, lastErrorKind: 'network' };
      }
      const attempts = current.attempts + 1;
      const delay = drive.kind === 'quota' ? QUOTA_DELAY_MS : Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (attempts - 1));
      const jitter = Math.floor(Math.random() * Math.min(15_000, delay / 4));
      return { status: 'failed', attempts, nextAttemptAt: new Date(now.getTime() + delay + jitter).toISOString(), lastError: drive.message, lastErrorKind: drive.kind };
    });
    await this.recordError(drive);
    if (!job) return false;
    await this.mirror(backupId, { status: job.status === 'paused' ? 'paused' : 'failed', fileId: null, uploadedAt: null, message: drive.message });
    if (drive.kind !== 'network') {
      await this.options.backups.store.log({ type: 'cloud', outcome: 'failure', backupId, message: `Google Drive upload of ${backupId} failed: ${drive.message}` });
    }
    this.options.logger.warn({ backupId, kind: drive.kind }, drive.kind === 'network' ? 'Google Drive upload paused: no connection' : 'Google Drive upload failed; will retry');
    // A dropped connection, an unavailable or full Drive affect every job: stop this round.
    return !['network', 'quota', 'server', 'rate'].includes(drive.kind);
  }

  /** What Google's answer means for Drive as a whole (separate from the internet), and the last problem shown. */
  private async recordError(error: unknown): Promise<void> {
    const drive = error instanceof DriveError ? error : new DriveError('server', (error as Error).message);
    const at = this.now().toISOString();
    if (drive.kind === 'revoked' || drive.kind === 'auth') {
      await this.needsReconnect(drive.kind === 'revoked' ? drive.message : 'Google Drive no longer accepts this app\'s access. Connect Google Drive again.');
    } else if (drive.kind === 'quota') {
      this.driveHealth = { state: 'quota-exceeded', checkedAt: at, message: drive.message };
    } else if (drive.kind === 'network') {
      this.driveHealth = { state: 'unavailable', checkedAt: at, message: 'Google Drive could not be reached.' };
      // The monitor may not have noticed yet: check the internet now rather than in up to 30 seconds.
      void this.options.network?.checkNow().catch(() => undefined);
    } else if (drive.kind === 'server' || drive.kind === 'rate') {
      this.driveHealth = { state: 'unavailable', checkedAt: at, message: drive.message };
    }
    await this.mutate((state) => { state.lastError = { at, message: drive.message, kind: drive.kind }; });
  }

  /** Access revoked or expired: uploads stop and wait (they are kept); the owner is told once, in Backup history. */
  private async needsReconnect(message: string): Promise<void> {
    const first = !this.revoked;
    this.revoked = true;
    this.drive = null;
    this.driveHealth = { state: 'auth-required', checkedAt: this.now().toISOString(), message };
    const waiting = await this.mutate((state) => {
      const ids: string[] = [];
      for (const job of Object.values(state.jobs)) {
        if (!WAITING.includes(job.status)) continue;
        Object.assign(job, { status: 'auth-required', nextAttemptAt: null, lastError: message, lastErrorKind: 'revoked' });
        ids.push(job.backupId);
      }
      return ids;
    });
    for (const id of waiting) await this.mirror(id, { status: 'auth-required', fileId: null, uploadedAt: null, message: 'Waiting for Google Drive to be connected again.' });
    if (first) {
      await this.options.backups.store.log({ type: 'cloud', outcome: 'failure', message: `Google Drive needs to be connected again (${waiting.length} backup${waiting.length === 1 ? '' : 's'} waiting). Open Settings → Backup and choose Connect again.` });
      this.options.logger.warn({ waiting: waiting.length }, 'Google Drive access refused: reconnection needed');
    }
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

/** Fills fields that records written by the first version of the queue (Task 16C) do not have. */
function withDefaults(job: Partial<Job> & { backupId: string }): Job {
  return {
    id: job.id ?? `q-${job.backupId}`, backupId: job.backupId, fileName: job.fileName ?? `${job.backupId}.posbk`, localPath: job.localPath ?? '', createdAt: job.createdAt ?? '',
    size: job.size ?? 0, sha256: job.sha256 ?? '', status: job.status ?? 'pending', attempts: job.attempts ?? 0, lastAttemptAt: job.lastAttemptAt ?? null,
    nextAttemptAt: job.nextAttemptAt === undefined ? new Date(0).toISOString() : job.nextAttemptAt, sessionUri: job.sessionUri ?? null, offset: job.offset ?? 0,
    fileId: job.fileId ?? null, uploadedAt: job.uploadedAt ?? null, lastError: job.lastError ?? null, lastErrorKind: job.lastErrorKind ?? null,
  };
}
