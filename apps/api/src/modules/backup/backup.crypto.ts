import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { Transform, type Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';

/**
 * Backup file encryption.
 *
 * Keys:
 *   recovery password ──scrypt(installation salt)──▶ key-encryption key (KEK, 32 bytes)
 *   KEK ──HKDF-SHA256(fresh random salt per backup, backup id)──▶ this backup's AES-256 key
 *
 * Everything needed to derive the key again, except the password, is in the file's header: the scrypt
 * parameters and salt, the HKDF salt and the nonce. So a backup can be opened on any computer with the
 * recovery password; nothing depends on the computer that made it. Only the KEK (never the password) is
 * kept on this computer, protected by Windows, so scheduled backups run without asking.
 *
 * File layout: "POSBKUP1" | header length (uint32 BE) | header JSON | ciphertext | 16-byte GCM tag.
 * The header is authenticated as additional data, so changing any of it (edition, id, salts) makes
 * decryption fail just as changing the data does.
 */

export const MAGIC = Buffer.from('POSBKUP1', 'ascii');
export const FORMAT_VERSION = 1;
export const ENCRYPTION_VERSION = 'aes-256-gcm+hkdf-sha256+scrypt/1';
const TAG_LENGTH = 16;
const MAX_HEADER = 16 * 1024;

export const KDF_PARAMS = { N: 2 ** 17, r: 8, p: 1 } as const;

export interface KdfInfo {
  name: 'scrypt';
  N: number;
  r: number;
  p: number;
  /** base64 */
  salt: string;
}

/** The key the backup system holds in memory: the KEK, and how it was derived (stored in every header). */
export interface BackupKey {
  kek: Buffer;
  kdf: KdfInfo;
  /** Identifies the recovery password without revealing it: first 16 hex characters of SHA-256(KEK). */
  keyId: string;
}

export interface BackupHeader {
  format: number;
  encryption: string;
  backupId: string;
  edition: string;
  createdAt: string;
  keyId: string;
  kdf: KdfInfo;
  /** base64 */
  hkdfSalt: string;
  /** base64, 12 bytes */
  iv: string;
  compression: 'gzip';
  content: 'mysqldump';
  /** The database it came from, the app version that made it, and its schema version (applied migrations). */
  database: string;
  appVersion: string;
  migrations: string[];
}

export const keyIdOf = (kek: Buffer) => createHash('sha256').update(kek).digest('hex').slice(0, 16);

function scryptAsync(password: string, salt: Buffer, params: { N: number; r: number; p: number }): Promise<Buffer> {
  const options: ScryptOptions = { ...params, maxmem: 256 * params.N * params.r + 1024 * 1024 };
  return new Promise((resolve, reject) => scrypt(password.normalize('NFKC'), salt, 32, options, (error, key) => (error ? reject(error) : resolve(key))));
}

/** A new key from a recovery password, with a fresh installation salt (used when the owner sets the password). */
export async function createBackupKey(password: string, params: { N: number; r: number; p: number } = KDF_PARAMS): Promise<BackupKey> {
  const salt = randomBytes(16);
  const kek = await scryptAsync(password, salt, params);
  return { kek, keyId: keyIdOf(kek), kdf: { name: 'scrypt', ...params, salt: salt.toString('base64') } };
}

/** The key for a backup made elsewhere: the password and the derivation recorded in its header. */
export async function keyFromPassword(password: string, kdf: KdfInfo): Promise<BackupKey> {
  if (kdf.name !== 'scrypt' || kdf.N > 2 ** 20 || kdf.r > 16 || kdf.p > 4) throw new BackupFormatError('This backup uses key settings this version does not accept.');
  const kek = await scryptAsync(password, Buffer.from(kdf.salt, 'base64'), kdf);
  return { kek, keyId: keyIdOf(kek), kdf };
}

function fileKey(kek: Buffer, hkdfSalt: Buffer, backupId: string): Buffer {
  return Buffer.from(hkdfSync('sha256', kek, hkdfSalt, `pos-backup-v1:${backupId}`, 32));
}

export class BackupFormatError extends Error {}
export class BackupAuthError extends Error {}

/** Encrypts a plaintext stream (the dump) into `target`: gzip, then AES-256-GCM. Returns the header. */
export async function encryptToFile(source: Readable, target: string, key: BackupKey, meta: { backupId: string; edition: string; createdAt: string; database: string; appVersion: string; migrations: string[] }): Promise<BackupHeader> {
  const hkdfSalt = randomBytes(16);
  const iv = randomBytes(12);
  const header: BackupHeader = {
    format: FORMAT_VERSION, encryption: ENCRYPTION_VERSION, backupId: meta.backupId, edition: meta.edition, createdAt: meta.createdAt,
    keyId: key.keyId, kdf: key.kdf, hkdfSalt: hkdfSalt.toString('base64'), iv: iv.toString('base64'), compression: 'gzip', content: 'mysqldump',
    database: meta.database, appVersion: meta.appVersion, migrations: meta.migrations,
  };
  const headerBytes = Buffer.from(JSON.stringify(header), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(headerBytes.length);
  const cipher = createCipheriv('aes-256-gcm', fileKey(key.kek, hkdfSalt, meta.backupId), iv);
  cipher.setAAD(headerBytes);

  const out = createWriteStream(target, { flags: 'wx', mode: 0o600 });
  out.write(Buffer.concat([MAGIC, length, headerBytes]));
  // The tag is only known after the last byte; append it once the cipher has flushed.
  const appendTag = new Transform({
    transform(chunk, _encoding, done) { done(null, chunk); },
    flush(done) { done(null, cipher.getAuthTag()); },
  });
  await pipeline(source, createGzip({ level: 6 }), cipher, appendTag, out);
  return header;
}

/** Reads and checks a backup file's header without decrypting anything. */
export async function readHeader(file: string): Promise<{ header: BackupHeader; headerBytes: Buffer; dataStart: number; size: number }> {
  const handle = await fs.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const prefix = Buffer.alloc(12);
    await handle.read(prefix, 0, 12, 0);
    if (size < 12 + TAG_LENGTH || !prefix.subarray(0, 8).equals(MAGIC)) throw new BackupFormatError('This is not a backup file made by this application.');
    const headerLength = prefix.readUInt32BE(8);
    if (headerLength < 2 || headerLength > MAX_HEADER || 12 + headerLength + TAG_LENGTH > size) throw new BackupFormatError('The backup file is damaged (its header is not readable).');
    const headerBytes = Buffer.alloc(headerLength);
    await handle.read(headerBytes, 0, headerLength, 12);
    let header: BackupHeader;
    try {
      header = JSON.parse(headerBytes.toString('utf8')) as BackupHeader;
    } catch {
      throw new BackupFormatError('The backup file is damaged (its header is not readable).');
    }
    if (header.format !== FORMAT_VERSION || header.encryption !== ENCRYPTION_VERSION || header.compression !== 'gzip' || header.content !== 'mysqldump') {
      throw new BackupFormatError('This backup was made in a format this version of the application does not recognise.');
    }
    if (!Array.isArray(header.migrations) || header.migrations.some((name) => typeof name !== 'string') || typeof header.kdf !== 'object' || header.kdf === null) {
      throw new BackupFormatError('The backup file is damaged (its header is incomplete).');
    }
    for (const field of ['backupId', 'edition', 'createdAt', 'keyId', 'hkdfSalt', 'iv', 'database', 'appVersion'] as const) {
      if (typeof header[field] !== 'string' || header[field].length === 0) throw new BackupFormatError('The backup file is damaged (its header is incomplete).');
    }
    return { header, headerBytes, dataStart: 12 + headerLength, size };
  } finally {
    await handle.close();
  }
}

/**
 * Decrypts a backup and streams the plaintext dump to `sink`. The GCM tag is only checked when the last byte
 * has been read, so callers that act on the data (a restore) must first run this once to a discarding sink
 * and only trust the file after that succeeds.
 */
export async function decryptFile(file: string, key: BackupKey, sink: NodeJS.WritableStream | Transform): Promise<BackupHeader> {
  const { header, headerBytes, dataStart, size } = await readHeader(file);
  if (header.keyId !== key.keyId) throw new BackupAuthError('This backup was made with a different recovery password.');
  const handle = await fs.open(file, 'r');
  const tag = Buffer.alloc(TAG_LENGTH);
  try {
    await handle.read(tag, 0, TAG_LENGTH, size - TAG_LENGTH);
  } finally {
    await handle.close();
  }
  const decipher = createDecipheriv('aes-256-gcm', fileKey(key.kek, Buffer.from(header.hkdfSalt, 'base64'), header.backupId), Buffer.from(header.iv, 'base64'));
  decipher.setAAD(headerBytes);
  decipher.setAuthTag(tag);
  try {
    await pipeline(createReadStream(file, { start: dataStart, end: size - TAG_LENGTH - 1 }), decipher, createGunzip(), sink);
  } catch (error) {
    const message = (error as Error).message ?? '';
    if (/unable to authenticate|auth/i.test(message)) throw new BackupAuthError('The backup file has been changed or damaged: it failed its tamper check.');
    if (/incorrect header check|unexpected end|invalid/i.test(message)) throw new BackupAuthError('The backup file is damaged: its contents could not be read.');
    throw error;
  }
  return header;
}

export async function sha256File(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

export function sameDigest(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && left.length > 0 && timingSafeEqual(left, right);
}
