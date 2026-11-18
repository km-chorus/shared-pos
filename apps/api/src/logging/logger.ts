import pino, { type DestinationStream, type Logger } from 'pino';
import type { RuntimeEnvironment } from '@pos/shared-validation';

/**
 * Structured JSON logs. Secrets are redacted wherever they could appear: the Authorization and client
 * headers, and any password or token field in a logged object. Request bodies are never logged.
 */
export const REDACTED_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-pos-client"]',
  'password',
  'newPassword',
  'currentPassword',
  'passwordHash',
  'token',
  'sessionToken',
  '*.password',
  '*.newPassword',
  '*.currentPassword',
  '*.passwordHash',
  '*.token',
  '*.sessionToken',
  'databaseUrl',
  '*.databaseUrl',
];

export function createLogger(environment: Pick<RuntimeEnvironment, 'LOG_LEVEL' | 'edition'>, destination?: DestinationStream): Logger {
  return pino(
    {
      level: environment.LOG_LEVEL,
      base: { service: 'pos-api', edition: environment.edition },
      redact: { paths: REDACTED_PATHS, censor: '[REDACTED]' },
      timestamp: pino.stdTimeFunctions.isoTime,
    },
    destination,
  );
}
