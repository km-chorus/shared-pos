import { randomBytes } from 'node:crypto';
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
export function loadConfig(environment: NodeJS.ProcessEnv = process.env): ApiConfig {
  const parsed = parseRuntimeEnvironment(environment);
  return parsed.API_CLIENT_SECRET
    ? { ...parsed, clientSecret: parsed.API_CLIENT_SECRET, clientSecretSource: 'configured' }
    : { ...parsed, clientSecret: randomBytes(32).toString('base64url'), clientSecretSource: 'generated' };
}
