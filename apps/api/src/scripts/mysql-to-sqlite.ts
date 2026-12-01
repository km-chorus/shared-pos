import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabaseClient, Prisma, sqliteFilePath, type PrismaClient } from '@pos/database';
import { absoluteDatabaseUrl } from '../config/environment.js';
import { migrateToLatest } from '../database/migrate.js';
import { checkDatabaseFile, integrityProblems, removeDatabaseFiles, withDatabase } from '../database/sqlite-file.js';
import { createLogger } from '../logging/logger.js';

/**
 * MySQL-to-SQLite migration tool: copies one MySQL POS database (from before 2026-11-28) into a new SQLite
 * database file, then proves the copy complete.
 *
 *   npm run db:import-mysql -- --target file:./data/agro-chemicals.db
 *
 * Source: the MySQL database named by MYSQL_SOURCE_URL (in .env; never printed, never passed on a command line).
 * It is only read (SELECT): the tool never writes to MySQL and never deletes or changes a MySQL database.
 * Target: a NEW SQLite file (--target, or DATABASE_URL). The tool refuses a file that already holds data.
 *
 * An older MySQL database (one that had not yet received every MySQL update) is brought across too: its rows are
 * read as they are, columns added by later updates get the values those updates gave them (the batch-management
 * update's opening quantities and suppliers, taken from each batch's first delivery, exactly as it did), and the
 * MySQL database itself is left untouched.
 *
 * Every table is copied in one transaction (all or nothing). The copy is then verified:
 * - row counts per table, and every row field by field (a fingerprint of each table on both sides, over every
 *   column the MySQL database has);
 * - relationships (SQLite's foreign-key check) and the file's integrity;
 * - stock: per product, MySQL's and SQLite's batch quantities and movement history agree, and agree with each other;
 * - money: sales, discounts, line totals, payments and stock at cost add up to the same amounts on both sides.
 * A copy that fails any check is renamed *.failed and must not be used. A report (no secrets) is written beside
 * the new file. See docs/DATABASE.md, "Bringing MySQL data across".
 */

const here = dirname(fileURLToPath(import.meta.url));
const LEGACY_CLIENT = join(here, '../../../../node_modules/.prisma-mysql-legacy/client');
const LEGACY_MIGRATIONS = join(here, '../../../../packages/database/mysql-legacy/migrations');
const MIGRATIONS = join(here, '../../../../packages/database/prisma/migrations');

/** MySQL updates every source must have (the tables and columns this tool reads). */
const REQUIRED_LEGACY = ['20261117190200_init', '20261118124525_product_list_indexes', '20261118160000_inventory_movements'];
/** The MySQL update whose data this tool fills in itself when the source did not have it yet. */
const BATCH_MANAGEMENT = '20261119090000_batch_management';

/** The tables, in an order where every referenced row is copied first, with each one's model and primary key. */
const TABLES = [
  { model: 'User', delegate: 'user', table: 'users', key: 'id' },
  { model: 'BusinessSettings', delegate: 'businessSettings', table: 'business_settings', key: 'id' },
  { model: 'Session', delegate: 'session', table: 'sessions', key: 'id' },
  { model: 'Product', delegate: 'product', table: 'products', key: 'id' },
  { model: 'ProductBatch', delegate: 'productBatch', table: 'product_batches', key: 'id' },
  { model: 'Sale', delegate: 'sale', table: 'sales', key: 'id' },
  { model: 'SaleItem', delegate: 'saleItem', table: 'sale_items', key: 'id' },
  { model: 'SaleItemAllocation', delegate: 'saleItemAllocation', table: 'sale_item_allocations', key: 'id' },
  { model: 'Payment', delegate: 'payment', table: 'payments', key: 'id' },
  { model: 'InventoryMovement', delegate: 'inventoryMovement', table: 'inventory_movements', key: 'id' },
  { model: 'DocumentCounter', delegate: 'documentCounter', table: 'document_counters', key: 'name' },
  { model: 'AuditLog', delegate: 'auditLog', table: 'audit_logs', key: 'id' },
] as const;

type Row = Record<string, unknown>;
interface Delegate {
  findMany(args: { orderBy: Record<string, 'asc'>; take: number; skip: number }): Promise<Row[]>;
  createMany(args: { data: Row[] }): Promise<{ count: number }>;
}
interface LegacyClient {
  $disconnect(): Promise<void>;
  $queryRawUnsafe<T>(sql: string): Promise<T>;
}
const delegate = (client: unknown, name: string) => (client as Record<string, Delegate>)[name]!;

