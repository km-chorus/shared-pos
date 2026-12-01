// Bundles the local API into one file for the installed app: apps/api/bundle/server.mjs, plus the Prisma
// client and its Windows query engine in apps/api/bundle/node_modules (Prisma cannot be bundled: it loads a
// native engine next to its generated client). Run after `npm run build:api`.
import { build } from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const apiDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(apiDir, '../..');
const out = join(apiDir, 'bundle');

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

// Two entries, side by side: the API itself, and the worker thread that runs the long SQLite checks
// (src/database/sqlite-worker.ts; sqlite-file.ts finds it next to server.mjs).
await build({
  entryPoints: { server: join(apiDir, 'dist/server.js'), 'sqlite-worker': join(apiDir, 'dist/database/sqlite-worker.js') },
  outdir: out,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  // Electron 38 runs Node 22.
  target: 'node22',
  external: ['@prisma/client', '.prisma/client'],
  // Some bundled CommonJS packages call require(); give the ES module one.
  banner: { js: "import { createRequire as __posCreateRequire } from 'node:module'; const require = __posCreateRequire(import.meta.url);" },
  legalComments: 'external',
  logLevel: 'warning',
});

// Only what the SQLite client needs at run time: no build leftovers, no engines for other databases. (The app uses
// Prisma's native engine, query_engine-windows.dll.node, which reads SQLite files directly: no database server.)
const skip = /(\.tmp\d*$)|(\.map$)|query_engine_bg\.(postgresql|mysql|sqlserver|cockroachdb)|wasm-compiler-edge|react-native/;
for (const pkg of ['@prisma/client', '.prisma/client']) {
  const from = join(repoRoot, 'node_modules', pkg);
  if (!existsSync(from)) throw new Error(`${pkg} is missing. Run npm run db:generate first.`);
  cpSync(from, join(out, 'node_modules', pkg), { recursive: true, filter: (source) => !skip.test(source) });
}
// Keep the generated client's copy of the schema in step with the source (the client itself carries it inline).
cpSync(join(repoRoot, 'packages/database/prisma/schema.prisma'), join(out, 'node_modules/.prisma/client/schema.prisma'));
if (!existsSync(join(out, 'node_modules/.prisma/client/query_engine-windows.dll.node'))) {
  throw new Error('The Prisma query engine for Windows was not found. Run npm run db:generate on Windows.');
}
for (const file of ['server.mjs', 'sqlite-worker.mjs']) if (!existsSync(join(out, file))) throw new Error(`The API bundle is missing ${file}.`);
console.log(`API bundled into ${out}`);
