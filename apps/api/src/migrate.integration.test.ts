import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabaseClient } from '@pos/database';
import { MigrationError, migrateToLatest, planMigrations } from './database/migrate.js';
import { checkDatabase, findMysqlTools, parseDatabaseUrl, runSql } from './modules/backup/backup.mysql.js';
import { memoryLogger, testConfig } from './test/helpers.js';

/**
 * Automatic database updates against a real MySQL server. Uses its own throwaway database
 * (pos_migrate_test_db) on the server TEST_DATABASE_URL points at.
 */
const base = process.env.TEST_DATABASE_URL?.trim() ?? '';
const usable = base.startsWith('mysql://') && /test/i.test(decodeURIComponent(new URL(base).pathname));
const SHIPPED = fileURLToPath(new URL('../../../packages/database/prisma/migrations', import.meta.url));

describe('migration planning', () => {
  it('works out what is missing, unknown and unfinished', () => {
    expect(planMigrations(['a', 'b', 'c'], ['a'])).toEqual({ missing: ['b', 'c'], unknown: [], unfinished: [] });
    expect(planMigrations(['a', 'b'], ['a', 'b'])).toEqual({ missing: [], unknown: [], unfinished: [] });
    expect(planMigrations(['a'], ['a', 'z'])).toMatchObject({ unknown: ['z'] });
    expect(planMigrations(['a', 'b'], ['a'], ['b'])).toMatchObject({ unfinished: ['b'] });
  });
});

describe.skipIf(!usable)('automatic database updates (MySQL)', () => {
  const url = (() => { const parsed = new URL(base || 'mysql://x@127.0.0.1/x'); parsed.pathname = '/pos_migrate_test_db'; return parsed.toString(); })();
  const logs = memoryLogger(testConfig());
  let tools: NonNullable<Awaited<ReturnType<typeof findMysqlTools>>>;
  const temp = () => join(tmpdir(), `pos-test-${process.pid}-${Math.random().toString(36).slice(2)}.cnf`);
  const recreate = async () => runSql(tools, parseDatabaseUrl(url), null, 'DROP DATABASE IF EXISTS pos_migrate_test_db; CREATE DATABASE pos_migrate_test_db;', temp());
  const copyOf = async (extra?: { name: string; sql: string }) => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-migrations-'));
    await fs.cp(SHIPPED, folder, { recursive: true });
    if (extra) { await fs.mkdir(join(folder, extra.name)); await fs.writeFile(join(folder, extra.name, 'migration.sql'), extra.sql); }
    return folder;
  };

  beforeAll(async () => {
    const found = await findMysqlTools(process.env.MYSQL_BIN_DIR);
    if (!found) throw new Error('mysql client tools are needed for this test');
    tools = found;
  });
  afterAll(async () => { await runSql(tools, parseDatabaseUrl(url), null, 'DROP DATABASE IF EXISTS pos_migrate_test_db;', temp()); });

  it('creates every table in a new, empty database, and records the migrations as Prisma does', async () => {
    await recreate();
    const shipped = (await fs.readdir(SHIPPED)).filter((name) => /^\d{14}_/.test(name)).sort();
    const result = await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger, waitMs: 5_000 });
    expect(result).toEqual({ applied: shipped, latest: shipped.at(-1) });
    const check = await checkDatabase(url, 'DRUG_STORE');
    expect(check.problems).toEqual([]);
    const prisma = createDatabaseClient(url);
    const rows = await prisma.$queryRaw<Array<{ name: string; steps: number }>>`SELECT migration_name AS name, applied_steps_count AS steps FROM _prisma_migrations WHERE finished_at IS NOT NULL ORDER BY migration_name`;
    await prisma.$disconnect();
    expect(rows.map((row) => row.name)).toEqual(shipped);

    // A second start finds nothing to do.
    expect(await migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger, waitMs: 5_000 })).toEqual({ applied: [], latest: shipped.at(-1) });
  });

  it('applies only the new migration on an update and keeps the data', async () => {
    const prisma = createDatabaseClient(url);
    await prisma.businessSettings.create({ data: { id: 1, edition: 'DRUG_STORE', businessName: 'Kept Pharmacy', preferences: {} } });
    const folder = await copyOf({ name: '29990101000000_add_note', sql: 'ALTER TABLE `business_settings` ADD COLUMN `testNote` VARCHAR(20) NULL;' });
    const result = await migrateToLatest({ databaseUrl: url, migrationsDir: folder, logger: logs.logger, waitMs: 5_000 });
    expect(result.applied).toEqual(['29990101000000_add_note']);
    expect((await prisma.businessSettings.findUnique({ where: { id: 1 } }))?.businessName).toBe('Kept Pharmacy');
    await prisma.$disconnect();
  });

  it('refuses a database that is newer than the app', async () => {
    // The previous test recorded 29990101000000_add_note, which the shipped folder does not have.
    await expect(migrateToLatest({ databaseUrl: url, migrationsDir: SHIPPED, logger: logs.logger, waitMs: 5_000 })).rejects.toMatchObject({ code: 'DATABASE_NEWER' });
  });

  it('stops with MIGRATION_FAILED when an update fails, and does not record it', async () => {
    await recreate();
    const folder = await copyOf({ name: '29990101000001_broken', sql: 'ALTER TABLE `no_such_table` ADD COLUMN `x` INT;' });
    const error = await migrateToLatest({ databaseUrl: url, migrationsDir: folder, logger: logs.logger, waitMs: 5_000 }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(MigrationError);
    expect((error as MigrationError).code).toBe('MIGRATION_FAILED');
    const prisma = createDatabaseClient(url);
    const names = await prisma.$queryRaw<Array<{ name: string }>>`SELECT migration_name AS name FROM _prisma_migrations`;
    await prisma.$disconnect();
    expect(names.map((row) => row.name)).not.toContain('29990101000001_broken');
    expect(logs.text()).not.toMatch(/password=(?!\*)/i);
  });

  it('reports an unreachable database instead of hanging', async () => {
    const down = new URL(url); down.port = '1';
    await expect(migrateToLatest({ databaseUrl: down.toString(), migrationsDir: SHIPPED, logger: logs.logger, waitMs: 1_000 })).rejects.toMatchObject({ code: 'DATABASE_UNREACHABLE' });
  });
});
