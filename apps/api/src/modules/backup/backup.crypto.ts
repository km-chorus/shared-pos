import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { createReadStream, createWriteStream, promises as fs } from 'node:fs';
import { Readable, Transform, type TransformCallback } from 'node:stream';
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
 *
 * What is encrypted (after gzip):
 * - format 3 (content "sqlite+images", from 2026-11-28): the product photos, then a consistent copy of the SQLite
 *   database file:
 *     photo list length (uint32 BE) | photo list JSON [{ name, size, sha256 }] | each photo's bytes, in list order | database file
 *   Every photo is checked against its SHA-256 as it is read back, and the whole file against the GCM tag, so a
 *   photo can neither be swapped nor damaged unnoticed. Photos never leave the encrypted file.
 * - formats 1 ("mysqldump") and 2 ("mysqldump+images") were made while the POS used MySQL. Their headers are still
 *   recognised, so the app can say what they are, but they are not restored: the MySQL-to-SQLite migration tool
 *   brings such data across (docs/DATABASE.md).
 */

export const MAGIC = Buffer.from('POSBKUP1', 'ascii');
export const FORMAT_VERSION = 3;
/** Formats this version can restore. */
export const READABLE_FORMATS = [3] as const;
/** Formats this version recognises but does not restore (MySQL-era backups). */
export const MYSQL_FORMATS = [1, 2] as const;
const CONTENT: Record<number, BackupHeader['content']> = { 1: 'mysqldump', 2: 'mysqldump+images', 3: 'sqlite+images' };
export const ENCRYPTION_VERSION = 'aes-256-gcm+hkdf-sha256+scrypt/1';
const TAG_LENGTH = 16;
const MAX_HEADER = 16 * 1024;
/** Limits on the photo list, so a damaged or hostile file can't make the reader allocate without bound. */
const MAX_PHOTO_LIST = 8 * 1024 * 1024;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_PHOTOS = 100_000;
/** Names photos are stored under: their SHA-256, optionally "-thumb", and their type's extension. */
export const PHOTO_NAME = /^[a-f0-9]{64}(-thumb)?\.(jpg|png|webp)$/;

/** One product photo inside a backup. */
export interface BackupImageEntry {
  name: string;
  size: number;
  /** hex */
  sha256: string;
}
/** A photo to put into a backup: where it is now, and its entry. */
export interface BackupImageSource extends BackupImageEntry {
  path: string;
}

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
  content: 'mysqldump' | 'mysqldump+images' | 'sqlite+images';
  /** The database file it came from, the app version that made it, and its schema version (applied migrations). */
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

/** Why a MySQL-era backup (format 1 or 2) is not restored, and what to do instead. */
export const MYSQL_BACKUP_MESSAGE = 'This backup was made while the app used MySQL (before the change to SQLite). It cannot be restored directly: bring its data across with the MySQL-to-SQLite migration tool (see the database guide), then make a new backup.';
export class BackupAuthError extends Error {}

/** The photo list, then each photo's bytes (checked again against its checksum as it is read), then the database. */
async function* withImages(images: BackupImageSource[], dump: Readable): AsyncGenerator<Buffer> {
  const list = Buffer.from(JSON.stringify(images.map(({ name, size, sha256 }) => ({ name, size, sha256 }))), 'utf8');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(list.length);
  yield Buffer.concat([length, list]);
  for (const image of images) {
    const data = await fs.readFile(image.path);
    if (data.length !== image.size || createHash('sha256').update(data).digest('hex') !== image.sha256) {
      throw new Error(`The product photo ${image.name} changed while the backup was being made.`);
    }
    yield data;
  }
  for await (const chunk of dump) yield Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
}

/**
 * Encrypts the product photos and then the database copy into `target`: gzip, then AES-256-GCM. Returns the header.
 */
