import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { delimiter, join } from 'node:path';
import { Writable } from 'node:stream';
import { createDatabaseClient, type PrismaClient } from '@pos/database';

/**
 * Everything that talks to MySQL's own tools. mysqldump makes the backup (no MySQL Workbench needed: both
 * tools ship with every MySQL Server installation). The password is handed to them in a temporary options
 * file readable only by this Windows user and deleted straight after, never on the command line (which other
 * programs can read) and never in a log.
 */

export interface MysqlTarget {
  user: string;
  password: string;
  host: string;
  port: number;
  database: string;
}

export function parseDatabaseUrl(url: string): MysqlTarget {
  const parsed = new URL(url);
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ''));
  if (!/^[A-Za-z0-9_]{1,54}$/.test(database)) throw new Error('The database name can only contain letters, numbers and underscores.');
  return { user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password), host: parsed.hostname || '127.0.0.1', port: Number(parsed.port || 3306), database };
}

/** The database used to test-restore and stage restores: the live name plus "_restore". It must be granted to the app's MySQL account. */
export const scratchName = (database: string) => `${database}_restore`;

export function urlFor(target: MysqlTarget, database: string): string {
  const auth = `${encodeURIComponent(target.user)}${target.password ? `:${encodeURIComponent(target.password)}` : ''}`;
  return `mysql://${auth}@${target.host}:${target.port}/${database}`;
}

export interface MysqlTools {
  dump: string;
  client: string;
}

