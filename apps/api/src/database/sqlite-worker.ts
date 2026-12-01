import { parentPort } from 'node:worker_threads';
import type { Edition } from '@pos/database';
import { applyMigrations, checkDatabaseFile, integrityProblems, withDatabase, type Migration } from './sqlite-file.js';

/**
 * The worker thread that runs the long, synchronous SQLite checks (integrity and foreign-key checks over the whole
 * file, applying migrations to a restored copy), so the local API keeps answering the till while they run.
 * Started by `inWorker()` in sqlite-file.ts; it only ever touches the file it is given (never the live database
 * for writing).
 */
export type WorkerJob =
  | { job: 'check'; file: string; edition: Edition }
  | { job: 'integrity'; file: string }
  | { job: 'migrate'; file: string; migrations: Migration[] };

function run(request: WorkerJob): unknown {
  switch (request.job) {
    case 'check': return checkDatabaseFile(request.file, request.edition);
    case 'integrity': return withDatabase(request.file, (db) => ({
      problems: integrityProblems(db),
      tables: Number((db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table'").get() as { n: number }).n),
    }), { readOnly: true });
    case 'migrate': withDatabase(request.file, (db) => applyMigrations(db, request.migrations)); return null;
    default: throw new Error('Unknown job');
  }
}

parentPort?.on('message', (message: { id: number; request: WorkerJob }) => {
  try {
    parentPort!.postMessage({ id: message.id, result: run(message.request) });
  } catch (error) {
    parentPort!.postMessage({ id: message.id, error: error instanceof Error ? error.message : 'SQLite work failed' });
  }
});
