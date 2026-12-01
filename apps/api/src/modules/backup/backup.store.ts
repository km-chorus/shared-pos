import { randomBytes } from 'node:crypto';
import { promises as fs, constants as fsConstants } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { BusinessEdition } from '@pos/shared-types';

/**
 * Where backups live and the small JSON files that describe them.
 *
 * <root>/<edition>/
 *   daily/  monthly/  pre-restore/   encrypted backups (.posbk)
 *   manifests/                       one JSON per backup (no secrets)
 *   logs/history.jsonl               every backup, copy, verification, clean-up and restore
 *   config.json  state.json          schedule, retention, USB target; scheduler progress
 *   tmp/  staging/                   work in progress; never treated as backups
 *
 * The root defaults to %APPDATA%\MedStock-AgroStock\backups: outside the installation folder, the source,
 * MySQL's data folder and temp, so updates and reinstalls leave it alone. Settings are kept here rather than in
 * the database, so restoring an old database can't change how backups are made.
 */

export const BACKUP_KINDS = ['daily', 'monthly', 'pre-restore'] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];
const SUBFOLDERS = [...BACKUP_KINDS, 'manifests', 'logs', 'tmp', 'staging'] as const;

export function defaultBackupRoot(): string {
  const appData = process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming');
  return join(appData, 'MedStock-AgroStock', 'backups');
}

export class BackupPaths {
  readonly dir: string;
  constructor(root: string, readonly edition: BusinessEdition) {
    this.dir = join(resolve(root), edition);
  }
  folder(name: (typeof SUBFOLDERS)[number]): string {
    return join(this.dir, name);
  }
  async ensure(): Promise<void> {
    for (const name of SUBFOLDERS) await fs.mkdir(this.folder(name), { recursive: true, mode: 0o700 });
  }
  /** A backup file's path from the relative name kept in its manifest; refuses anything outside the backup folder. */
  backupFile(relativePath: string): string {
    const full = resolve(this.dir, relativePath);
    if (!isInside(this.dir, full)) throw new Error('A backup path points outside the backup folder.');
    return full;
  }
  tempFile(extension: string): string {
    return join(this.folder('tmp'), `${Date.now()}-${randomBytes(6).toString('hex')}${extension}`);
  }
}

export function isInside(parent: string, child: string): boolean {
  const path = relative(resolve(parent), resolve(child));
  return path !== '' && !path.startsWith('..') && !isAbsolute(path);
}

