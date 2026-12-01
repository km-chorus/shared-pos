import { existsSync, statSync } from 'node:fs';
import { createDatabaseClient, sqliteFilePath } from '@pos/database';
import { loadConfig } from '../config/environment.js';
import { EDITION_TO_DB } from '../database/edition-guard.js';

/**
 * `npm run db:check`: can this installation use its database? Reports the database file, SQLite's version and
 * journal mode, the applied migrations and which edition owns the database. Read-only: it never creates the
 * file, claims, migrates or changes data.
 */
async function main(): Promise<number> {
  const config = loadConfig(process.env);
  const out = (line: string) => process.stdout.write(`${line}\n`);
  out(`Edition:  ${config.edition}`);
  if (!config.DATABASE_URL) {
    out('Database: not configured. Set DATABASE_URL in .env (see .env.example).');
    return 1;
  }
  const file = sqliteFilePath(config.DATABASE_URL);
  out(`Database: ${file}`);
  if (!existsSync(file)) {
    out('Schema:   the database file does not exist yet. Run: npm run db:migrate:deploy (or start the app, which creates it).');
    return 1;
  }
  out(`Size:     ${(statSync(file).size / 1024).toFixed(0)} KB`);

  const prisma = createDatabaseClient(config.DATABASE_URL);
  try {
    const [version] = await prisma.$queryRaw<{ version: string }[]>`SELECT sqlite_version() AS version`;
    const [journal] = await prisma.$queryRawUnsafe<{ journal_mode: string }[]>('PRAGMA journal_mode');
    out(`SQLite:   ${version?.version ?? 'unknown'} (journal: ${journal?.journal_mode ?? 'unknown'})`);
    if (journal?.journal_mode !== 'wal') out('Warning:  the database is not in WAL mode; the app sets it when it starts.');

    const migrationTable = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name = '_prisma_migrations'`;
    if (Number(migrationTable[0]?.count ?? 0) === 0) {
      out('Schema:   not migrated. Run: npm run db:migrate:deploy');
      return 1;
    }
    const migrations = await prisma.$queryRaw<{ migration_name: string; finished_at: unknown; rolled_back_at: unknown }[]>`
      SELECT migration_name, finished_at, rolled_back_at FROM _prisma_migrations ORDER BY started_at`;
    for (const migration of migrations) {
      const state = migration.rolled_back_at ? 'rolled back' : migration.finished_at ? 'applied' : 'FAILED / in progress';
      out(`Migration ${migration.migration_name}: ${state}`);
    }
    if (migrations.some((migration) => !migration.finished_at && !migration.rolled_back_at)) {
      out('Schema:   a migration did not finish. See docs/BACKEND.md, "Migration workflow".');
      return 1;
    }

    const settings = await prisma.businessSettings.findUnique({ where: { id: 1 }, select: { edition: true, businessName: true } });
    if (!settings) out('Owner:    unclaimed. The API claims it for this edition on first start.');
    else if (settings.edition !== EDITION_TO_DB[config.edition]) {
      out(`Owner:    belongs to ${settings.edition}, not this edition. Point DATABASE_URL at this edition's database.`);
      return 1;
    } else out(`Owner:    ${settings.businessName} (${settings.edition})`);

    const owners = await prisma.user.count({ where: { ownerSlot: 'owner' } });
    out(`Account:  ${owners > 0 ? 'owner set up' : 'no owner yet (set one up in the app, or npm run owner:setup)'}`);
    out('Result:   OK');
    return 0;
  } catch (error) {
    const code = (error as { errorCode?: string; code?: string }).errorCode ?? (error as { code?: string }).code;
    out(`Result:   cannot use the database${code ? ` (${code})` : ''}. Check DATABASE_URL in .env and that no other program has the file locked.`);
    return 1;
  } finally {
    await prisma.$disconnect();
  }
}

main()
  .then((code) => { process.exitCode = code; })
  .catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : 'Database check failed'}\n`);
    process.exitCode = 1;
  });
