import { createServer, type Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { loadConfig } from './config/environment.js';
import { createDatabaseGateway } from './database/database.js';
import { createLogger } from './logging/logger.js';
import { keyIdOf } from './modules/backup/backup.crypto.js';
import type { BackupService } from './modules/backup/backup.service.js';
import type { CloudBackupService } from './modules/backup/cloud/cloud.service.js';

/** The API listens on IPv4 loopback only, never on a network interface. */
export const BIND_ADDRESS = '127.0.0.1';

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

  const databaseState = await database.status();
  logger.info({ database: databaseState }, 'Database check');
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
  if (config.NODE_ENV !== 'test') app.services.backups.startScheduler();

  let closing: Promise<void> | null = null;
  const close = () => {
    closing ??= (async () => {
      logger.info('Local API shutting down');
      app.services.backups.stopScheduler();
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
      process.stderr.write(`API start-up failed: ${message}\n`);
      process.exitCode = 1;
    });
}