/** Each model's scalar fields and their types, from the SQLite schema (the target). */
const FIELDS = new Map(Prisma.dmmf.datamodel.models.map((model) => [model.name, new Map(model.fields.filter((field) => field.kind === 'scalar' || field.kind === 'enum').map((field) => [field.name, field.type]))]));

/**
 * A value as the SQLite schema's field type wants it, whatever form MySQL returned it in (raw reads give 1/0 for
 * booleans, text or objects for JSON, bigint for BIGINT). Used for writing and, on both sides, for comparing.
 */
function asFieldType(type: string | undefined, value: unknown): unknown {
  if (value === null || value === undefined) return null;
  switch (type) {
    case 'Boolean': return typeof value === 'boolean' ? value : Number(value) !== 0;
    case 'Int': return Number(value);
    case 'BigInt': return BigInt(value as number);
    case 'Decimal': return new Prisma.Decimal(String(value));
    case 'DateTime': return value instanceof Date ? value : new Date(value as string);
    case 'Json': return typeof value === 'string' ? JSON.parse(value) as unknown : value;
    default: return value;
  }
}

/** One field in a form that is the same on both sides: money to 4 places, dates as ISO text, JSON with sorted keys. */
function canonical(value: unknown): unknown {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'bigint') return Number(value);
  if (Prisma.Decimal.isDecimal(value)) return (value as Prisma.Decimal).toFixed(4);
  if (Array.isArray(value)) return value.map(canonical);
  if (typeof value === 'object') return Object.fromEntries(Object.keys(value as object).sort().map((key) => [key, canonical((value as Row)[key])]));
  return value;
}

/** A row in the target's types, limited to `columns` (the columns the MySQL database has). */
function typed(model: string, row: Row, columns: readonly string[]): Row {
  const fields = FIELDS.get(model)!;
  return Object.fromEntries(columns.filter((column) => fields.has(column)).map((column) => [column, asFieldType(fields.get(column), row[column])]));
}

/** A SHA-256 over every row of a table, in key order, over the given columns, each field in canonical form. */
function fingerprint(model: string, rows: Row[], columns: readonly string[]): string {
  const hash = createHash('sha256');
  for (const row of rows) hash.update(`${JSON.stringify(canonical(typed(model, row, columns)))}\n`);
  return hash.digest('hex');
}

const PAGE = 500;
const ident = (name: string) => { if (!/^[A-Za-z_]+$/.test(name)) throw new Error('Unexpected table name.'); return `\`${name}\``; };

