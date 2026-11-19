import { existsSync, promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import * as embedded from './embedded-mysql';

/** A stand-in for Windows' protection (DPAPI) in tests: reversible, and clearly not the plain password. */
const protector = {
  isEncryptionAvailable: () => true,
  encryptString: (text: string) => Buffer.from(`protected:${Buffer.from(text).toString('hex')}`),
  decryptString: (data: Buffer) => Buffer.from(data.toString().replace(/^protected:/, ''), 'hex').toString(),
};

describe('bundled MySQL: options and decisions', () => {
  it('listens on 127.0.0.1 only, reads no option files, and turns off file import and export', () => {
    const args = embedded.mysqldArgs('C:/app/mysql', 'C:/data/db', 43001);
    expect(args[0]).toBe('--no-defaults');
    expect(args).toContain('--bind-address=127.0.0.1');
    expect(args).toContain('--port=43001');
    expect(args).toContain('--mysqlx=OFF');
    expect(args).toContain('--local-infile=OFF');
    expect(args).toContain('--secure-file-priv=NULL');
    expect(args.join(' ')).not.toMatch(/password/i);
  });

  it('takes a copy before an update only when the schema changes', () => {
    const state = { schema: '20261118160000_inventory_movements', initializedAt: 'x' };
    expect(embedded.needsSnapshot(state, '20261119090000_batch_management')).toBe(true);
    expect(embedded.needsSnapshot(state, '20261118160000_inventory_movements')).toBe(false);
    expect(embedded.needsSnapshot(null, '20261119090000_batch_management')).toBe(false);
  });

  it('keeps only the newest copies', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'pos-snap-'));
    await fs.mkdir(join(root, 'data'));
    await fs.writeFile(join(root, 'data', 'ibdata1'), 'v1');
    for (let index = 0; index < 4; index += 1) {
      await embedded.snapshot(root, `before-${index}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const kept = await fs.readdir(join(root, 'snapshots'));
    expect(kept).toHaveLength(embedded.SNAPSHOTS_KEPT);
    expect(kept.sort().at(-1)).toMatch(/before-3$/);
    await fs.rm(root, { recursive: true, force: true });
  });

  it('builds the database URL with the password encoded', () => {
    expect(embedded.databaseUrl(43002, 'a/b+c', 'drug_store_db')).toBe('mysql://root:a%2Fb%2Bc@127.0.0.1:43002/drug_store_db');
  });
});

/** The real thing, with the MySQL 8.4 installed on this computer standing in for the one shipped in the app. */
const INSTALLED = 'C:/Program Files/MySQL/MySQL Server 8.4';
describe.skipIf(!existsSync(join(INSTALLED, 'bin', 'mysqld.exe')))('bundled MySQL: first run, restart, update copy (real server)', () => {
  it('sets up a protected database, keeps data across restarts, and puts a copy back after a failed update', async () => {
    const root = await fs.mkdtemp(join(tmpdir(), 'pos-embedded-'));
    const paths = { home: INSTALLED, root };
    const query = (port: number, password: string, sql: string) => spawnSync(join(INSTALLED, 'bin', 'mysql.exe'), ['-uroot', `-p${password}`, '-h127.0.0.1', `-P${port}`, '--batch', '--skip-column-names', '-e', sql], { encoding: 'utf8' });
    try {
      await embedded.initialize(paths, 'drug_store_db', protector);
      expect(await embedded.readState(root)).toMatchObject({ schema: null });
      // The password is stored protected, never in plain text, and no setup file is left behind.
      const stored = await fs.readFile(join(root, 'credentials.json'), 'utf8');
      const password = await embedded.loadPassword(root, protector);
      expect(password.length).toBeGreaterThanOrEqual(30);
      expect(stored).not.toContain(password);
      expect((await fs.readdir(root)).filter((name) => name.endsWith('.sql') || name.endsWith('.cnf'))).toEqual([]);

      let server = await embedded.startServer(paths, await embedded.freePort());
      // No password: refused. With it: the edition's database exists.
      expect(spawnSync(join(INSTALLED, 'bin', 'mysql.exe'), ['-uroot', '-h127.0.0.1', `-P${server.port}`, '-e', 'SELECT 1'], { encoding: 'utf8' }).status).not.toBe(0);
      expect(query(server.port, password, "SHOW DATABASES LIKE 'drug_store_db'").stdout.trim()).toBe('drug_store_db');
      query(server.port, password, 'CREATE TABLE drug_store_db.kept (v INT); INSERT INTO drug_store_db.kept VALUES (1);');
      await embedded.stopServer(paths, server, password);
      expect(server.process.exitCode).toBe(0);

      // Copy before an "update", then change the data as a failed update would, then put the copy back.
      const copy = await embedded.snapshot(root, 'before-test');
      server = await embedded.startServer(paths, await embedded.freePort());
      query(server.port, password, 'INSERT INTO drug_store_db.kept VALUES (2);');
      await embedded.stopServer(paths, server, password);
      await embedded.restoreSnapshot(root, copy);
      server = await embedded.startServer(paths, await embedded.freePort());
      expect(query(server.port, password, 'SELECT GROUP_CONCAT(v) FROM drug_store_db.kept').stdout.trim()).toBe('1');
      await embedded.stopServer(paths, server, password);
      expect((await fs.readdir(root)).some((name) => name.startsWith('data-failed-update-'))).toBe(true);
    } finally {
      await fs.rm(root, { recursive: true, force: true }).catch(() => undefined);
    }
  }, 240_000);
});
