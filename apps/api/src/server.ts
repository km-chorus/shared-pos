import { createServer, type Server } from 'node:http';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config/environment.js';
import { createDatabaseGateway } from './database/database.js';
import { createLogger } from './logging/logger.js';
import { MigrationError, migrateToLatest } from './database/migrate.js';
import { databaseStorage } from './database/disk-space.js';
import { SqliteRuntimeError, verifySqliteRuntime } from './database/sqlite-file.js';
import { sqliteFilePath } from '@pos/database';
import { keyIdOf } from './modules/backup/backup.crypto.js';
import type { BackupService } from './modules/backup/backup.service.js';
import type { CloudBackupService } from './modules/backup/cloud/cloud.service.js';

/** The API listens on IPv4 loopback only, never on a network interface. */
export const BIND_ADDRESS = '127.0.0.1';

/** The migrations folder in the source tree (development). The packaged app always passes MIGRATIONS_DIR. */
const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL('../../../packages/database/prisma/migrations', import.meta.url));

/**
 * Exit codes the desktop app acts on: 3 = a database update failed (undone; the records are as they were),
 * 4 = the database is newer than this app, 5 = the app's built-in SQLite is missing or broken (reinstall).
 */
export const EXIT_MIGRATION_FAILED = 3;
export const EXIT_DATABASE_NEWER = 4;
export const EXIT_SQLITE_BROKEN = 5;

/**
 * Starts the local API. A database that is missing or down does not stop the API: health reports it,
 * and business routes answer 503 until it is back. A port already in use does stop start-up, with a
 * clear message, because a second API on the same port would answer for the wrong installation.
 */
export async function startServer(environment: NodeJS.ProcessEnv = process.env): Promise<{ server: Server; close: () => Promise<void>; backups: BackupService; cloud: CloudBackupService }> {
  const config = loadConfig(environment);
  const logger = createLogger(config);
  const database = createDatabaseGateway(config, logger);
  const app = createApp({ config, logger, database });
  const server = createServer(app);

  logger.info({ nodeEnv: config.NODE_ENV, port: config.API_PORT, clientSecret: config.clientSecretSource }, 'Local API starting');
  if (config.clientSecretSource === 'generated') logger.warn('No API_CLIENT_SECRET given: only the health check will answer');

  // Backup folders, leftovers of an interrupted run, and an interrupted restore (which keeps changes paused).
  await app.services.backups.init().catch((error: Error) => logger.error({ err: error.message }, 'Backup folder could not be prepared'));
  // Google Drive uploads a previous run left part-way are set to resume; records of vanished files are marked.
  await app.services.cloud.recover().catch((error: Error) => logger.error({ err: error.message }, 'Google Drive upload queue could not be recovered'));

  // The built-in SQLite must work before anything touches the shop's database (a failure stops start-up, code 5).
  if (config.DATABASE_URL) logger.info({ sqlite: verifySqliteRuntime() }, 'Built-in SQLite checked');

  // The packaged app updates its own database before anything else touches it. A failure stops start-up.
  if (config.AUTO_MIGRATE && config.DATABASE_URL) {
    await migrateToLatest({ databaseUrl: config.DATABASE_URL, migrationsDir: config.MIGRATIONS_DIR ?? DEFAULT_MIGRATIONS_DIR, logger });
  }

  const databaseState = await database.status();
  logger.info({ database: databaseState }, 'Database check');
  if (config.DATABASE_URL) {
    const storage = await databaseStorage(sqliteFilePath(config.DATABASE_URL));
    if (storage.level === 'low' || storage.level === 'critical') logger.warn({ freeMb: storage.freeMb, level: storage.level }, 'Little free disk space where the records are kept');
  }
  if (databaseState === 'connected') {
    // Session tokens live only in the previous run's memory; end any sessions it left open.
    const revoked = await app.services.auth.revokeAll('restart').catch(() => 0);
    if (revoked > 0) logger.info({ revoked }, 'Sessions from the previous run ended');
  }

  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        reject(error.code === 'EADDRINUSE' ? new Error(`Port ${config.API_PORT} is already in use. Close the other program or set API_PORT.`) : error);
      });
      server.listen(config.API_PORT, BIND_ADDRESS, () => resolve());
    });
  } catch (error) {
    await database.disconnect().catch(() => undefined);
    throw error;
  }
  logger.info({ address: BIND_ADDRESS, port: config.API_PORT }, 'Local API listening');
  if (config.NODE_ENV !== 'test') {
    app.services.backups.startScheduler();
    // Internet checks: now, then every 30 seconds. Uploads resume by themselves when it comes back.
    app.services.network.start();
  }

  let closing: Promise<void> | null = null;
  const close = () => {
    closing ??= (async () => {
      logger.info('Local API shutting down');
      app.services.backups.stopScheduler();
      app.services.network.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await database.disconnect().catch(() => undefined);
    })();
    return closing;
  };
  return { server, close, backups: app.services.backups, cloud: app.services.cloud };
}

const entryPath = process.argv[1];
if (entryPath && import.meta.url === pathToFileURL(entryPath).href) {
  startServer()
    .then(({ close, backups, cloud }) => {
      const stop = () => void close().finally(() => process.exit(0));
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
      // Under Electron the API runs as a utility process; main asks it to stop with a message.
      const parentPort = (process as unknown as { parentPort?: { on: (event: string, listener: (event: { data: unknown }) => void) => void } }).parentPort;
      parentPort?.on('message', (event) => {
        const message = event.data as { type?: unknown; kek?: unknown; keyId?: unknown; kdf?: unknown; refreshToken?: unknown } | null;
        // Google Drive access, from Electron main (which keeps the refresh token protected by Windows).
        if (message?.type === 'cloud-credentials' && typeof message.refreshToken === 'string' && message.refreshToken.length > 10) {
          void cloud.setCredentials(message.refreshToken).catch(() => process.stderr.write('Google Drive credentials rejected\n'));
        }
        if (message?.type === 'cloud-disconnect') void cloud.clearCredentials();
        if (message?.type === 'shutdown') stop();
        // The backup key, from Electron main (which keeps it protected by Windows). Never over HTTP.
        if (message?.type === 'backup-key' && typeof message.kek === 'string' && typeof message.keyId === 'string' && message.kdf && typeof message.kdf === 'object') {
          try {
            const kek = Buffer.from(message.kek, 'base64');
            if (keyIdOf(kek) === message.keyId) backups.setKey({ kek, keyId: message.keyId, kdf: message.kdf as never });
          } catch {
            process.stderr.write('Backup key rejected\n');
          }
        }
      });
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : 'Unknown start-up error';
      const code = error instanceof SqliteRuntimeError ? EXIT_SQLITE_BROKEN
        : error instanceof MigrationError ? (error.code === 'DATABASE_NEWER' ? EXIT_DATABASE_NEWER : EXIT_MIGRATION_FAILED)
        : 1;
      // Exit for certain: open handles (the backup folder watcher, the logger) would otherwise keep a failed
      // API alive, and the desktop app waits for this exit code to roll back or explain what happened.
      const exit = () => process.exit(code);
      setTimeout(exit, 1000).unref();
      process.stderr.write(`API start-up failed: ${message}\n`, exit);
    });
}