export async function encryptToFile(source: Readable, target: string, key: BackupKey, meta: { backupId: string; edition: string; createdAt: string; database: string; appVersion: string; migrations: string[] }, images: BackupImageSource[] = []): Promise<BackupHeader> {
  const hkdfSalt = randomBytes(16);
  const iv = randomBytes(12);
  const header: BackupHeader = {
    format: FORMAT_VERSION, encryption: ENCRYPTION_VERSION, backupId: meta.backupId, edition: meta.edition, createdAt: meta.createdAt,
    keyId: key.keyId, kdf: key.kdf, hkdfSalt: hkdfSalt.toString('base64'), iv: iv.toString('base64'), compression: 'gzip', content: 'sqlite+images',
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
  await pipeline(Readable.from(withImages(images, source)), createGzip({ level: 6 }), cipher, appendTag, out);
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
    const known = [...READABLE_FORMATS, ...MYSQL_FORMATS] as readonly number[];
    if (!known.includes(header.format) || header.content !== CONTENT[header.format] || header.encryption !== ENCRYPTION_VERSION || header.compression !== 'gzip') {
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
 * Separates a backup's photos from its database: reads the photo list, checks each photo against its
 * SHA-256 and hands it to `onImage` (or just checks it), then passes the database through unchanged.
 */
export class ImageSplitter extends Transform {
  entries: BackupImageEntry[] | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private index = 0;

  constructor(private readonly onImage?: (entry: BackupImageEntry, data: Buffer) => Promise<void>) {
    super();
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback): void {
    if (this.entries && this.index >= this.entries.length) {
      done(null, chunk);
      return;
    }
    this.buffer = this.buffer.length === 0 ? chunk : Buffer.concat([this.buffer, chunk]);
    this.drain().then(() => done(), done);
  }

  override _flush(done: TransformCallback): void {
    if (!this.entries || this.index < this.entries.length) {
      done(new BackupAuthError('The backup file is damaged: its product photos are incomplete.'));
      return;
    }
    done();
  }

  private async drain(): Promise<void> {
    if (!this.entries) {
      if (this.buffer.length < 4) return;
      const length = this.buffer.readUInt32BE(0);
      if (length < 2 || length > MAX_PHOTO_LIST) throw new BackupAuthError('The backup file is damaged: its photo list is not readable.');
      if (this.buffer.length < 4 + length) return;
      let list: unknown;
      try { list = JSON.parse(this.buffer.subarray(4, 4 + length).toString('utf8')); } catch { list = null; }
      if (!Array.isArray(list) || list.length > MAX_PHOTOS || !list.every((item: BackupImageEntry) => item && typeof item.name === 'string' && PHOTO_NAME.test(item.name)
        && Number.isInteger(item.size) && item.size > 0 && item.size <= MAX_PHOTO_BYTES && typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/.test(item.sha256))) {
        throw new BackupAuthError('The backup file is damaged: its photo list is not valid.');
      }
      this.entries = list as BackupImageEntry[];
      this.buffer = this.buffer.subarray(4 + length);
    }
    while (this.index < this.entries.length) {
      const entry = this.entries[this.index]!;
      if (this.buffer.length < entry.size) return;
      const data = Buffer.from(this.buffer.subarray(0, entry.size));
      this.buffer = this.buffer.subarray(entry.size);
      if (createHash('sha256').update(data).digest('hex') !== entry.sha256) throw new BackupAuthError(`The backup file is damaged: the product photo ${entry.name} does not match its checksum.`);
      if (this.onImage) await this.onImage(entry, data);
      this.index += 1;
    }
    // The photos are done: what is left is the start of the dump.
    if (this.buffer.length > 0) this.push(this.buffer);
    this.buffer = Buffer.alloc(0);
  }
}

/** What a decryption found besides the database. */
export interface DecryptResult extends BackupHeader {
  /** The product photos in the backup, each checked against its checksum. */
  images: BackupImageEntry[];
}

/**
 * Decrypts a backup and streams the plaintext database file to `sink`. Product photos are checked and, when
 * `onImage` is given, handed to it. The GCM tag is only checked when the last byte has been read, so callers
 * that act on the data (a restore) must first run this once to a discarding sink and only trust the file after
 * that succeeds; photos handed to `onImage` must likewise only be used once the whole call has succeeded.
 */
export async function decryptFile(file: string, key: BackupKey, sink: NodeJS.WritableStream | Transform, options: { onImage?: (entry: BackupImageEntry, data: Buffer) => Promise<void> } = {}): Promise<DecryptResult> {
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
  if (!(READABLE_FORMATS as readonly number[]).includes(header.format)) throw new BackupFormatError(MYSQL_BACKUP_MESSAGE);
  const splitter = new ImageSplitter(options.onImage);
  try {
    await pipeline(createReadStream(file, { start: dataStart, end: size - TAG_LENGTH - 1 }), decipher, createGunzip(), splitter, sink);
  } catch (error) {
    if (error instanceof BackupAuthError) throw error;
    const message = (error as Error).message ?? '';
    if (/unable to authenticate|auth/i.test(message)) throw new BackupAuthError('The backup file has been changed or damaged: it failed its tamper check.');
    if (/incorrect header check|unexpected end|invalid/i.test(message)) throw new BackupAuthError('The backup file is damaged: its contents could not be read.');
    throw error;
  }
  return { ...header, images: splitter.entries ?? [] };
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
