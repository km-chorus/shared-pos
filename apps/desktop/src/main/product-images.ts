import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { join } from 'node:path';
import type { ProductImageInput } from '@pos/shared-types';

/**
 * Product photos (Supermarket edition). The owner picks a picture in a native dialog; main checks what the file
 * really is from its first bytes (never its name), has it decoded and resized in a sandboxed hidden window, and
 * stores a copy at most 1200 px on its longest side plus a 320 px thumbnail in the app's data folder
 * (uploads/products), each named by its SHA-256. The database keeps only those names and details.
 *
 * - The page never sends or sees a file path. It shows photos through the pos-image: address, which serves
 *   only names matching IMAGE_NAME from this one folder.
 * - The format is kept (JPEG, PNG or WebP, as the file's content says), re-encoded smaller. Nothing is enlarged.
 * - Writing is atomic (temporary file, then rename). A name is the picture's checksum, so names never collide and
 *   an identical picture is stored once.
 * - Files no product uses are removed later by removeUnused(), never at the moment a photo is replaced, so a
 *   failed save can never lose a picture still in use.
 */

export const IMAGE_FOLDER = join('uploads', 'products');
export const IMAGE_NAME = /^[a-f0-9]{64}(-thumb)?\.(jpg|png|webp)$/;
export const MAX_SOURCE_BYTES = 5 * 1024 * 1024;
export const FULL_SIZE = 1200;
export const THUMB_SIZE = 320;
/** Larger pictures are refused before decoding finishes (a "decompression bomb" guard). */
export const MAX_PIXELS = 40_000_000;
/** Photos chosen but not yet saved with a product are kept this long before the clean-up may remove them. */
export const UNUSED_GRACE_MS = 60 * 60_000;

export class ImageError extends Error {}

export type ImageFormat = 'jpg' | 'png' | 'webp';
export const MIME_TYPES: Record<ImageFormat, string> = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };

/** What the file really is, from its first bytes. Extensions and the picker's file type are never trusted. */
export function detectFormat(buffer: Buffer): ImageFormat | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return 'jpg';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buffer.length >= 12 && buffer.subarray(0, 4).toString('latin1') === 'RIFF' && buffer.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}

/** A decoded picture (decoded in a sandboxed window in the app, or a fake in tests). */
export interface LoadedImage {
  width: number;
  height: number;
  encode(size: { width: number; height: number }, format: ImageFormat): Promise<Buffer>;
  /** Frees the decoded picture. */
  release?(): void;
}
export type ImageLoader = (buffer: Buffer, format: ImageFormat) => Promise<LoadedImage | null>;

/**
 * Width and height from the file's own header, read before anything is decoded, so a small file that claims
 * an enormous picture is refused without decoding it. Null when the header can't be read.
 */
export function readDimensions(buffer: Buffer, format: ImageFormat): { width: number; height: number } | null {
  try {
    if (format === 'png') return buffer.subarray(12, 16).toString('latin1') === 'IHDR' ? { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) } : null;
    if (format === 'webp') {
      const chunk = buffer.subarray(12, 16).toString('latin1');
      if (chunk === 'VP8X') return { width: 1 + buffer.readUIntLE(24, 3), height: 1 + buffer.readUIntLE(27, 3) };
      if (chunk === 'VP8L') { const bits = buffer.readUInt32LE(21); return { width: 1 + (bits & 0x3fff), height: 1 + ((bits >> 14) & 0x3fff) }; }
      if (chunk === 'VP8 ') return { width: buffer.readUInt16LE(26) & 0x3fff, height: buffer.readUInt16LE(28) & 0x3fff };
      return null;
    }
    // JPEG: walk the markers to the first start-of-frame (SOF0 to SOF15, except DHT, JPG and DAC).
    let offset = 2;
    while (offset + 9 < buffer.length) {
      if (buffer[offset] !== 0xff) return null;
      const marker = buffer[offset + 1]!;
      if (marker === 0xff) { offset += 1; continue; }
      const length = buffer.readUInt16BE(offset + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: buffer.readUInt16BE(offset + 5), width: buffer.readUInt16BE(offset + 7) };
      }
      offset += 2 + length;
    }
    return null;
  } catch {
    return null;
  }
}

