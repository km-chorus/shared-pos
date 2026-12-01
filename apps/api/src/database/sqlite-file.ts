import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
import { createRequire } from 'node:module';
import type { Edition } from '@pos/database';

/**
 * Work on the SQLite database file itself, outside Prisma: applying the shipped migrations, taking consistent
 * copies (backups, the copy kept before an update), and checking a file before it is used (restores).
 *
 * Uses Node's built-in SQLite (node:sqlite), so no extra native module ships with the app. Each function opens
 * the file, does its work and closes it again; a running Prisma client may have the same file open (SQLite's
 * WAL mode lets a copy be read while the till keeps writing).
 */

// node:sqlite is loaded on first use, and its one-time "experimental" notice is kept out of the logs.
const nodeRequire = createRequire(import.meta.url);
let sqlite: typeof import('node:sqlite') | null = null;
function sqliteModule(): typeof import('node:sqlite') {
  if (!sqlite) {
    const emit = process.emitWarning;
    process.emitWarning = ((warning: string | Error, ...rest: unknown[]) => {
      const text = typeof warning === 'string' ? warning : warning.message;
      if (/SQLite is an experimental feature/i.test(text)) return;
      (emit as (...args: unknown[]) => void).call(process, warning, ...rest);
    }) as typeof process.emitWarning;
    try {
      sqlite = nodeRequire('node:sqlite') as typeof import('node:sqlite');
    } finally {
      process.emitWarning = emit;
    }
  }
  return sqlite;
}

export type Database = DatabaseSyncType;

/** The built-in SQLite this app relies on is missing or does not work as expected. */
export class SqliteRuntimeError extends Error {}

