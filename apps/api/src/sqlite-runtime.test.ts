import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareVersions, verifySqliteRuntime } from './database/sqlite-file.js';
import { EXIT_SQLITE_BROKEN } from './server.js';

describe('start-up check of the built-in SQLite', () => {
  it('passes on this Node: the functions are there, SQL runs, foreign keys are enforced, the version is recent', () => {
    const version = verifySqliteRuntime();
    expect(compareVersions(version, [3, 37, 0])).toBeGreaterThanOrEqual(0);
  });

  it('compares versions number by number', () => {
    expect(compareVersions('3.46.0', [3, 37, 0])).toBeGreaterThan(0);
    expect(compareVersions('3.37.0', [3, 37, 0])).toBe(0);
    expect(compareVersions('3.36.9', [3, 37, 0])).toBeLessThan(0);
    expect(compareVersions('3.9.0', [3, 37, 0])).toBeLessThan(0);
    expect(compareVersions('4.0.0', [3, 37, 0])).toBeGreaterThan(0);
  });

  it('a broken SQLite stops start-up with its own exit code, and the desktop app asks for a reinstall', () => {
    expect(EXIT_SQLITE_BROKEN).toBe(5);
    const server = readFileSync(join(process.cwd(), 'src', 'server.ts'), 'utf8');
    // Checked before migrations or anything else uses the shop's database.
    expect(server.indexOf('verifySqliteRuntime()')).toBeLessThan(server.indexOf('migrateToLatest({'));
    expect(server).toMatch(/error instanceof SqliteRuntimeError \? EXIT_SQLITE_BROKEN/);
    const main = readFileSync(join(process.cwd(), '..', 'desktop', 'src', 'main', 'index.ts'), 'utf8');
    expect(main).toMatch(/const EXIT_SQLITE_BROKEN = 5;/);
    expect(main).toMatch(/outcome === EXIT_SQLITE_BROKEN\) \{\s*fail\(`Please reinstall/);
  });
});
