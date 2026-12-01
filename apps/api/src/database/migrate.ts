import { promises as fs } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Logger } from 'pino';
import { sqliteFilePath } from '@pos/database';
import {
  applyDurabilitySettings, applyMigrations, businessTables, ensureMigrationsTable, migrationRecords, openDatabase, shippedMigrations, snapshotDatabase,
} from './sqlite-file.js';

/**
 * Brings this installation's database file up to the schema shipped with the app, at start-up and before any
 * request is served. Used by the packaged app, where nobody is there to run a migration command.
 *
 * - No file yet: it is created and gets every migration (that is how the tables are first made).
 * - An existing file gets only the migrations it lacks, oldest first, recorded exactly as Prisma records them.
 *   Before the first of them runs, a copy of the file is kept beside it (pre-update/), the newest three kept.
 * - Each migration runs in one transaction, so one that fails leaves the file exactly as it was; start-up then
 *   stops with MIGRATION_FAILED and the copy is still there. Nothing is ever dropped or reset.
 * - A database that already has migrations this app does not know (an older app installed over a newer one)
 *   is refused with DATABASE_NEWER rather than used.
 */

export type MigrationErrorCode = 'MIGRATION_FAILED' | 'DATABASE_NEWER' | 'DATABASE_UNREACHABLE';

export class MigrationError extends Error {
  constructor(readonly code: MigrationErrorCode, message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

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

export interface MigrateOptions {
  databaseUrl: string;
  migrationsDir: string;
  logger: Logger;
  /** How many copies taken before updates to keep. */
  keepCopies?: number;
}

export interface MigrateResult {
  applied: string[];
  latest: string | null;
  /** The copy taken before updating, if one was needed. */
  copy: string | null;
}

/** pre-update/drug-store-2026-11-28T10-15-30-123Z.db, next to the database file. */
const copyName = (file: string, at: Date) => `${basename(file).replace(/\.db$/i, '')}-${at.toISOString().replace(/[:.]/g, '-')}.db`;

/** Removes all but the newest `keep` copies of this database file (only its own copies, never anything else). */
async function pruneCopies(folder: string, file: string, keep: number): Promise<void> {
  const prefix = `${basename(file).replace(/\.db$/i, '')}-`;
  const copies = (await fs.readdir(folder).catch(() => [] as string[])).filter((name) => name.startsWith(prefix) && name.endsWith('.db')).sort();
  for (const name of copies.slice(0, Math.max(0, copies.length - keep))) await fs.rm(join(folder, name), { force: true });
}

export async function migrateToLatest({ databaseUrl, migrationsDir, logger, keepCopies = 3 }: MigrateOptions): Promise<MigrateResult> {
  const shipped = await shippedMigrations(migrationsDir).catch(() => {
    throw new MigrationError('MIGRATION_FAILED', 'The database updates shipped with the app could not be read.');
  });
  if (shipped.length === 0) throw new MigrationError('MIGRATION_FAILED', 'No database updates were shipped with the app.');

  const file = sqliteFilePath(databaseUrl);
  await fs.mkdir(dirname(file), { recursive: true }).catch(() => undefined);
  let db;
  try {
    db = openDatabase(file);
    applyDurabilitySettings(db);
  } catch (error) {
    logger.error({ err: error instanceof Error ? error.message : 'unknown' }, 'The database file could not be opened');
    throw new MigrationError('DATABASE_UNREACHABLE', 'The database file could not be opened, so its tables could not be checked.');
  }
  const latest = shipped.at(-1)?.name ?? null;
  let copy: string | null = null;
  try {
    const hadTables = businessTables(db).length > 0;
    ensureMigrationsTable(db);
    const records = migrationRecords(db);
    const plan = planMigrations(shipped.map((migration) => migration.name), records.applied, records.unfinished);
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
      return { applied: [], latest, copy: null };
    }
    if (hadTables) {
      // Existing data: keep a copy before changing anything.
      const folder = join(dirname(file), 'pre-update');
      await fs.mkdir(folder, { recursive: true });
      copy = join(folder, copyName(file, new Date()));
      snapshotDatabase(file, copy);
      await pruneCopies(folder, file, keepCopies);
      logger.info({ copy: basename(copy) }, 'Copy of the database kept before updating it');
    }
    logger.info({ count: plan.missing.length, migrations: plan.missing }, hadTables ? 'Updating the database' : 'Creating the database');
    try {
      applyMigrations(db, shipped.filter((migration) => plan.missing.includes(migration.name)));
    } catch (error) {
      logger.error({ err: error instanceof Error ? error.message : 'unknown', copy: copy ? basename(copy) : undefined }, 'Database update failed; the database was left as it was');
      throw new MigrationError('MIGRATION_FAILED', 'The database update failed.');
    }
    logger.info({ latest, applied: plan.missing }, 'Database updated');
    return { applied: plan.missing, latest, copy };
  } finally {
    db.close();
  }
}
