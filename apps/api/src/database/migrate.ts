import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Logger } from 'pino';
import { createDatabaseClient, type PrismaClient } from '@pos/database';
import { applyMissingMigrations, findMysqlTools, parseDatabaseUrl, shippedMigrations } from '../modules/backup/backup.mysql.js';

/**
 * Brings this installation's database up to the schema shipped with the app, at start-up and before any
 * request is served. Used by the packaged app, where nobody is there to run `prisma migrate deploy`.
 *
 * - A new, empty database gets every migration (that is how the tables are first created).
 * - An existing one gets only the migrations it lacks, oldest first, recorded exactly as Prisma records them.
 * - Nothing is ever dropped or reset. If a migration fails, start-up stops with MIGRATION_FAILED; the desktop
 *   app then puts back the copy of the database it took before starting (see embedded-mysql.ts).
 * - A database that already has migrations this app does not know (an older app installed over a newer one)
 *   is refused with DATABASE_NEWER rather than used.
 */

export type MigrationErrorCode = 'MIGRATION_FAILED' | 'DATABASE_NEWER' | 'DATABASE_UNREACHABLE' | 'MYSQL_TOOLS_MISSING';

export class MigrationError extends Error {
  constructor(readonly code: MigrationErrorCode, message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

/** Prisma's own bookkeeping table for MySQL, as `prisma migrate deploy` creates it. */
const MIGRATIONS_TABLE = `CREATE TABLE IF NOT EXISTS _prisma_migrations (
  id VARCHAR(36) NOT NULL,
  checksum VARCHAR(64) NOT NULL,
  finished_at DATETIME(3) NULL,
  migration_name VARCHAR(255) NOT NULL,
  logs TEXT NULL,
  rolled_back_at DATETIME(3) NULL,
  started_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  applied_steps_count INTEGER UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (id)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`;

export interface MigrationPlan {
  /** Shipped migrations the database lacks, oldest first. */
  missing: string[];
  /** Migrations recorded in the database that this app does not ship. */
  unknown: string[];
  /** Migrations that were started but never finished (a previous failed attempt). */
  unfinished: string[];
}

/** What would have to happen to bring a database with `applied` up to `shipped`. */
export function planMigrations(shipped: string[], applied: string[], unfinished: string[] = []): MigrationPlan {
  const known = new Set(shipped);
  const done = new Set(applied);
  return {
    missing: shipped.filter((name) => !done.has(name)),
    unknown: applied.filter((name) => !known.has(name)),
    unfinished: unfinished.filter((name) => !done.has(name)),
  };
}

async function connect(url: string, waitMs: number): Promise<PrismaClient> {
  const prisma = createDatabaseClient(url);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return prisma;
    } catch {
      if (Date.now() > deadline) {
        await prisma.$disconnect().catch(() => undefined);
        throw new MigrationError('DATABASE_UNREACHABLE', 'The database did not answer, so its tables could not be checked.');
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }
}

export interface MigrateOptions {
  databaseUrl: string;
  migrationsDir: string;
  mysqlBinDir?: string | undefined;
  logger: Logger;
  /** How long to wait for MySQL to answer (it may still be starting). */
  waitMs?: number;
}

export async function migrateToLatest({ databaseUrl, migrationsDir, mysqlBinDir, logger, waitMs = 60_000 }: MigrateOptions): Promise<{ applied: string[]; latest: string | null }> {
  const shipped = await shippedMigrations(migrationsDir).catch(() => {
    throw new MigrationError('MIGRATION_FAILED', 'The database updates shipped with the app could not be read.');
  });
  if (shipped.length === 0) throw new MigrationError('MIGRATION_FAILED', 'No database updates were shipped with the app.');

  const prisma = await connect(databaseUrl, waitMs);
  let plan: MigrationPlan;
  try {
    await prisma.$executeRawUnsafe(MIGRATIONS_TABLE);
    const rows = await prisma.$queryRaw<Array<{ name: string; finished: number }>>`
      SELECT migration_name AS name, (finished_at IS NOT NULL) AS finished FROM _prisma_migrations WHERE rolled_back_at IS NULL`;
    plan = planMigrations(
      shipped.map((migration) => migration.name),
      rows.filter((row) => Number(row.finished) === 1).map((row) => row.name),
      rows.filter((row) => Number(row.finished) !== 1).map((row) => row.name),
    );
  } finally {
    await prisma.$disconnect().catch(() => undefined);
  }

  const latest = shipped.at(-1)?.name ?? null;
  if (plan.unknown.length > 0) {
    logger.error({ unknown: plan.unknown }, 'The database is newer than this app');
    throw new MigrationError('DATABASE_NEWER', 'The database was updated by a newer version of the app.');
  }
  if (plan.unfinished.length > 0) {
    logger.error({ unfinished: plan.unfinished }, 'A previous database update did not finish');
    throw new MigrationError('MIGRATION_FAILED', 'A previous database update did not finish.');
  }
  if (plan.missing.length === 0) {
    logger.info({ latest }, 'Database is up to date');
    return { applied: [], latest };
  }

  const tools = await findMysqlTools(mysqlBinDir);
  if (!tools) throw new MigrationError('MYSQL_TOOLS_MISSING', 'The MySQL tools needed to update the database were not found.');
  const target = parseDatabaseUrl(databaseUrl);
  const missing = shipped.filter((migration) => plan.missing.includes(migration.name));
  logger.info({ count: missing.length, migrations: plan.missing }, 'Updating the database');
  try {
    await applyMissingMigrations(tools, target, target.database, missing, () => join(tmpdir(), `pos-migrate-${randomUUID()}.cnf`));
  } catch (error) {
    // MySQL's message never includes the password (it is passed in a private options file).
    logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'Database update failed');
    throw new MigrationError('MIGRATION_FAILED', 'The database update failed.');
  }
  logger.info({ latest, applied: plan.missing }, 'Database updated');
  return { applied: plan.missing, latest };
}
