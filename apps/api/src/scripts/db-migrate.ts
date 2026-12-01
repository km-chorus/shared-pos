import { fileURLToPath } from 'node:url';
import { loadConfig } from '../config/environment.js';
import { migrateToLatest, MigrationError } from '../database/migrate.js';
import { createLogger } from '../logging/logger.js';

/**
 * `npm run db:migrate:deploy`: creates the database file, or brings it up to date, with the migrations in
 * packages/database/prisma/migrations. The same code the installed app runs at start-up: a copy is kept before an
 * existing database is changed, each migration runs in one transaction, and nothing is ever dropped or reset.
 */
const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../../../packages/database/prisma/migrations', import.meta.url));

async function main(): Promise<number> {
  const config = loadConfig(process.env);
  if (!config.DATABASE_URL) {
    process.stdout.write('DATABASE_URL is not set. Copy .env.example to .env and fill it in first.\n');
    return 1;
  }
  const logger = createLogger({ ...config, LOG_LEVEL: 'info' });
  try {
    const result = await migrateToLatest({ databaseUrl: config.DATABASE_URL, migrationsDir: config.MIGRATIONS_DIR ?? DEFAULT_MIGRATIONS_DIR, logger });
    process.stdout.write(result.applied.length > 0 ? `Applied: ${result.applied.join(', ')}\n` : 'Already up to date.\n');
    if (result.copy) process.stdout.write(`Copy kept before updating: ${result.copy}\n`);
    return 0;
  } catch (error) {
    process.stdout.write(`${error instanceof MigrationError ? `${error.code}: ` : ''}${error instanceof Error ? error.message : 'Migration failed'}\n`);
    return 1;
  }
}

main().then((code) => { process.exitCode = code; });
