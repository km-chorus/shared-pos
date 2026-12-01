// electron-builder afterPack hook: puts the local API's Prisma client next to the API in the packed app, and stops the
// build if it is not there.
//
// electron-builder leaves node_modules (and dot-folders such as .prisma) out of extraResources, whatever the filter
// says. Without them the installed app's local service cannot start ("Cannot find package '@prisma/client'"). Builds
// run from inside this repository did not show it, because Node then found the repository's own node_modules; an
// installed copy has no such parent. So the folder is copied here, after packing and before the installer is made.
const { cpSync, existsSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

exports.default = async function afterPack(context) {
  const source = join(__dirname, '..', '..', 'api', 'bundle', 'node_modules');
  const target = join(context.appOutDir, 'resources', 'api', 'node_modules');
  if (!existsSync(join(source, '@prisma', 'client'))) throw new Error(`The API bundle has no Prisma client (${source}). Run the bundle step first.`);
  cpSync(source, target, { recursive: true });
  const engine = join(target, '.prisma', 'client');
  const required = [
    join(target, '@prisma', 'client', 'package.json'), join(engine, 'index.js'), join(engine, 'schema.prisma'),
    // The worker thread that runs the long database checks beside the API (apps/api/scripts/bundle.mjs).
    join(context.appOutDir, 'resources', 'api', 'sqlite-worker.mjs'),
  ];
  const missing = required.filter((file) => !existsSync(file));
  if (!existsSync(engine) || !readdirSync(engine).some((name) => /^query_engine-windows\.dll\.node$/.test(name))) missing.push(join(engine, 'query_engine-windows.dll.node'));
  if (missing.length > 0) throw new Error(`The packed app is missing files the local service needs:\n${missing.join('\n')}`);
  console.log(`  • Prisma client copied next to the local API (${target})`);
};
