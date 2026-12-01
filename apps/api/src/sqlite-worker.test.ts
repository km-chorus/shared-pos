import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sqliteFilePath } from '@pos/database';
import { checkDatabaseFileAsync, checksRunInWorker, integrityReportAsync, withDatabase } from './database/sqlite-file.js';

/**
 * The long database checks (backups, test restores, restores) run in a worker thread, so the local API keeps
 * answering the till while a large database is checked. Measured here by the longest pause of the API's own event
 * loop while a check runs on a large file.
 */
async function longestPause(work: () => Promise<unknown>): Promise<{ pauseMs: number; tookMs: number }> {
  let last = Date.now();
  let pauseMs = 0;
  const timer = setInterval(() => { const now = Date.now(); pauseMs = Math.max(pauseMs, now - last); last = now; }, 5);
  const started = Date.now();
  await work();
  const tookMs = Date.now() - started;
  clearInterval(timer);
  pauseMs = Math.max(pauseMs, Date.now() - last);
  return { pauseMs, tookMs };
}

describe('database checks in a worker thread', () => {
  it('runs the checks in a worker, and gives the same answers', async () => {
    expect(checksRunInWorker()).toBe(true);
    const file = sqliteFilePath(process.env.TEST_DATABASE_URL!);
    const check = await checkDatabaseFileAsync(file, 'DRUG_STORE');
    expect(check.problems).toEqual([]);
    expect(check.tables).toBeGreaterThanOrEqual(14);
    expect((await integrityReportAsync(file)).problems).toEqual([]);
  });

  it('keeps the API responsive while a large database is checked', async () => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-big-'));
    const big = join(folder, 'big-test.db');
    // A large file: 400,000 rows with an index, about the size of years of sales.
    withDatabase(big, (db) => {
      db.exec('CREATE TABLE lines (id INTEGER PRIMARY KEY, sku TEXT, name TEXT, amount REAL)');
      db.exec('CREATE INDEX lines_sku ON lines(sku, name)');
      db.exec('BEGIN');
      const insert = db.prepare('INSERT INTO lines (sku, name, amount) VALUES (?, ?, ?)');
      for (let i = 0; i < 400_000; i += 1) insert.run(`SKU-${i % 5000}`, `Product name number ${i}`, i * 0.01);
      db.exec('COMMIT');
    });
    // The same check on this thread, as before: the API would be frozen for its whole length.
    const blocking = await longestPause(async () => withDatabase(big, (db) => db.prepare('PRAGMA integrity_check').all(), { readOnly: true }));
    // In the worker: the API's own work goes on.
    const inWorker = await longestPause(() => integrityReportAsync(big));
    console.info(`integrity check of a large file: ${blocking.tookMs} ms on the API thread (frozen ${blocking.pauseMs} ms); in the worker the API paused at most ${inWorker.pauseMs} ms`);
    expect(blocking.pauseMs).toBeGreaterThan(150);
    expect(inWorker.pauseMs).toBeLessThan(Math.max(60, blocking.pauseMs / 4));
    await fs.rm(folder, { recursive: true, force: true });
  }, 120_000);
});