/** Finds mysqldump and mysql: the configured folder, then PATH, then the newest C:\Program Files\MySQL\MySQL Server *\bin. */
export async function findMysqlTools(configured?: string): Promise<MysqlTools | null> {
  const exe = process.platform === 'win32' ? '.exe' : '';
  const candidates: string[] = [];
  if (configured) candidates.push(configured);
  candidates.push(...(process.env.PATH ?? '').split(delimiter).filter(Boolean));
  if (process.platform === 'win32') {
    for (const base of [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[]) {
      const mysqlRoot = join(base, 'MySQL');
      const servers = await fs.readdir(mysqlRoot).catch(() => [] as string[]);
      for (const name of servers.filter((entry) => /^MySQL Server \d/.test(entry)).sort().reverse()) candidates.push(join(mysqlRoot, name, 'bin'));
    }
  }
  for (const folder of candidates) {
    const dump = join(folder, `mysqldump${exe}`);
    const client = join(folder, `mysql${exe}`);
    if (existsSync(dump) && existsSync(client)) return { dump, client };
  }
  return null;
}

const optionValue = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Runs `work` with a private options file holding the connection details, and always deletes it. */
async function withOptionsFile<T>(target: MysqlTarget, tempFile: string, work: (path: string) => Promise<T>): Promise<T> {
  const lines = ['[client]', `user=${optionValue(target.user)}`, `host=${optionValue(target.host)}`, `port=${target.port}`];
  if (target.password) lines.push(`password=${optionValue(target.password)}`);
  await fs.writeFile(tempFile, `${lines.join('\n')}\n`, { mode: 0o600, flag: 'wx' });
  try {
    return await work(tempFile);
  } finally {
    await fs.rm(tempFile, { force: true });
  }
}

/** MySQL's error text, without anything that could be a secret, for logs and messages. */
function cleanError(stderr: string): string {
  return stderr.split('\n').map((line) => line.trim()).filter((line) => line && !/Using a password/i.test(line)).join(' ').replace(/password\s*[:=]\s*\S+/gi, 'password=***').slice(0, 300);
}

function finished(child: ChildProcessWithoutNullStreams, label: string): Promise<void> {
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr = (stderr + chunk.toString('utf8')).slice(-4000); });
  return new Promise((resolve, reject) => {
    child.on('error', (error) => reject(new Error(`${label} could not start: ${error.message}`)));
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${label} failed (exit ${code}). ${cleanError(stderr)}`.trim()))));
  });
}

/**
 * A consistent dump of one database, streamed. --single-transaction reads every InnoDB table from one
 * snapshot without locking the shop out. Routines and triggers are included; the result has no
 * CREATE DATABASE or USE, so it can only ever be loaded into the database it is pointed at.
 */
export async function dumpDatabase(tools: MysqlTools, target: MysqlTarget, tempFile: string, consume: (stdout: NodeJS.ReadableStream) => Promise<unknown>): Promise<void> {
  await withOptionsFile(target, tempFile, async (options) => {
    const child = spawn(tools.dump, [
      `--defaults-extra-file=${options}`, '--single-transaction', '--quick', '--routines', '--triggers', '--no-tablespaces',
      '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', '--hex-blob', '--skip-dump-date', '--protocol=TCP', target.database,
    ], { windowsHide: true });
    child.stdin.end();
    const done = finished(child, 'mysqldump');
    await Promise.all([consume(child.stdout), done]);
  });
}

/**
 * Loads a dump into `database` through the mysql client with local commands turned off (--skip-commands),
 * so nothing in a file can make the client run programs or read other files.
 */
export async function loadDatabase(tools: MysqlTools, target: MysqlTarget, database: string, tempFile: string, produce: (stdin: NodeJS.WritableStream) => Promise<unknown>): Promise<void> {
  await withOptionsFile(target, tempFile, async (options) => {
    const child = spawn(tools.client, [`--defaults-extra-file=${options}`, '--skip-commands', '--default-character-set=utf8mb4', '--protocol=TCP', `--database=${database}`], { windowsHide: true });
    child.stdout.resume();
    const done = finished(child, 'mysql');
    await Promise.all([produce(child.stdin), done]);
  });
}

/** Runs fixed SQL written by this module (never anything from a file) against a database. */
export async function runSql(tools: MysqlTools, target: MysqlTarget, database: string | null, sql: string, tempFile: string): Promise<void> {
  await withOptionsFile(target, tempFile, async (options) => {
    const child = spawn(tools.client, [`--defaults-extra-file=${options}`, '--skip-commands', '--protocol=TCP', ...(database ? [`--database=${database}`] : []), '-e', sql], { windowsHide: true });
    child.stdout.resume();
    child.stdin.end();
    await finished(child, 'mysql');
  });
}

const identifier = (name: string) => {
  if (!/^[A-Za-z0-9_]{1,64}$/.test(name)) throw new Error('Unexpected database or table name.');
  return `\`${name}\``;
};

/** Empties the scratch database (it holds only copies made by this module). Needs the scratch database to be granted. */
export async function resetScratch(tools: MysqlTools, target: MysqlTarget, tempFile: string): Promise<void> {
  const name = identifier(scratchName(target.database));
  await runSql(tools, target, null, `DROP DATABASE IF EXISTS ${name}; CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`, tempFile);
}

export async function dropScratch(tools: MysqlTools, target: MysqlTarget, tempFile: string): Promise<void> {
  await runSql(tools, target, null, `DROP DATABASE IF EXISTS ${identifier(scratchName(target.database))};`, tempFile).catch(() => undefined);
}

/** Removes every table from `database` (used on the live database only during a restore, after a verified safety backup). */
export async function dropAllTables(tools: MysqlTools, target: MysqlTarget, database: string, tempFile: string): Promise<void> {
  const prisma = createDatabaseClient(urlFor(target, database));
  try {
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`;
    if (rows.length === 0) return;
    await runSql(tools, target, database, `SET FOREIGN_KEY_CHECKS = 0; DROP TABLE ${rows.map((row) => identifier(row.name)).join(', ')}; SET FOREIGN_KEY_CHECKS = 1;`, tempFile);
  } finally {
    await prisma.$disconnect();
  }
}

/* ---------- Migrations (schema versions) ---------- */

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

export async function appliedMigrations(prisma: PrismaClient): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ name: string }>>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name`;
  return rows.map((row) => row.name);
}

/**
 * Brings a restored older database up to this version by applying the shipped migrations it lacks, in order,
 * and recording them the way Prisma does. Only migrations shipped with the app are ever run.
 */
export async function applyMissingMigrations(tools: MysqlTools, target: MysqlTarget, database: string, missing: Migration[], tempFile: () => string): Promise<void> {
  for (const migration of missing) {
    await loadDatabase(tools, target, database, tempFile(), async (stdin) => {
      stdin.end(migration.sql);
    });
    const id = randomUUID();
    await runSql(tools, target, database,
      `INSERT INTO _prisma_migrations (id, checksum, finished_at, migration_name, logs, rolled_back_at, started_at, applied_steps_count) VALUES ('${id}', '${migration.checksum}', NOW(3), '${migration.name.replace(/[^0-9A-Za-z_]/g, '')}', NULL, NULL, NOW(3), 1);`,
      tempFile());
  }
}

/* ---------- Checks on a database ---------- */

export const REQUIRED_TABLES = ['users', 'sessions', 'business_settings', 'products', 'product_batches', 'inventory_movements', 'sales', 'sale_items', 'sale_item_allocations', 'payments', 'audit_logs', 'document_counters', '_prisma_migrations'] as const;

export interface DatabaseCheck {
  ok: boolean;
  problems: string[];
  tables: number;
  products: number;
  movements: number;
  edition: string | null;
}

/** Validates a database after a restore: tables, storage engine, edition, and that stock agrees with its history. */
export async function checkDatabase(url: string, expectedEdition: 'DRUG_STORE' | 'AGRO_CHEMICALS'): Promise<DatabaseCheck> {
  const prisma = createDatabaseClient(url);
  const problems: string[] = [];
  try {
    const tables = await prisma.$queryRaw<Array<{ name: string; engine: string | null }>>`SELECT TABLE_NAME AS name, ENGINE AS engine FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_TYPE = 'BASE TABLE'`;
    const names = new Set(tables.map((table) => table.name));
    for (const required of REQUIRED_TABLES) if (!names.has(required)) problems.push(`Table ${required} is missing.`);
    for (const table of tables) if (table.engine && table.engine.toUpperCase() !== 'INNODB') problems.push(`Table ${table.name} does not use InnoDB.`);
    let edition: string | null = null;
    let products = 0;
    let movements = 0;
    if (problems.length === 0) {
      const settings = await prisma.$queryRaw<Array<{ edition: string }>>`SELECT edition FROM business_settings WHERE id = 1`;
      edition = settings[0]?.edition ?? null;
      if (edition && edition !== expectedEdition) problems.push(`The data belongs to the ${edition === 'DRUG_STORE' ? 'Drug Store' : 'Agro-Chemicals'} edition.`);
      products = Number((await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM products`)[0]?.n ?? 0);
      movements = Number((await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT COUNT(*) AS n FROM inventory_movements`)[0]?.n ?? 0);
      const mismatched = await prisma.$queryRaw<Array<{ id: string }>>`
        SELECT p.id FROM products p
        WHERE COALESCE((SELECT SUM(b.quantityRemaining) FROM product_batches b WHERE b.productId = p.id), 0)
           <> COALESCE((SELECT SUM(m.quantityIn) - SUM(m.quantityOut) FROM inventory_movements m WHERE m.productId = p.id), 0)
        LIMIT 5`;
      if (mismatched.length > 0) problems.push('Stock records and movement history disagree for some products.');
    }
    return { ok: problems.length === 0, problems, tables: tables.length, products, movements, edition };
  } finally {
    await prisma.$disconnect();
  }
}

/* ---------- Dump structure ---------- */

const FORBIDDEN = /^\s*(USE\s|CREATE\s+(DATABASE|SCHEMA|USER)\b|DROP\s+(DATABASE|SCHEMA|USER)\b|GRANT\s|REVOKE\s|ALTER\s+USER\b|SET\s+PASSWORD\b|INSTALL\s+(PLUGIN|COMPONENT)\b|LOAD\s+DATA\b|SHUTDOWN\b|\\!|SYSTEM\s)/i;

/**
 * Reads a decrypted dump as it streams past and checks that it is a complete mysqldump of a single database
 * with nothing unexpected in it: it starts with mysqldump's header, ends with its "Dump completed" line (so a
 * dump cut short is detected), creates tables, and contains no statements that act outside the database.
 */
export class DumpInspector extends Writable {
  tables = new Set<string>();
  problems: string[] = [];
  private head = '';
  private tail = '';
  private carry = '';
  private seenHeader = false;

  override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void): void {
    const text = this.carry + chunk.toString('utf8');
    if (this.head.length < 200) this.head += text.slice(0, 200 - this.head.length);
    if (!this.seenHeader && this.head.length >= 20) this.seenHeader = /^-- MySQL dump/.test(this.head);
    const lines = text.split('\n');
    this.carry = lines.pop() ?? '';
    for (const line of lines) this.inspect(line);
    this.tail = (this.tail + text).slice(-400);
    done();
  }

  override _final(done: (error?: Error | null) => void): void {
    if (this.carry) this.inspect(this.carry);
    done();
  }

  private inspect(line: string): void {
    const created = /^CREATE TABLE `([^`]+)`/.exec(line);
    if (created) this.tables.add(created[1]!);
    if (FORBIDDEN.test(line) && this.problems.length < 5) this.problems.push(`Unexpected statement: ${line.slice(0, 40)}`);
  }

  result(): { ok: boolean; problems: string[]; tables: string[] } {
    const problems = [...this.problems];
    if (!/^-- MySQL dump/.test(this.head)) problems.push('The contents are not a MySQL dump.');
    if (!/-- Dump completed/.test(this.tail)) problems.push('The dump is incomplete: it does not end with mysqldump\'s completion line.');
    if (this.tables.size === 0) problems.push('The dump contains no tables.');
    return { ok: problems.length === 0, problems, tables: [...this.tables] };
  }
}