/** Negative when `version` ('3.46.0') is older than `minimum` ([3, 37, 0]), 0 when equal, positive when newer. */
export function compareVersions(version: string, minimum: number[]): number {
  const parts = version.split('.').map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < minimum.length; index += 1) {
    const difference = (parts[index] ?? 0) - minimum[index]!;
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The oldest SQLite with everything used here (VACUUM INTO, UPSERT, the online backup API used through Node). */
const MINIMUM_SQLITE = [3, 37, 0];

/**
 * Checked once at start-up, before anything touches the shop's database: Node's built-in SQLite (in Electron's
 * Node) is there, has the functions this app uses, opens a database, runs SQL, enforces foreign keys, and is recent
 * enough. Electron is pinned, but node:sqlite is still marked experimental upstream, so an Electron upgrade that
 * changed it must stop the app with a clear message, not fail later in the middle of a backup. Returns the version.
 */
export function verifySqliteRuntime(): string {
  let module: typeof import('node:sqlite');
  try {
    module = sqliteModule();
  } catch (error) {
    throw new SqliteRuntimeError(`The built-in SQLite is not available (${error instanceof Error ? error.message : 'unknown'}).`);
  }
  if (typeof module.DatabaseSync !== 'function' || typeof module.backup !== 'function') throw new SqliteRuntimeError('The built-in SQLite lacks functions this app needs (DatabaseSync, backup).');
  try {
    const db = new module.DatabaseSync(':memory:', { enableForeignKeyConstraints: true });
    try {
      const version = String((db.prepare('SELECT sqlite_version() AS v').get() as { v: string }).v);
      if (compareVersions(version, MINIMUM_SQLITE) < 0) throw new SqliteRuntimeError(`The built-in SQLite ${version} is older than ${MINIMUM_SQLITE.join('.')}.`);
      db.exec('CREATE TABLE parent (id INTEGER PRIMARY KEY); CREATE TABLE child (id INTEGER PRIMARY KEY, parentId INTEGER NOT NULL REFERENCES parent(id))');
      db.exec('INSERT INTO parent (id) VALUES (1) ON CONFLICT(id) DO NOTHING');
      let enforced = false;
      try { db.exec('INSERT INTO child (parentId) VALUES (99)'); } catch { enforced = true; }
      if (!enforced) throw new SqliteRuntimeError('The built-in SQLite does not enforce foreign keys.');
      return version;
    } finally {
      db.close();
    }
  } catch (error) {
    if (error instanceof SqliteRuntimeError) throw error;
    throw new SqliteRuntimeError(`The built-in SQLite does not work (${error instanceof Error ? error.message : 'unknown'}).`);
  }
}

/** How long to wait for another connection (the running service) to finish a write, in milliseconds. */
const BUSY_TIMEOUT_MS = 15_000;

/** Opens a database file. Foreign keys are enforced and the file waits, rather than fails, while it is busy. */
export function openDatabase(file: string, options: { readOnly?: boolean } = {}): Database {
  const { DatabaseSync } = sqliteModule();
  const db = new DatabaseSync(file, { readOnly: options.readOnly ?? false, enableForeignKeyConstraints: true });
  db.exec(`PRAGMA busy_timeout = ${BUSY_TIMEOUT_MS}`);
  return db;
}

export function withDatabase<T>(file: string, work: (db: Database) => T, options: { readOnly?: boolean } = {}): T {
  const db = openDatabase(file, options);
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/**
 * The settings every POS database runs with. WAL (write-ahead log): readers (a backup copy, reports) never block
 * the till and the till never blocks them, and a power cut cannot leave a half-written page. FULL synchronous:
 * a completed sale is on the disk before the till is told it is done. Both are stored in the file / set per
 * connection, so this is called whenever the service opens the database.
 */
export function applyDurabilitySettings(db: Database): void {
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA synchronous = FULL');
}

const quote = (text: string) => `'${text.replace(/'/g, "''")}'`;

/**
 * A consistent copy of a live database in one file (no -wal or -shm beside it), taken with VACUUM INTO: it reads
 * the database as of one moment, including changes still in the write-ahead log, while the till keeps working.
 * The target must not exist yet.
 */
export function snapshotDatabase(source: string, target: string): void {
  withDatabase(source, (db) => db.exec(`VACUUM INTO ${quote(target)}`), { readOnly: true });
}

/**
 * Replaces the whole content of the database `destination` with that of `source`, using SQLite's online backup:
 * the copy is made through SQLite's own locking, as one transaction, so other connections that have the file open
 * (the service, a test) see either all the old data or all the new, never a mixture, and a copy that fails part-way
 * (or a power cut) leaves the destination exactly as it was. No file is renamed or deleted.
 */
export async function copyDatabaseInto(source: string, destination: string, options: { stallMs?: number } = {}): Promise<void> {
  const stallMs = options.stallMs ?? 2 * 60_000;
  // While another program holds the destination locked, SQLite refuses the copy at once (before copying anything,
  // with the misleading message "not an error"); the destination is untouched. Try again until it is free, for as
  // long as a stalled copy is allowed.
  const giveUpAt = Date.now() + stallMs;
  for (let attempt = 1; ; attempt += 1) {
    const outcome = await copyOnce(source, destination, stallMs);
    if (outcome === 'copied') return;
    if (Date.now() > giveUpAt) throw new CopyStalledError(`The database stayed locked by another program for ${Math.round(stallMs / 1000)} s, so the data could not be copied; the database was left as it was.`);
    await new Promise((resolve) => setTimeout(resolve, Math.min(1000, 100 * attempt)));
  }
}

/** One attempt: 'copied', or 'busy' when SQLite refused to start because the destination was locked. */
async function copyOnce(source: string, destination: string, stallMs: number): Promise<'copied' | 'busy'> {
  const db = openDatabase(source, { readOnly: true });
  let lastProgress = Date.now();
  let cancelled = false;
  let stuckForGood = false;
  let steps = 0;
  // A copy that stops making progress (another program holding the file, a failing disk) is cancelled at its next
  // step: SQLite then rolls the destination back, so it holds exactly what it held before.
  const watchdog = setInterval(() => { if (Date.now() - lastProgress > stallMs) cancelled = true; }, Math.min(1000, stallMs / 4));
  try {
    const copying = sqliteModule().backup(db, destination, {
      rate: 256,
      progress: () => {
        if (cancelled) throw new CopyStalledError(`Copying the data stopped making progress for ${Math.round(stallMs / 1000)} s and was cancelled; the database was left as it was.`);
        steps += 1;
        lastProgress = Date.now();
      },
    }).catch((error: unknown) => {
      // Refused before the first step because the destination is locked: nothing was written; try again later.
      if (steps === 0 && !(error instanceof CopyStalledError) && /not an error|busy|locked/i.test(error instanceof Error ? error.message : '')) return 'busy' as const;
      throw error;
    });
    // If even cancelling does not end it (no further step happens), say so: the outcome is then unknown.
    let settled = false;
    const stuck = new Promise<never>((_, reject) => {
      const check = setInterval(() => {
        if (settled) { clearInterval(check); return; }
        if (cancelled && Date.now() - lastProgress > stallMs * 2) { clearInterval(check); stuckForGood = true; reject(new CopyStuckError('Copying the data stopped and could not be cancelled.')); }
      }, Math.min(1000, stallMs / 4));
    });
    try {
      return (await Promise.race([copying, stuck])) === 'busy' ? 'busy' : 'copied';
    } finally {
      settled = true;
    }
  } finally {
    clearInterval(watchdog);
    // A copy that never ended still uses the source connection: it is left open rather than pulled from under it.
    if (!stuckForGood) db.close();
  }
}

/** A copy cancelled because it stopped making progress: the destination is unchanged. */
export class CopyStalledError extends Error {}
/** A copy that stopped and did not end when cancelled: the destination's state is not known for certain. */
export class CopyStuckError extends Error {}

/** Problems SQLite's own checks find in a file: page structure and indexes (integrity_check) and foreign keys. */
export function integrityProblems(db: Database): string[] {
  const problems: string[] = [];
  const integrity = db.prepare('PRAGMA integrity_check(20)').all() as Array<Record<string, unknown>>;
  for (const row of integrity) {
    const text = String(Object.values(row)[0] ?? '');
    if (text !== 'ok') problems.push(`Integrity: ${text}`);
  }
  const keys = db.prepare('PRAGMA foreign_key_check').all() as Array<{ table: string; parent: string }>;
  if (keys.length > 0) problems.push(`${keys.length} record(s) point to records that do not exist (for example in ${keys[0]!.table}, to ${keys[0]!.parent}).`);
  return problems;
}

/* ---------- Migrations ---------- */

export interface Migration { name: string; sql: string; checksum: string }

/** The migrations shipped with this version of the app, oldest first. */
export async function shippedMigrations(folder: string): Promise<Migration[]> {
  const names = (await fs.readdir(folder, { withFileTypes: true })).filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name)).map((entry) => entry.name).sort();
  const result: Migration[] = [];
  for (const name of names) {
    const sql = await fs.readFile(join(folder, name, 'migration.sql'), 'utf8');
    result.push({ name, sql, checksum: createHash('sha256').update(sql).digest('hex') });
  }
  return result;
}

