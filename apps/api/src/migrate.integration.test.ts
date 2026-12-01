import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseClient } from '@pos/database';
import { MigrationError, migrateToLatest, planMigrations } from './database/migrate.js';
import { checkDatabaseFile, withDatabase } from './database/sqlite-file.js';
import { memoryLogger, testConfig } from './test/helpers.js';

/**
 * Automatic database updates on SQLite files, as the installed app runs them at start-up. Each test uses its own
 * files in a temporary folder.
 */
const SHIPPED = fileURLToPath(new URL('../../../packages/database/prisma/migrations', import.meta.url));

describe('migration planning', () => {
  it('works out what is missing, unknown and unfinished', () => {
    expect(planMigrations(['a', 'b', 'c'], ['a'])).toEqual({ missing: ['b', 'c'], unknown: [], unfinished: [] });
    expect(planMigrations(['a', 'b'], ['a', 'b'])).toEqual({ missing: [], unknown: [], unfinished: [] });
    expect(planMigrations(['a'], ['a', 'z'])).toMatchObject({ unknown: ['z'] });
    expect(planMigrations(['a', 'b'], ['a'], ['b'])).toMatchObject({ unfinished: ['b'] });
  });
});

describe('automatic database updates (SQLite)', () => {
  const logs = memoryLogger(testConfig());
  let folder: string;
  let shipped: string[];
  const fileUrl = (file: string) => `file:${file.split('\\').join('/')}`;
  const copyOf = async (extra?: { name: string; sql: string }) => {
    const target = await fs.mkdtemp(join(tmpdir(), 'pos-migrations-'));
    await fs.cp(SHIPPED, target, { recursive: true });
    if (extra) { await fs.mkdir(join(target, extra.name)); await fs.writeFile(join(target, extra.name, 'migration.sql'), extra.sql); }
    return target;
  };

  beforeAll(async () => {
    folder = await fs.mkdtemp(join(tmpdir(), 'pos-migrate-test-'));
    shipped = (await fs.readdir(SHIPPED)).filter((name) => /^\d{14}_/.test(name)).sort();
  });

  it('creates the database file and every table, records the migrations as Prisma does, and turns on WAL', async () => {
    const file = join(folder, 'sub folder', 'new-test.db');
    const url = fileUrl(file);
    const result = await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger });
    expect(result).toEqual({ applied: shipped, latest: shipped.at(-1), copy: null });
    expect(existsSync(file)).toBe(true);
    expect(checkDatabaseFile(file, 'DRUG_STORE').problems).toEqual([]);
    const prisma = createDatabaseClient(url);
    const rows = await prisma.$queryRaw<Array<{ name: string }>>`SELECT migration_name AS name FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`;
    const [journal] = await prisma.$queryRawUnsafe<Array<{ journal_mode: string }>>('PRAGMA journal_mode');
    const [keys] = await prisma.$queryRawUnsafe<Array<{ foreign_keys: bigint }>>('PRAGMA foreign_keys');
    await prisma.$disconnect();
    expect(rows.map((row) => row.name)).toEqual(shipped);
    expect(journal?.journal_mode).toBe('wal');
    expect(Number(keys?.foreign_keys)).toBe(1);
    // A second start finds nothing to do, and takes no copy.
    expect(await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger })).toEqual({ applied: [], latest: shipped.at(-1), copy: null });
  });

  it('applies only the new migration on an update, keeps the data, and keeps a copy from before the update', async () => {
    const file = join(folder, 'update-test.db');
    const url = fileUrl(file);
    await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger });
    const prisma = createDatabaseClient(url);
    await prisma.businessSettings.create({ data: { id: 1, edition: 'DRUG_STORE', businessName: 'Kept Pharmacy', preferences: {} } });
    await prisma.$disconnect();
    const migrations = await copyOf({ name: '29990101000000_add_note', sql: 'ALTER TABLE "business_settings" ADD COLUMN "testNote" TEXT;' });
    const result = await migrateToLatest({ databaseUrl: url, migrationsDir: migrations, logger: logs.logger });
    expect(result.applied).toEqual(['29990101000000_add_note']);
    // The copy taken first holds the data as it was before the update.
    expect(result.copy).toMatch(/pre-update[\\/]update-test-.*\.db$/);
    const copied = withDatabase(result.copy!, (db) => ({
      name: (db.prepare('SELECT businessName FROM business_settings').get() as { businessName: string }).businessName,
      columns: (db.prepare('PRAGMA table_info(business_settings)').all() as Array<{ name: string }>).map((column) => column.name),
    }), { readOnly: true });
    expect(copied.name).toBe('Kept Pharmacy');
    expect(copied.columns).not.toContain('testNote');
    const after = createDatabaseClient(url);
    expect((await after.businessSettings.findUnique({ where: { id: 1 } }))?.businessName).toBe('Kept Pharmacy');
    await after.$disconnect();

    // A database that is newer than the app is refused.
    await expect(migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger })).rejects.toMatchObject({ code: 'DATABASE_NEWER' });
  });

  it('keeps only the newest copies from before updates', async () => {
    const file = join(folder, 'copies-test.db');
    const url = fileUrl(file);
    await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger });
    for (let index = 0; index < 5; index += 1) {
      const migrations = await copyOf({ name: `2999010100000${index}_step`, sql: `CREATE TABLE "test_step_${index}" ("id" INTEGER PRIMARY KEY);` });
      // Each new folder holds every step so far.
      for (let earlier = 0; earlier < index; earlier += 1) {
        await fs.mkdir(join(migrations, `2999010100000${earlier}_step`), { recursive: true });
        await fs.writeFile(join(migrations, `2999010100000${earlier}_step`, 'migration.sql'), `CREATE TABLE "test_step_${earlier}" ("id" INTEGER PRIMARY KEY);`);
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
      await migrateToLatest({ databaseUrl: url, migrationsDir: migrations, logger: logs.logger, keepCopies: 3 });
    }
    expect((await fs.readdir(join(folder, 'pre-update'))).filter((name) => name.startsWith('copies-test-'))).toHaveLength(3);
  });

  it('stops with MIGRATION_FAILED when an update fails, leaves the database exactly as it was, and does not record it', async () => {
    const file = join(folder, 'broken-test.db');
    const url = fileUrl(file);
    await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger });
    // The first statement works, the second fails: the transaction must take the first one back too.
    const migrations = await copyOf({ name: '29990101000001_broken', sql: 'CREATE TABLE "half_done" ("id" INTEGER PRIMARY KEY);\nALTER TABLE "no_such_table" ADD COLUMN "x" INTEGER;' });
    const error = await migrateToLatest({ databaseUrl: url, migrationsDir: migrations, logger: logs.logger }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).code).toBe('MIGRATION_FAILED');
    const state = withDatabase(file, (db) => ({
      migrations: (db.prepare('SELECT migration_name AS name FROM _prisma_migrations').all() as Array<{ name: string }>).map((row) => row.name),
      halfDone: (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'half_done'").get() as { n: number }).n,
    }), { readOnly: true });
    expect(state.migrations).not.toContain('29990101000001_broken');
    expect(state.halfDone).toBe(0);
    expect(checkDatabaseFile(file, 'DRUG_STORE').problems).toEqual([]);
  });

  it('rolls back a migration that would leave records pointing at nothing', async () => {
    const file = join(folder, 'keys-test.db');
    const url = fileUrl(file);
    await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger });
    const migrations = await copyOf({ name: '29990101000002_orphan', sql: "INSERT INTO sessions (id, userId, tokenHash, expiresAt) VALUES ('s1', 'nobody', 'h', 0);" });
    await expect(migrateToLatest({ databaseUrl: url, migrationsDir: migrations, logger: logs.logger })).rejects.toMatchObject({ code: 'MIGRATION_FAILED' });
    // Refused by the foreign-key check, not by a mistake in the statement.
    expect(logs.text()).toMatch(/pointing to records that do not exist/);
    expect(withDatabase(file, (db) => (db.prepare('SELECT COUNT(*) AS n FROM sessions').get() as { n: number }).n, { readOnly: true })).toBe(0);
  });

  it('reports a database file that cannot be opened instead of hanging', async () => {
    // A folder where the file should be: SQLite cannot open it.
    const blocked = join(folder, 'blocked-test.db');
    await fs.mkdir(blocked);
    await expect(migrateToLatest({ databaseUrl: fileUrl(blocked), migrationsDir: SHIPPED, logger: logs.logger })).rejects.toMatchObject({ code: 'DATABASE_UNREACHABLE' });
  });
});
