import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sqliteFilePath } from '@pos/database';
import { applyMigrations, ensureMigrationsTable, shippedMigrations, withDatabase, type Database } from './database/sqlite-file.js';
// The one list of rules, shared with the generator of the baseline migration.
import { CHECKS, NOCASE } from '../../../packages/database/scripts/sqlite-rules.mjs';

/**
 * The integrity rules Prisma cannot express (CHECK constraints) and the case-insensitive columns live only in the
 * migration SQL. Prisma rebuilds a table (new table, copy, drop, rename) for many schema changes, and its rebuilt
 * table has neither. This test builds a database from every shipped migration, as the app does, and fails if any
 * rule or case-insensitive column has gone missing, so such a migration cannot ship by accident.
 */
const MIGRATIONS = join(process.cwd(), '../../packages/database/prisma/migrations');
const normalise = (sql: string) => sql.replace(/\s+/g, ' ').trim();

function missingRules(db: Database): string[] {
  const tables = new Map((db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string; sql: string }>).map((row) => [row.name, normalise(row.sql)]));
  const missing: string[] = [];
  for (const [table, checks] of Object.entries(CHECKS as Record<string, string[]>)) {
    const sql = tables.get(table);
    if (!sql) { missing.push(`table ${table}`); continue; }
    for (const check of checks) if (!sql.includes(normalise(check))) missing.push(`${table}: ${/CONSTRAINT "([^"]+)"/.exec(check)?.[1] ?? check}`);
  }
  for (const [table, columns] of Object.entries(NOCASE as Record<string, string[]>)) {
    const sql = tables.get(table) ?? '';
    for (const column of columns) if (!new RegExp(`"${column}" TEXT COLLATE NOCASE`).test(sql)) missing.push(`${table}.${column} is not case-insensitive`);
  }
  return missing;
}

describe('database rules survive every migration', () => {
  it('a database built from all shipped migrations has every integrity rule and case-insensitive column', () => {
    const file = sqliteFilePath(process.env.TEST_DATABASE_URL!);
    const counts = { checks: Object.values(CHECKS as Record<string, string[]>).flat().length, nocase: Object.values(NOCASE as Record<string, string[]>).flat().length };
    expect(counts).toEqual({ checks: 29, nocase: 9 });
    expect(withDatabase(file, missingRules, { readOnly: true })).toEqual([]);
  });

  it('catches a migration that rebuilds a table the way Prisma does and drops its rules', async () => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-rules-'));
    const migrations = await shippedMigrations(MIGRATIONS);
    // What `prisma migrate dev` writes for, say, a changed column on products: the rebuilt table has no CHECKs
    // and no COLLATE NOCASE. (Kept short: the columns needed to copy the rows.)
    const rebuild = withDatabase(join(folder, 'probe.db'), (db) => {
      ensureMigrationsTable(db);
      applyMigrations(db, migrations);
      return (db.prepare("SELECT sql FROM sqlite_master WHERE name = 'products'").get() as { sql: string }).sql
        .replace(/,\s*CONSTRAINT "products_[a-z_]+_chk" CHECK \((?:[^()]|\([^()]*\))*\)/g, '')
        .split(' COLLATE NOCASE').join('')
        .replace('CREATE TABLE "products"', 'CREATE TABLE "new_products"');
    });
    const broken = { name: '29990101000000_rebuild_products', checksum: 'x', sql: `PRAGMA defer_foreign_keys=ON;\n${rebuild};\nINSERT INTO "new_products" SELECT * FROM "products";\nDROP TABLE "products";\nALTER TABLE "new_products" RENAME TO "products";\n` };
    const found = withDatabase(join(folder, 'broken.db'), (db) => {
      ensureMigrationsTable(db);
      applyMigrations(db, [...migrations, broken]);
      return missingRules(db);
    });
    expect(found).toContain('products: products_selling_price_chk');
    expect(found).toContain('products.name is not case-insensitive');
    await fs.rm(folder, { recursive: true, force: true });
  });
});