/** Writes JSON so a crash mid-write can never leave a half-written file: temp file, then rename over. */
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  const temp = join(dirname(file), `.${basename(file)}.${randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  // On Windows, replacing a file fails (EPERM, EACCES or EBUSY) while another handle has it open, such as a
  // status read at the same moment, or an antivirus scan. Those holds last milliseconds: try again briefly.
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(temp, file);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 40 || !['EPERM', 'EACCES', 'EBUSY'].includes(code ?? '')) {
        await fs.rm(temp, { force: true }).catch(() => undefined);
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(100, 5 * (attempt + 1))));
    }
  }
}

async function readJson<T>(file: string, schema: z.ZodType<T>, fallback: T): Promise<T> {
  try {
    const parsed = schema.safeParse(JSON.parse(await fs.readFile(file, 'utf8')));
    return parsed.success ? parsed.data : fallback;
  } catch {
    return fallback;
  }
}

/* ---------- config.json ---------- */

export const backupConfigSchema = z.object({
  schedule: z.object({
    enabled: z.boolean(),
    /** Local time, HH:MM (24-hour). */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  }),
  retention: z.object({
    daily: z.number().int().min(7).max(365),
    monthly: z.number().int().min(0).max(120),
  }),
  usb: z
    .object({
      /** Absolute folder chosen by the owner, e.g. E:\MedStock backups. */
      path: z.string().min(3).max(260),
      /** Written to a marker file in that folder, so the drive is found again if its letter changes. */
      targetId: z.string().regex(/^[a-f0-9]{32}$/),
    })
    .nullable(),
});
export type BackupConfig = z.infer<typeof backupConfigSchema>;
export const DEFAULT_CONFIG: BackupConfig = { schedule: { enabled: true, time: '20:00' }, retention: { daily: 30, monthly: 12 }, usb: null };

/* ---------- state.json ---------- */

export const backupStateSchema = z.object({
  /** The last local date (YYYY-MM-DD) whose scheduled backup has been made. */
  lastScheduledDate: z.string().nullable(),
  /** Retries for the current scheduled date after a failure. */
  retry: z.object({ date: z.string(), attempts: z.number().int(), nextAt: z.string() }).nullable(),
  lastSuccessAt: z.string().nullable(),
  lastFailure: z.object({ at: z.string(), message: z.string() }).nullable(),
});
export type BackupState = z.infer<typeof backupStateSchema>;
const DEFAULT_STATE: BackupState = { lastScheduledDate: null, retry: null, lastSuccessAt: null, lastFailure: null };

/* ---------- manifests ---------- */

export const VERIFICATION_LEVELS = ['created', 'integrity-verified', 'restore-tested', 'failed'] as const;

export const manifestSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{10,80}$/),
  kind: z.enum(BACKUP_KINDS),
  edition: z.string(),
  database: z.string(),
  createdAt: z.string(),
  /** Local date of the schedule slot this backup fills, for scheduled backups. */
  scheduledFor: z.string().nullable(),
  trigger: z.enum(['scheduled', 'manual', 'pre-restore']),
  appVersion: z.string(),
  formatVersion: z.number().int(),
  encryption: z.string(),
  keyId: z.string(),
  /** Applied Prisma migrations at the time of the backup, oldest first: the schema version. */
  migrations: z.array(z.string()),
  /** Relative to the edition's backup folder. */
  file: z.string(),
  size: z.number().int().positive(),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  tables: z.number().int(),
  /** Product photos inside the backup (format 2). Older records have none. */
  images: z.number().int().min(0).default(0),
  verification: z.object({
    level: z.enum(VERIFICATION_LEVELS),
    checkedAt: z.string().nullable(),
    message: z.string().nullable(),
  }),
  usb: z.object({
    status: z.enum(['not-configured', 'pending', 'copied', 'failed']),
    copiedAt: z.string().nullable(),
    message: z.string().nullable(),
  }),
  /** Google Drive upload (Task 16C). Older manifests have none: not configured. */
  cloud: z.object({
    status: z.enum(['not-configured', 'pending', 'uploading', 'paused', 'uploaded', 'failed', 'auth-required']),
    fileId: z.string().nullable(),
    uploadedAt: z.string().nullable(),
    message: z.string().nullable(),
  }).default({ status: 'not-configured', fileId: null, uploadedAt: null, message: null }),
});
export type BackupManifest = z.infer<typeof manifestSchema>;

export interface HistoryEntry {
  at: string;
  type: 'backup' | 'verify' | 'usb-copy' | 'cloud' | 'retention' | 'restore' | 'settings' | 'scheduler';
  outcome: 'success' | 'failure' | 'info';
  backupId?: string;
  message: string;
}

export class BackupStore {
  constructor(readonly paths: BackupPaths) {}

  readConfig(): Promise<BackupConfig> {
    return readJson(join(this.paths.dir, 'config.json'), backupConfigSchema, DEFAULT_CONFIG);
  }
  writeConfig(config: BackupConfig): Promise<void> {
    return writeJsonAtomic(join(this.paths.dir, 'config.json'), config);
  }
  readState(): Promise<BackupState> {
    return readJson(join(this.paths.dir, 'state.json'), backupStateSchema, DEFAULT_STATE);
  }
  async updateState(change: Partial<BackupState>): Promise<BackupState> {
    const next = { ...(await this.readState()), ...change };
    await writeJsonAtomic(join(this.paths.dir, 'state.json'), next);
    return next;
  }

  async manifests(): Promise<BackupManifest[]> {
    const folder = this.paths.folder('manifests');
    const names = (await fs.readdir(folder).catch(() => [] as string[])).filter((name) => name.endsWith('.json'));
    const result: BackupManifest[] = [];
    for (const name of names) {
      const parsed = manifestSchema.safeParse(await fs.readFile(join(folder, name), 'utf8').then(JSON.parse).catch(() => null));
      if (parsed.success) result.push(parsed.data);
    }
    return result.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  async manifest(id: string): Promise<BackupManifest | null> {
    if (!/^[a-z0-9-]{10,80}$/.test(id)) return null;
    const parsed = manifestSchema.safeParse(await fs.readFile(join(this.paths.folder('manifests'), `${id}.json`), 'utf8').then(JSON.parse).catch(() => null));
    return parsed.success ? parsed.data : null;
  }
  saveManifest(manifest: BackupManifest): Promise<void> {
    return writeJsonAtomic(join(this.paths.folder('manifests'), `${manifest.id}.json`), manifestSchema.parse(manifest));
  }
  async removeManifest(id: string): Promise<void> {
    await fs.rm(join(this.paths.folder('manifests'), `${id}.json`), { force: true });
  }

  async log(entry: Omit<HistoryEntry, 'at'> & { at?: string }): Promise<void> {
    const line = JSON.stringify({ at: entry.at ?? new Date().toISOString(), ...entry });
    await fs.appendFile(join(this.paths.folder('logs'), 'history.jsonl'), `${line}\n`, { mode: 0o600 }).catch(() => undefined);
  }
  async history(limit = 200): Promise<HistoryEntry[]> {
    const text = await fs.readFile(join(this.paths.folder('logs'), 'history.jsonl'), 'utf8').catch(() => '');
    const entries: HistoryEntry[] = [];
    for (const line of text.split('\n').filter(Boolean).slice(-limit).reverse()) {
      try { entries.push(JSON.parse(line) as HistoryEntry); } catch { /* skip a torn line */ }
    }
    return entries;
  }
}

/**
 * A lock file so two app windows (or a crashed run) never back up or restore at the same time. A lock left by
 * a process that is no longer running, or older than three hours, is taken over.
 */
export async function acquireLock(file: string, operation: string): Promise<(() => Promise<void>) | null> {
  const body = JSON.stringify({ pid: process.pid, operation, at: new Date().toISOString() });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await fs.open(file, fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_WRONLY, 0o600);
      await handle.writeFile(body);
      await handle.close();
      return async () => { await fs.rm(file, { force: true }); };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const held = await fs.readFile(file, 'utf8').then((text) => JSON.parse(text) as { pid: number; at: string }).catch(() => null);
      const alive = held ? isRunning(held.pid) : false;
      const stale = !held || !alive || Date.now() - new Date(held.at).getTime() > 3 * 3_600_000;
      if (!stale || attempt > 0) return null;
      await fs.rm(file, { force: true });
    }
  }
  return null;
}

function isRunning(pid: number): boolean {
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