/** Prisma's bookkeeping table, as `prisma migrate deploy` creates it for SQLite. */
const MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS "_prisma_migrations" (
    "id"                    TEXT PRIMARY KEY NOT NULL,
    "checksum"              TEXT NOT NULL,
    "finished_at"           DATETIME,
    "migration_name"        TEXT NOT NULL,
    "logs"                  TEXT,
    "rolled_back_at"        DATETIME,
    "started_at"            DATETIME NOT NULL DEFAULT current_timestamp,
    "applied_steps_count"   INTEGER UNSIGNED NOT NULL DEFAULT 0
)`;

export interface MigrationRecords { applied: string[]; unfinished: string[] }

/** Creates Prisma's bookkeeping table in a new database. */
export function ensureMigrationsTable(db: Database): void {
  db.exec(MIGRATIONS_TABLE);
}

/** The migrations recorded in a database (it must have the bookkeeping table). */
export function migrationRecords(db: Database): MigrationRecords {
  const rows = db.prepare('SELECT migration_name AS name, finished_at IS NOT NULL AS finished FROM "_prisma_migrations" WHERE rolled_back_at IS NULL ORDER BY migration_name').all() as Array<{ name: string; finished: number }>;
  return { applied: rows.filter((row) => Number(row.finished) === 1).map((row) => row.name), unfinished: rows.filter((row) => Number(row.finished) !== 1).map((row) => row.name) };
}

/** Tables holding business data (everything but SQLite's and Prisma's own). */
export function businessTables(db: Database): string[] {
  const rows = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name <> '_prisma_migrations' ORDER BY name").all() as Array<{ name: string }>;
  return rows.map((row) => row.name);
}

/**
 * Applies migrations in order, each in its own transaction, recorded the way Prisma records them. SQLite changes
 * tables inside a transaction too, so a migration that fails leaves the database exactly as it was.
 *
 * Foreign keys are switched off while a migration runs (SQLite's documented way to rebuild a table) and checked
 * before it is committed: a migration that would leave a record pointing at nothing is rolled back.
 */
export function applyMigrations(db: Database, migrations: Migration[]): void {
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (const migration of migrations) {
      const id = randomUUID();
      db.exec('BEGIN IMMEDIATE');
      try {
        db.prepare('INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count) VALUES (?, ?, ?, ?, 0)').run(id, migration.checksum, migration.name, Date.now());
        db.exec(migration.sql);
        const broken = db.prepare('PRAGMA foreign_key_check').all();
        if (broken.length > 0) throw new Error(`${migration.name} would leave ${broken.length} record(s) pointing to records that do not exist.`);
        db.prepare('UPDATE "_prisma_migrations" SET finished_at = ?, applied_steps_count = 1 WHERE id = ?').run(Date.now(), id);
        db.exec('COMMIT');
      } catch (error) {
        if (db.isTransaction) db.exec('ROLLBACK');
        throw new Error(`${migration.name}: ${error instanceof Error ? error.message : 'failed'}`);
      }
    }
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/* ---------- Checks on a database file ---------- */

export const REQUIRED_TABLES = ['users', 'sessions', 'business_settings', 'products', 'product_batches', 'inventory_movements', 'sales', 'sale_items', 'sale_item_allocations', 'payments', 'audit_logs', 'document_counters', 'installation', '_prisma_migrations'] as const;

export interface DatabaseCheck {
  ok: boolean;
  problems: string[];
  tables: number;
  products: number;
  movements: number;
  sales: number;
  edition: string | null;
  migrations: string[];
}

const EDITION_NAMES: Record<string, string> = { DRUG_STORE: 'Drug Store', AGRO_CHEMICALS: 'Agro-Chemicals', SUPERMARKET: 'Supermarket' };

/**
 * Checks a database file before it is put to use (a restore) or after a copy is made (a backup): SQLite's own
 * integrity and foreign-key checks, every table present, the edition, and that every product's stock agrees with
 * its movement history. Read-only: the file is not changed.
 */
export function checkDatabaseFile(file: string, expectedEdition: Edition): DatabaseCheck {
  return withDatabase(file, (db) => {
    const problems = integrityProblems(db);
    const names = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name));
    for (const required of REQUIRED_TABLES) if (!names.has(required)) problems.push(`Table ${required} is missing.`);
    let edition: string | null = null;
    let products = 0;
    let movements = 0;
    let sales = 0;
    let migrations: string[] = [];
    if (problems.length === 0) {
      edition = (db.prepare('SELECT edition FROM business_settings WHERE id = 1').get() as { edition?: string } | undefined)?.edition ?? null;
      if (edition && edition !== expectedEdition) problems.push(`The data belongs to the ${EDITION_NAMES[edition] ?? edition} edition.`);
      const count = (table: string) => Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n);
      products = count('products');
      movements = count('inventory_movements');
      sales = count('sales');
      const mismatched = db.prepare(`SELECT p.id FROM products p
        WHERE COALESCE((SELECT SUM(b.quantityRemaining) FROM product_batches b WHERE b.productId = p.id), 0)
           <> COALESCE((SELECT SUM(m.quantityIn) - SUM(m.quantityOut) FROM inventory_movements m WHERE m.productId = p.id), 0)
        LIMIT 5`).all();
      if (mismatched.length > 0) problems.push('Stock records and movement history disagree for some products.');
      migrations = migrationRecords(db).applied;
    }
    return { ok: problems.length === 0, problems, tables: names.size, products, movements, sales, edition, migrations };
  }, { readOnly: true });
}

/* ---------- The same checks, off the main thread ---------- */

/**
 * Runs SQLite work that reads a whole file (integrity checks, migrating a restored copy) in a worker thread, so the
 * local API keeps serving the till meanwhile: these calls are synchronous and grow with the shop's history (seconds
 * on a large database). One worker, started on first use and kept for later calls; it does not keep the process
 * alive. Where a worker cannot be started, the work runs here instead (as before), so it never fails for that.
 *
 * The worker's file: bundle/sqlite-worker.mjs in the installed app (a second entry of the API bundle),
 * dist/database/sqlite-worker.js when built with tsc, and the TypeScript source (through tsx) in tests and tsx runs.
 */
type WorkerRequest = import('./sqlite-worker.js').WorkerJob;
let worker: Worker | null = null;
let workerBroken = false;
let nextId = 1;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function workerFile(): { url: URL; execArgv?: string[] } | null {
  for (const name of ['./sqlite-worker.mjs', './sqlite-worker.js']) {
    const url = new URL(name, import.meta.url);
    if (existsSync(url)) return { url };
  }
  const source = new URL('./sqlite-worker.ts', import.meta.url);
  return existsSync(source) ? { url: source, execArgv: ['--import', 'tsx'] } : null;
}

function startWorker(): Worker | null {
  if (worker) return worker;
  if (workerBroken) return null;
  const file = workerFile();
  if (!file) { workerBroken = true; return null; }
  try {
    const started = new Worker(file.url, file.execArgv ? { execArgv: file.execArgv } : {});
    started.unref();
    started.on('message', (message: { id: number; result?: unknown; error?: string }) => {
      const waiting = pending.get(message.id);
      if (!waiting) return;
      pending.delete(message.id);
      if (message.error !== undefined) waiting.reject(new Error(message.error));
      else waiting.resolve(message.result);
    });
    const fail = (error: Error) => {
      worker = null;
      for (const [id, waiting] of pending) { pending.delete(id); waiting.reject(error); }
    };
    started.on('error', fail);
    started.on('exit', (code) => { if (pending.size > 0) fail(new Error(`The database check stopped unexpectedly (code ${code}).`)); worker = null; });
    worker = started;
    return worker;
  } catch {
    workerBroken = true;
    return null;
  }
}

/** For tests and support: whether checks run in a worker thread. */
export const checksRunInWorker = (): boolean => startWorker() !== null;

async function inWorker<T>(request: WorkerRequest, here: () => T): Promise<T> {
  const thread = startWorker();
  if (!thread) return here();
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    // Holds the process open only while a check is under way.
    thread.ref();
    const release = () => { if (pending.size === 0) worker?.unref(); };
    pending.set(id, { resolve: (value) => { release(); resolve(value as T); }, reject: (error) => { release(); reject(error); } });
    thread.postMessage({ id, request });
  });
}

/** checkDatabaseFile, in the worker thread. */
export const checkDatabaseFileAsync = (file: string, expectedEdition: Edition): Promise<DatabaseCheck> =>
  inWorker({ job: 'check', file, edition: expectedEdition }, () => checkDatabaseFile(file, expectedEdition));

/** SQLite's integrity and foreign-key checks on a file, and its table count, in the worker thread. */
export const integrityReportAsync = (file: string): Promise<{ problems: string[]; tables: number }> =>
  inWorker({ job: 'integrity', file }, () => withDatabase(file, (db) => ({
    problems: integrityProblems(db),
    tables: Number((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n),
  }), { readOnly: true }));

/** Applies migrations to a database file (a restored copy), in the worker thread. */
export const applyMigrationsToFileAsync = (file: string, migrations: Migration[]): Promise<void> =>
  inWorker({ job: 'migrate', file, migrations }, () => withDatabase(file, (db) => applyMigrations(db, migrations)));

/** The first bytes of every SQLite database file. */
export const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'latin1');

/** Removes a database file and the write-ahead log files that may sit beside it. */
export async function removeDatabaseFiles(file: string): Promise<void> {
  for (const suffix of ['', '-wal', '-shm', '-journal']) await fs.rm(`${file}${suffix}`, { force: true });
}
