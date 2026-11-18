import { createHash, randomBytes, scrypt, type ScryptOptions } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';

/**
 * The backup key on this computer.
 *
 * The owner's recovery password goes through scrypt (same parameters and method as the API's
 * backup.crypto.ts) to make the key-encryption key (KEK). Only the KEK is kept, encrypted by Windows for this
 * user (Electron safeStorage / DPAPI), so scheduled backups run without asking for the password. The password
 * itself is never stored. Every backup records the scrypt salt and parameters in its header, so on a
 * replacement computer the same password rebuilds the key: nothing here is needed to restore.
 */

export const KDF_PARAMS = { N: 2 ** 17, r: 8, p: 1 } as const;

export interface StoredKey {
  kek: Buffer;
  keyId: string;
  kdf: { name: 'scrypt'; N: number; r: number; p: number; salt: string };
}

export interface Protector {
  isEncryptionAvailable(): boolean;
  encryptString(text: string): Buffer;
  decryptString(data: Buffer): string;
}

export const keyIdOf = (kek: Buffer) => createHash('sha256').update(kek).digest('hex').slice(0, 16);

export function deriveKey(password: string, params: { N: number; r: number; p: number } = KDF_PARAMS): Promise<StoredKey> {
  const salt = randomBytes(16);
  const options: ScryptOptions = { ...params, maxmem: 256 * params.N * params.r + 1024 * 1024 };
  return new Promise((resolve, reject) => {
    scrypt(password.normalize('NFKC'), salt, 32, options, (error, kek) => {
      if (error) return reject(error);
      resolve({ kek, keyId: keyIdOf(kek), kdf: { name: 'scrypt', ...params, salt: salt.toString('base64') } });
    });
  });
}

/** Rules for a recovery password: long enough to resist guessing if a backup file is stolen. */
export function recoveryPasswordProblem(password: string, confirm: string): string | null {
  if (password.length < 12) return 'Use at least 12 characters.';
  if (password.length > 128) return 'Use 128 characters or fewer.';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
  if (kinds < 3) return 'Mix at least three of: lower-case, upper-case, numbers, symbols.';
  if (password !== confirm) return 'The two passwords do not match.';
  return null;
}

const FILE = 'backup-key.json';

export async function saveKey(folder: string, key: StoredKey, protector: Protector): Promise<'windows' | 'session-only'> {
  if (!protector.isEncryptionAvailable()) return 'session-only';
  const protectedKek = protector.encryptString(key.kek.toString('base64')).toString('base64');
  await fs.mkdir(folder, { recursive: true });
  const temp = join(folder, `.${FILE}.tmp`);
  await fs.writeFile(temp, JSON.stringify({ keyId: key.keyId, kdf: key.kdf, protectedKek }), { mode: 0o600 });
  await fs.rename(temp, join(folder, FILE));
  return 'windows';
}

export async function loadKey(folder: string, protector: Protector): Promise<StoredKey | null> {
  try {
    const stored = JSON.parse(await fs.readFile(join(folder, FILE), 'utf8')) as { keyId: string; kdf: StoredKey['kdf']; protectedKek: string };
    if (!protector.isEncryptionAvailable()) return null;
    const kek = Buffer.from(protector.decryptString(Buffer.from(stored.protectedKek, 'base64')), 'base64');
    return kek.length === 32 && keyIdOf(kek) === stored.keyId ? { kek, keyId: stored.keyId, kdf: stored.kdf } : null;
  } catch {
    return null;
  }
}
