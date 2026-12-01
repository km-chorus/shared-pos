// Runs the Prisma CLI with the repository's .env loaded, and refuses commands that destroy data.
//
//   node scripts/prisma.mjs migrate deploy
//
// Prisma looks for .env next to the schema, not at the repository root where this project keeps it.
// Never prints DATABASE_URL.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const envFile = resolve(here, '../../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const args = process.argv.slice(2);
const joined = args.join(' ');

// Destructive operations drop or rewrite data. They are refused here; run them by hand only with explicit approval.
const refused = [
  [/\bmigrate\s+reset\b/, 'prisma migrate reset drops every table'],
  [/\bdb\s+push\b.*--force-reset/, 'db push --force-reset drops every table'],
  [/--accept-data-loss/, '--accept-data-loss allows data to be deleted'],
];
for (const [pattern, reason] of refused) {
  if (pattern.test(joined)) {
    console.error(`Refused: ${reason}. This project never runs destructive database commands from scripts.`);
    process.exit(2);
  }
}

const offline = /^(generate|validate|format)\b/.test(joined);
if (!process.env.DATABASE_URL && !offline) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env at the repository root and fill it in.');
  process.exit(1);
}

// generate/validate/format never connect, but Prisma still requires the variable to exist.
const env = { ...process.env };
if (!env.DATABASE_URL && offline) env.DATABASE_URL = 'file:./offline.db';
// The archived MySQL schema reads MYSQL_SOURCE_URL; generating its client never connects either.
if (!env.MYSQL_SOURCE_URL && offline) env.MYSQL_SOURCE_URL = 'mysql://offline@127.0.0.1:3306/offline';
const schema = args.includes('--schema') ? [] : ['--schema', resolve(here, '../prisma/schema.prisma')];
const result = spawnSync('npx', ['prisma', ...args, ...schema], { stdio: 'inherit', shell: true, env });
process.exit(result.status ?? 1);
