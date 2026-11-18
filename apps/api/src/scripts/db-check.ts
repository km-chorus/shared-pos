import { createDatabaseClient } from '@pos/database';
import { loadConfig } from '../config/environment.js';
import { EDITION_TO_DB } from '../database/edition-guard.js';

/**
 * `npm run db:check`: can this installation use its database? Reports the MySQL version, the applied
 * migrations and which edition owns the database. Read-only: it never claims, migrates or changes data.
 * It never prints the connection URL or credentials, only the host and database name.
 */
async function main(): Promise<number> {
  const config = loadConfig(process.env);
  const out = (line: string) => process.stdout.write(`${line}\n`);
  out(`Edition:  ${config.edition}`);
  if (!config.DATABASE_URL) {
    out('Database: not configured. Set DATABASE_URL in .env (see .env.example).');
    return 1;
  }
  const target = new URL(config.DATABASE_URL);
  out(`Database: ${decodeURIComponent(target.pathname.slice(1))} on ${target.hostname}:${target.port || '3306'}`);

  const prisma = createDatabaseClient(config.DATABASE_URL);
  try {
    const [version] = await prisma.$queryRaw<{ version: string }[]>`SELECT VERSION() AS version`;
    out(`MySQL:    ${version?.version ?? 'unknown'}`);
    if (!version?.version.startsWith('8.')) out('Warning:  MySQL 8.x is required.');

    const migrationTable = await prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = '_prisma_migrations'`;
    if (Number(migrationTable[0]?.count ?? 0) === 0) {
      out('Schema:   not migrated. Run: npm run db:migrate:deploy');
      return 1;
    }
    const migrations = await prisma.$queryRaw<{ migration_name: string; finished_at: Date | null; rolled_back_at: Date | null }[]>`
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
    out(`Result:   cannot use the database${code ? ` (${code})` : ''}. Check that MySQL is running and the user, password and database name in .env are right.`);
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
