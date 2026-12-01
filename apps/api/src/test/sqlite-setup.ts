import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll } from 'vitest';
import { applyDurabilitySettings, applyMigrations, ensureMigrationsTable, withDatabase } from '../database/sqlite-file.js';

/**
 * Test databases: every test file gets its own new SQLite files in a temporary folder, created with the shipped
 * migrations exactly as the installed app creates them, and removed afterwards. No database server is needed,
 * and a test can never reach a real installation's data (the files exist only for this run, and their names
 * contain "test").
 *
 *   TEST_DATABASE_URL        Drug Store
 *   TEST_AGRO_DATABASE_URL   Agro-Chemicals
 *   TEST_SUPER_DATABASE_URL  Supermarket
 */
const migrationsDir = fileURLToPath(new URL('../../../../packages/database/prisma/migrations', import.meta.url));
const migrations = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && /^\d{14}_/.test(entry.name))
  .map((entry) => entry.name)
  .sort()
  .map((name) => {
    const sql = readFileSync(join(migrationsDir, name, 'migration.sql'), 'utf8');
    return { name, sql, checksum: 'test' };
  });

const folder = mkdtempSync(join(tmpdir(), 'pos-sqlite-test-'));
export const TEST_DATABASE_FOLDER = folder;

/** A new, migrated, empty database file for a test; its URL. */
export function newTestDatabase(name: string): string {
  const file = join(folder, `${name.replace(/[^a-z0-9-]/gi, '')}-test.db`);
  withDatabase(file, (db) => {
    applyDurabilitySettings(db);
    ensureMigrationsTable(db);
    applyMigrations(db, migrations);
  });
  return `file:${file.split('\\').join('/')}`;
}

process.env.TEST_DATABASE_URL = newTestDatabase('pos-drug');
process.env.TEST_AGRO_DATABASE_URL = newTestDatabase('pos-agro');
process.env.TEST_SUPER_DATABASE_URL = newTestDatabase('pos-super');

afterAll(() => {
  // Prisma clients are disconnected by the tests; a file still open (Windows) is left for the system to clean up.
  try {
    rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
  } catch {
    // ignore
  }
});