/** Every row of a MySQL table as stored (SELECT only), in key order. */
async function readMysql(source: LegacyClient, table: string, key: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = await source.$queryRawUnsafe<Row[]>(`SELECT * FROM ${ident(table)} ORDER BY ${ident(key)} LIMIT ${PAGE} OFFSET ${offset}`);
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

async function readSqlite(target: PrismaClient, name: string, key: string): Promise<Row[]> {
  const rows: Row[] = [];
  for (let skip = 0; ; skip += PAGE) {
    const page = await delegate(target, name).findMany({ orderBy: { [key]: 'asc' }, take: PAGE, skip });
    rows.push(...page);
    if (page.length < PAGE) return rows;
  }
}

/**
 * What the MySQL batch-management update did to existing batches, done here for a source that did not have it:
 * the opening quantity and supplier come from the batch's first delivery (earliest by date, then id), and a
 * batch with no delivery record opens with what it received. Selling price empty, status active.
 */
function batchManagementBackfill(batches: Row[], movements: Row[]): Row[] {
  const first = new Map<string, Row>();
  const key = (movement: Row) => `${new Date(movement.occurredAt as string).toISOString()}|${String(movement.id)}`;
  for (const movement of movements) {
    if (movement.type !== 'STOCK_RECEIVED' || !movement.batchId) continue;
    const current = first.get(String(movement.batchId));
    if (!current || key(movement) < key(current)) first.set(String(movement.batchId), movement);
  }
  return batches.map((batch) => {
    const receipt = first.get(String(batch.id));
    const received = Number(batch.quantityReceived);
    return {
      ...batch,
      initialQuantity: receipt ? Number(receipt.quantityIn) : received > 0 ? received : 0,
      supplierName: receipt ? (receipt.supplierName ?? null) : null,
      sellingPrice: null,
      status: 'ACTIVE',
    };
  });
}

function argument(name: string): string | undefined {
  const index = process.argv.indexOf(`--${name}`);
  return index > 0 ? process.argv[index + 1] : undefined;
}

interface TableReport { table: string; source: number; target: number; sameRows: boolean }

async function main(): Promise<number> {
  const out = (line: string) => process.stdout.write(`${line}\n`);
  const sourceUrl = process.env.MYSQL_SOURCE_URL;
  if (!sourceUrl || !/^mysql:\/\//.test(sourceUrl)) {
    out('Set MYSQL_SOURCE_URL in .env to the MySQL database to bring across (mysql://user:password@127.0.0.1:3306/drug_store_db).');
    return 1;
  }
  const targetSetting = argument('target') ?? process.env.DATABASE_URL;
  if (!targetSetting?.startsWith('file:')) {
    out('Give the new database file: --target file:./data/drug-store.db (or set DATABASE_URL to a file: URL).');
    return 1;
  }
  const targetUrl = absoluteDatabaseUrl(targetSetting, process.cwd());
  const targetFile = sqliteFilePath(targetUrl);
  const sourceName = decodeURIComponent(new URL(sourceUrl).pathname.slice(1));
  out(`Source:   MySQL database ${sourceName} (read only)`);
  out(`Target:   ${targetFile}`);

  // The target must be new (or an empty file the app created): this tool never overwrites data.
  if (existsSync(targetFile)) {
    const rows = withDatabase(targetFile, (db) => {
      const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('users', 'products', 'business_settings', 'sales')").all() as Array<{ name: string }>).map((row) => row.name);
      return tables.reduce((sum, table) => sum + Number((db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n), 0);
    }, { readOnly: true });
    if (rows > 0) {
      out('Refused:  the target file already holds data. Choose a new file name; nothing was changed.');
      return 1;
    }
  }

  if (!existsSync(join(LEGACY_CLIENT, 'index.js'))) {
    out('The MySQL reader is not prepared. Run: npm run db:generate:mysql-legacy');
    return 1;
  }
  const require = createRequire(import.meta.url);
  const { PrismaClient: LegacyPrismaClient } = require(LEGACY_CLIENT) as { PrismaClient: new (options: unknown) => LegacyClient };
  const source = new LegacyPrismaClient({ datasources: { db: { url: sourceUrl } }, errorFormat: 'minimal' });
  let target: PrismaClient | null = null;
  const report: { startedAt: string; source: string; sourceSchema: string[]; filledIn: string[]; target: string; tables: TableReport[]; checks: string[]; problems: string[]; finishedAt?: string; result?: 'verified' | 'failed' } = {
    startedAt: new Date().toISOString(), source: `MySQL ${sourceName}`, sourceSchema: [], filledIn: [], target: basename(targetFile), tables: [], checks: [], problems: [],
  };
  try {
    // 1. Which MySQL version the source is at.
    const legacy = (await fs.readdir(LEGACY_MIGRATIONS)).filter((name) => /^\d{14}_/.test(name)).sort();
    const applied = (await source.$queryRawUnsafe<Array<{ name: string }>>('SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name')).map((row) => row.name);
    report.sourceSchema = applied;
    const unknown = applied.filter((name) => !legacy.includes(name));
    const lacking = REQUIRED_LEGACY.filter((name) => !applied.includes(name));
    if (unknown.length > 0 || lacking.length > 0) {
      out(`Refused:  ${unknown.length > 0 ? `the MySQL database has updates this tool does not know (${unknown.join(', ')})` : `the MySQL database is older than this tool reads (it lacks ${lacking.join(', ')})`}. Nothing was changed.`);
      return 1;
    }
    const later = legacy.filter((name) => !applied.includes(name));
    out(`Schema:   ${applied.at(-1)}${later.length > 0 ? ` (${later.length} later MySQL update(s) not applied there; their columns are filled in on the copy: ${later.join(', ')})` : ' (the last MySQL version)'}`);
    const settings = (await source.$queryRawUnsafe<Array<{ edition: string }>>('SELECT edition FROM business_settings WHERE id = 1'))[0];
    out(`Edition:  ${settings?.edition ?? 'not set (unclaimed database)'}`);

    // 2. Read everything from MySQL, as stored.
    const data = new Map<string, Row[]>();
    const columns = new Map<string, string[]>();
    for (const { model, table, key } of TABLES) {
      const rows = await readMysql(source, table, key);
      data.set(model, rows);
      const described = await source.$queryRawUnsafe<Array<{ Field: string }>>(`SHOW COLUMNS FROM ${ident(table)}`);
      columns.set(model, described.map((column) => column.Field));
    }

    // 3. The new file, with this version's tables, then every row in one transaction.
    const logger = createLogger({ LOG_LEVEL: 'warn', edition: 'drug-store' });
    await migrateToLatest({ databaseUrl: targetUrl, migrationsDir: MIGRATIONS, logger });
    let batches = data.get('ProductBatch')!;
    let batchColumns = columns.get('ProductBatch')!;
    if (later.includes(BATCH_MANAGEMENT)) {
      batches = batchManagementBackfill(batches, data.get('InventoryMovement')!);
      batchColumns = [...new Set([...batchColumns, 'initialQuantity', 'supplierName', 'sellingPrice', 'status'])];
      report.filledIn.push('product_batches: initialQuantity and supplierName from each batch\'s first delivery, status ACTIVE (as the MySQL batch-management update set them)');
    }
    target = createDatabaseClient(targetUrl);
    await target.$transaction(async (tx) => {
      for (const { model, delegate: name } of TABLES) {
        const rows = (model === 'ProductBatch' ? batches : data.get(model)!).map((row) => typed(model, row, model === 'ProductBatch' ? batchColumns : columns.get(model)!));
        for (let start = 0; start < rows.length; start += PAGE) await delegate(tx, name).createMany({ data: rows.slice(start, start + PAGE) });
      }
      // This copy's identities, for a future synchronisation (the MySQL database had none).
      await tx.installation.create({ data: { id: 1, databaseId: randomUUID(), deviceId: randomUUID() } });
    }, { timeout: 10 * 60_000, maxWait: 60_000 });
    out('Copied:   every table, in one transaction.');

    // 4. Verification: every row, field by field, over every column the MySQL database has.
    const copied = new Map<string, Row[]>();
    for (const { model, delegate: name, table, key } of TABLES) {
      const before = data.get(model)!;
      const after = await readSqlite(target, name, key);
      copied.set(model, after);
      const compared = columns.get(model)!;
      const sameRows = before.length === after.length && fingerprint(model, before, compared) === fingerprint(model, after, compared);
      report.tables.push({ table, source: before.length, target: after.length, sameRows });
      if (!sameRows) report.problems.push(`${table}: ${before.length} rows in MySQL, ${after.length} in SQLite${before.length === after.length ? ', and their contents differ' : ''}.`);
    }
    if (report.problems.length === 0) report.checks.push('Every table has the same rows, field by field, over every column the MySQL database has (counts and fingerprints match).');
    if (later.includes(BATCH_MANAGEMENT)) {
      const expected = fingerprint('ProductBatch', batches, batchColumns);
      if (expected !== fingerprint('ProductBatch', copied.get('ProductBatch')!, batchColumns)) report.problems.push('Batch opening quantities or suppliers were not filled in as the MySQL update would have.');
      else report.checks.push('Batch opening quantities and suppliers filled in exactly as the MySQL batch-management update sets them.');
    }

    // Relationships and the file's integrity.
    const fileProblems = withDatabase(targetFile, (db) => integrityProblems(db), { readOnly: true });
    if (fileProblems.length > 0) report.problems.push(...fileProblems);
    else report.checks.push('SQLite integrity check and foreign-key check pass: every reference points at an existing record.');

    // Stock: per product, on both sides, batch quantities and movement history.
    const stockSql = `SELECT p.id AS id,
        COALESCE((SELECT SUM(b.quantityRemaining) FROM product_batches b WHERE b.productId = p.id), 0) AS onHand,
        COALESCE((SELECT SUM(m.quantityIn) - SUM(m.quantityOut) FROM inventory_movements m WHERE m.productId = p.id), 0) AS ledger
      FROM products p ORDER BY p.id`;
    const stockOf = (rows: Array<{ id: string; onHand: unknown; ledger: unknown }>) => rows.map((row) => `${row.id}:${Number(row.onHand)}:${Number(row.ledger)}`);
    const mysqlStock = stockOf(await source.$queryRawUnsafe(stockSql));
    const sqliteStock = stockOf(await target.$queryRawUnsafe(stockSql));
    const unbalanced = sqliteStock.filter((line) => { const [, onHand, ledger] = line.split(':'); return onHand !== ledger; });
    if (JSON.stringify(mysqlStock) !== JSON.stringify(sqliteStock)) report.problems.push('Stock per product differs between MySQL and SQLite.');
    else if (unbalanced.length > 0) report.problems.push(`${unbalanced.length} product(s) have stock that disagrees with their movement history (as they did in MySQL).`);
    else report.checks.push(`Stock: ${sqliteStock.length} product(s); every product's batch quantities equal its movement history, the same as in MySQL.`);

    // Money: totals in exact decimal arithmetic on both sides.
    const money = (rows: (model: string) => Row[]) => {
      const sum = (model: string, field: string) => rows(model).reduce((total, row) => total.plus(new Prisma.Decimal(String(row[field] ?? '0'))), new Prisma.Decimal(0)).toFixed(2);
      const atCost = (model: string, quantity: string) => rows(model).reduce((total, row) => total.plus(new Prisma.Decimal(String(row.unitCost)).times(Number(row[quantity]))), new Prisma.Decimal(0)).toFixed(2);
      return { salesTotal: sum('Sale', 'totalAmount'), subtotal: sum('Sale', 'subtotal'), discounts: sum('Sale', 'discountTotal'), lineTotals: sum('SaleItem', 'lineTotal'), costOfSales: atCost('SaleItemAllocation', 'quantity'), payments: sum('Payment', 'amount'), stockValue: atCost('ProductBatch', 'quantityRemaining') };
    };
    const mysqlMoney = money((model) => data.get(model)!);
    const sqliteMoney = money((model) => copied.get(model)!);
    if (JSON.stringify(mysqlMoney) !== JSON.stringify(sqliteMoney)) report.problems.push(`Money totals differ: MySQL ${JSON.stringify(mysqlMoney)}, SQLite ${JSON.stringify(sqliteMoney)}.`);
    else report.checks.push(`Money: sales GHS ${sqliteMoney.salesTotal} (subtotal ${sqliteMoney.subtotal}, discounts ${sqliteMoney.discounts}), sale lines ${sqliteMoney.lineTotals}, cost of sales ${sqliteMoney.costOfSales}, payments ${sqliteMoney.payments}, stock at cost ${sqliteMoney.stockValue}: identical on both sides.`);

    // The app's own check of a database file (tables, edition, stock), as a restore would run it.
    if (settings?.edition) {
      const check = checkDatabaseFile(targetFile, settings.edition as never);
      if (!check.ok) report.problems.push(...check.problems.map((problem) => `App check: ${problem}`));
      else report.checks.push(`The app's own database check passes (${check.tables} tables).`);
    }
  } catch (error) {
    report.problems.push(`Stopped: ${error instanceof Error ? error.message.replace(/mysql:\/\/\S+/g, 'mysql://***').split('\n').filter(Boolean).slice(-1)[0] : 'unknown error'}`);
  } finally {
    await source.$disconnect().catch(() => undefined);
    await target?.$disconnect().catch(() => undefined);
  }

  report.finishedAt = new Date().toISOString();
  report.result = report.problems.length === 0 ? 'verified' : 'failed';
  for (const line of report.tables) out(`  ${line.table.padEnd(22)} MySQL ${String(line.source).padStart(6)}   SQLite ${String(line.target).padStart(6)}   ${line.sameRows ? 'same rows' : 'DIFFERENT'}`);
  for (const filled of report.filledIn) out(`FILLED IN ${filled}`);
  for (const check of report.checks) out(`OK        ${check}`);
  for (const problem of report.problems) out(`PROBLEM   ${problem}`);
  if (report.result === 'failed' && existsSync(targetFile)) {
    // Never left where the app would open it.
    const failed = `${targetFile}.failed`;
    await removeDatabaseFiles(failed).catch(() => undefined);
    await fs.rename(targetFile, failed).catch(() => undefined);
    for (const suffix of ['-wal', '-shm']) await fs.rm(`${targetFile}${suffix}`, { force: true }).catch(() => undefined);
    out(`Result:   FAILED. The copy was renamed ${basename(failed)} and must not be used. MySQL was not changed.`);
  } else {
    out('Result:   VERIFIED. MySQL was not changed.');
  }
  await fs.writeFile(`${report.result === 'failed' ? `${targetFile}.failed` : targetFile}.migration-report.json`, `${JSON.stringify(report, null, 2)}\n`).catch(() => undefined);
  return report.result === 'verified' ? 0 : 1;
}

main().then((code) => { process.exitCode = code; });
