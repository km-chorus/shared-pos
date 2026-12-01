import { randomBytes } from 'node:crypto';
import { isAbsolute, resolve } from 'node:path';
import { parseRuntimeEnvironment, type RuntimeEnvironment } from '@pos/shared-validation';

export interface ApiConfig extends RuntimeEnvironment {
  /** The secret clients must present. */
  clientSecret: string;
  /** Where it came from: Electron main (or .env during development), or generated because none was given. */
  clientSecretSource: 'configured' | 'generated';
}

/**
 * Loads and validates configuration. Without API_CLIENT_SECRET (running the API on its own without
 * setting one), a random secret is generated and never revealed: only the open health check works, which
 * is the safe default.
 */
export function loadConfig(environment: NodeJS.ProcessEnv = process.env, workingFolder = process.cwd()): ApiConfig {
  const parsed = parseRuntimeEnvironment(environment);
  if (parsed.DATABASE_URL) parsed.DATABASE_URL = absoluteDatabaseUrl(parsed.DATABASE_URL, workingFolder);
  return parsed.API_CLIENT_SECRET
    ? { ...parsed, clientSecret: parsed.API_CLIENT_SECRET, clientSecretSource: 'configured' }
    : { ...parsed, clientSecret: randomBytes(32).toString('base64url'), clientSecretSource: 'generated' };
}

/**
 * The database URL with an absolute file path: a relative one (file:./data/drug-store.db) is taken from the folder
 * the API runs in (apps/api during development), so every part of the API and its scripts open the same file.
 * Connection options after "?" are kept.
 */
export function absoluteDatabaseUrl(databaseUrl: string, workingFolder: string): string {
  const [location, query] = databaseUrl.slice('file:'.length).split('?') as [string, string | undefined];
  const path = location.startsWith('//') ? location.slice(2) : location;
  const absolute = isAbsolute(path) ? path : resolve(workingFolder, path);
  return `file:${absolute.split('\\').join('/')}${query ? `?${query}` : ''}`;
}
