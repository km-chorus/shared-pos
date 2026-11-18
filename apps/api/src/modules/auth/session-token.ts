import { createHash, randomBytes } from 'node:crypto';

/**
 * Session tokens are 256 random bits. The client keeps the token; the database keeps only its SHA-256
 * hash, so reading the sessions table (or a backup of it) does not give anyone a usable session.
 * A fast hash is right here: the token is random and long, so it cannot be guessed.
 */
export function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

export function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}
