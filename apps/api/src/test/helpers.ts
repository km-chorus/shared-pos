import { createWriteStream } from 'node:fs';
import { join, sep } from 'node:path';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import pino, { type Logger } from 'pino';
import type { DatabaseHealth } from '@pos/shared-types';
import type { PrismaClient } from '@pos/database';
import { loadConfig, type ApiConfig } from '../config/environment.js';
import type { DatabaseGateway } from '../database/database.js';
import { databaseUnavailable, editionMismatch } from '../http/errors.js';
import { createLogger } from '../logging/logger.js';
import { applyDurabilitySettings, applyMigrations, ensureMigrationsTable, shippedMigrations, withDatabase } from '../database/sqlite-file.js';
import { decryptFile, type BackupKey } from '../modules/backup/backup.crypto.js';

export const TEST_PORT = 4399;
export const TEST_SECRET = 'test-client-secret-that-is-long-enough-123456';
export const HOST = `127.0.0.1:${TEST_PORT}`;

export function testConfig(overrides: Record<string, string> = {}): ApiConfig {
  return loadConfig({ BUSINESS_EDITION: 'drug_store', API_PORT: String(TEST_PORT), API_CLIENT_SECRET: TEST_SECRET, LOG_LEVEL: 'silent', ...overrides });
}

/** A logger that keeps every line in memory, so tests can check what was (and was not) logged. */
export function memoryLogger(config: ApiConfig, level: ApiConfig['LOG_LEVEL'] = 'debug'): { logger: Logger; text: () => string } {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, done) {
      lines.push(String(chunk));
      done();
    },
  });
  return { logger: createLogger({ ...config, LOG_LEVEL: level }, stream), text: () => lines.join('') };
}

export const silentLogger = pino({ level: 'silent' });

/** A database gateway with a fixed state and no database behind it. */
export function fakeDatabase(state: DatabaseHealth): DatabaseGateway {
  return {
    status: async () => state,
    client: async () => {
      if (state === 'edition-mismatch') throw editionMismatch();
      if (state !== 'connected') throw databaseUnavailable();
      return {} as PrismaClient;
    },
    disconnect: async () => undefined,
    reset: async () => undefined,
    suspend: async () => undefined,
    resume: () => undefined,
  };
}

/** Headers the Electron main process sends. */
export const clientHeaders = { host: HOST, 'x-pos-client': TEST_SECRET };

/** A test database URL (see sqlite-setup.ts): a file: URL whose name contains "test". */
export const isTestDatabaseUrl = (url: string | undefined): boolean => Boolean(url && url.startsWith('file:') && /test/i.test(url));

/**
 * A new database file in `folder`, created with the migrations in `migrationsDir` (default: the shipped ones), the
 * way the app creates one. Returns its file: URL.
 */
export async function newDatabaseFile(folder: string, name: string, migrationsDir = DEFAULT_MIGRATIONS): Promise<string> {
  const file = join(folder, `${name}.db`);
  const migrations = await shippedMigrations(migrationsDir);
  withDatabase(file, (db) => {
    applyDurabilitySettings(db);
    ensureMigrationsTable(db);
    applyMigrations(db, migrations);
  });
  return `file:${file.split(sep).join('/')}`;
}

export const DEFAULT_MIGRATIONS = fileURLToPath(new URL('../../../../packages/database/prisma/migrations', import.meta.url));

/** Decrypts a backup into a new database file and returns its path (tests read what a backup holds this way). */
export async function decryptToDatabase(file: string, key: BackupKey, folder: string): Promise<string> {
  const target = join(folder, `read-${Date.now()}-${Math.random().toString(16).slice(2)}.db`);
  await decryptFile(file, key, createWriteStream(target, { flags: 'wx' }));
  return target;
}