/** The size that fits inside max × max with the same proportions, never larger than the original. */
export function fitWithin(width: number, height: number, max: number): { width: number; height: number } {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

async function writeOnce(folder: string, name: string, data: Buffer): Promise<void> {
  const target = join(folder, name);
  if (await fs.access(target).then(() => true, () => false)) return;
  const temp = join(folder, `.${name}.${randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(temp, data);
  await fs.rename(temp, target).catch(async (error: NodeJS.ErrnoException) => {
    await fs.rm(temp, { force: true });
    // Another save of the same picture got there first: that copy is identical.
    if (!(await fs.access(target).then(() => true, () => false))) throw error;
  });
}

/** Checks, resizes and stores a picture. Returns what the API records. */
export async function storeImage(folder: string, source: Buffer, load: ImageLoader): Promise<ProductImageInput> {
  if (source.length === 0) throw new ImageError('That file is empty. Choose a JPG, PNG or WebP photo.');
  if (source.length > MAX_SOURCE_BYTES) throw new ImageError(`That photo is ${(source.length / 1024 / 1024).toFixed(1)} MB. Choose one of 5 MB or less.`);
  const format = detectFormat(source);
  if (!format) throw new ImageError('That file is not a JPG, PNG or WebP picture (whatever its name says). Choose a photo in one of those formats.');
  const declared = readDimensions(source, format);
  if (!declared || declared.width < 1 || declared.height < 1) throw new ImageError('That picture could not be read; it may be damaged. Try another photo.');
  if (declared.width * declared.height > MAX_PIXELS) throw new ImageError('That picture is too large to use. Choose a smaller photo.');
  const image = await load(source, format).catch(() => null);
  if (!image || image.width < 1 || image.height < 1) throw new ImageError('That picture could not be read; it may be damaged. Try another photo.');
  let full: Buffer;
  let thumb: Buffer;
  const fullSize = fitWithin(image.width, image.height, FULL_SIZE);
  try {
    full = await image.encode(fullSize, format);
    thumb = await image.encode(fitWithin(image.width, image.height, THUMB_SIZE), format);
  } catch {
    throw new ImageError('The photo could not be prepared. Try another picture.');
  } finally {
    image.release?.();
  }
  if (full.length === 0 || thumb.length === 0) throw new ImageError('The photo could not be prepared. Try another picture.');
  if (full.length > MAX_SOURCE_BYTES) throw new ImageError('The photo is too detailed to store. Try another picture.');
  const sha256 = createHash('sha256').update(full).digest('hex');
  const fileName = `${sha256}.${format}`;
  const thumbFileName = `${sha256}-thumb.${format}`;
  await fs.mkdir(folder, { recursive: true });
  await writeOnce(folder, fileName, full);
  await writeOnce(folder, thumbFileName, thumb);
  return { sha256, fileName, thumbFileName, mimeType: MIME_TYPES[format], width: fullSize.width, height: fullSize.height, bytes: full.length };
}

/** The file behind a pos-image: name, or null for anything that is not a photo name. */
export function imagePath(folder: string, name: string): string | null {
  return IMAGE_NAME.test(name) ? join(folder, name) : null;
}

/** The content type for a photo name. */
export function imageContentType(name: string): string {
  return name.endsWith('.png') ? MIME_TYPES.png : name.endsWith('.webp') ? MIME_TYPES.webp : MIME_TYPES.jpg;
}

/** Removes photo files no product uses, once they are older than the grace period. Returns how many. */
export async function removeUnused(folder: string, inUse: ReadonlySet<string>, now = Date.now()): Promise<number> {
  let removed = 0;
  for (const name of await fs.readdir(folder).catch(() => [] as string[])) {
    if (!IMAGE_NAME.test(name) || inUse.has(name)) continue;
    const path = join(folder, name);
    const stat = await fs.stat(path).catch(() => null);
    if (!stat || now - stat.mtimeMs < UNUSED_GRACE_MS) continue;
    await fs.rm(path, { force: true }).then(() => { removed += 1; }, () => undefined);
  }
  return removed;
}
