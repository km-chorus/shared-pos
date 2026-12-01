import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const desktop = join(__dirname, '..', '..');
const require = createRequire(import.meta.url);

/**
 * The installed app's local service needs its Prisma client beside it. electron-builder leaves node_modules out of
 * extraResources, and builds tested from inside this repository hid that (Node found the repository's own copy), so
 * the installers shipped without it until 2026-11-22. scripts/after-pack.cjs now copies it and stops the build if not.
 */
describe('packaging: the installed local service has what it needs', () => {
  it('every edition\'s build runs the after-pack step', () => {
    for (const edition of ['drug_store', 'agro_chemicals', 'supermarket']) {
      process.env.POS_EDITION = edition;
      const path = require.resolve(join(desktop, 'electron-builder.config.cjs'));
      delete require.cache[path];
      expect((require(path) as { afterPack: string }).afterPack).toBe('./scripts/after-pack.cjs');
    }
    delete process.env.POS_EDITION;
  });

  const bundled = existsSync(join(desktop, '..', 'api', 'bundle', 'node_modules', '@prisma', 'client'));
  it.skipIf(!bundled)('the after-pack step copies the Prisma client and its engine next to the API', async () => {
    const appOutDir = mkdtempSync(join(tmpdir(), 'pos-afterpack-'));
    const afterPack = (require(join(desktop, 'scripts', 'after-pack.cjs')) as { default: (context: { appOutDir: string }) => Promise<void> }).default;
    // electron-builder has already copied the API bundle (server.mjs, sqlite-worker.mjs) before this step; without the
    // database worker the build is stopped.
    await expect(afterPack({ appOutDir })).rejects.toThrow(/sqlite-worker\.mjs/);
    mkdirSync(join(appOutDir, 'resources', 'api'), { recursive: true });
    writeFileSync(join(appOutDir, 'resources', 'api', 'sqlite-worker.mjs'), '');
    await afterPack({ appOutDir });
    const modules = join(appOutDir, 'resources', 'api', 'node_modules');
    expect(existsSync(join(modules, '@prisma', 'client', 'package.json'))).toBe(true);
    expect(existsSync(join(modules, '.prisma', 'client', 'query_engine-windows.dll.node'))).toBe(true);
    rmSync(appOutDir, { recursive: true, force: true });
  });
});
