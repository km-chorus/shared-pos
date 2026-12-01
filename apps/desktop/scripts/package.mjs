// Builds an installer for one edition:  npm run package:drug  |  npm run package:agro  |  npm run package:super
// Add --dir for an unpacked folder (quicker, for testing) instead of the installer.
//
// Steps: build everything, bundle the API with Prisma's engine, then electron-builder. No database server is
// shipped: each installed app keeps its records in one SQLite file in its data folder.
// Google Drive backups need GOOGLE_OAUTH_CLIENT_ID (and _SECRET) set on the build computer, or in the root .env;
// only those two values are read from .env, and they are never printed.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'dotenv';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(desktopDir, '../..');
const edition = process.argv[2];
const EDITIONS = ['drug_store', 'agro_chemicals', 'supermarket'];
if (!EDITIONS.includes(edition)) {
  console.error('Usage: node scripts/package.mjs <drug_store|agro_chemicals|supermarket> [--dir]');
  process.exit(2);
}
const dirOnly = process.argv.includes('--dir');

const env = { ...process.env, POS_EDITION: edition };
// VS Code and some terminals set this; it would make Electron's tools run as plain Node.
delete env.ELECTRON_RUN_AS_NODE;
const envFile = join(repoRoot, '.env');
if (existsSync(envFile)) {
  const values = parse(readFileSync(envFile));
  for (const key of ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET']) if (!env[key] && values[key]) env[key] = values[key];
}

const run = (label, command, args, cwd) => {
  console.log(`\n== ${label}`);
  const result = spawnSync(command, args, { cwd, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) { console.error(`${label} failed.`); process.exit(result.status ?? 1); }
};

// Prisma writes the client code first, then swaps in its engine file. A running copy of the app (npm run dev)
// keeps the engine file open, so only that swap fails; the engine does not depend on the schema, so the build
// can go on when the client code is newer than the schema.
{
  console.log('\n== Generate the Prisma client');
  const result = spawnSync('npm', ['run', 'db:generate'], { cwd: repoRoot, env, stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    const client = join(repoRoot, 'node_modules/.prisma/client');
    const fresh = existsSync(join(client, 'index.js')) && existsSync(join(client, 'query_engine-windows.dll.node'))
      && statSync(join(client, 'index.js')).mtimeMs >= statSync(join(repoRoot, 'packages/database/prisma/schema.prisma')).mtimeMs;
    if (!fresh) { console.error('Generating the Prisma client failed.'); process.exit(1); }
    console.warn('The Prisma engine file is in use (is the app running with npm run dev?). The client code is current; the existing engine is reused.');
  }
}
run('Build', 'npm', ['run', 'build'], repoRoot);
run('Bundle the local API', 'node', ['apps/api/scripts/bundle.mjs'], repoRoot);
run(dirOnly ? 'Package (folder)' : 'Package (installer)', 'npx', ['electron-builder', '--config', 'electron-builder.config.cjs', '--win', ...(dirOnly ? ['--dir'] : [])], desktopDir);
console.log(`\nDone: ${resolve(desktopDir, env.POS_RELEASE_DIR || join('release', edition))}${env.GOOGLE_OAUTH_CLIENT_ID ? '' : '\nNote: no Google OAuth client was set, so Google Drive backup is unavailable in this build.'}`);
