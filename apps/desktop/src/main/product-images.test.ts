import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectFormat, fitWithin, ImageError, imageContentType, imagePath, readDimensions, removeUnused, storeImage, UNUSED_GRACE_MS, type ImageFormat, type ImageLoader } from './product-images';

/* Tiny but real file headers, enough for the content check and the dimension guard. */
function png(width: number, height: number): Buffer {
  const header = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(header, 0);
  header.writeUInt32BE(13, 8);
  header.write('IHDR', 12, 'latin1');
  header.writeUInt32BE(width, 16);
  header.writeUInt32BE(height, 20);
  return header;
}
function jpeg(width: number, height: number, extra = ''): Buffer {
  // SOI, an APP0 segment, then SOF0 with the size.
  const app0 = Buffer.from([0xff, 0xe0, 0x00, 0x10, ...Buffer.from('JFIF\0'), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const sof = Buffer.alloc(19);
  sof.writeUInt16BE(0xffc0, 0);
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  return Buffer.concat([Buffer.from([0xff, 0xd8]), app0, sof, Buffer.from(extra)]);
}
function webp(width: number, height: number): Buffer {
  const data = Buffer.alloc(30);
  data.write('RIFF', 0, 'latin1');
  data.writeUInt32LE(22, 4);
  data.write('WEBP', 8, 'latin1');
  data.write('VP8X', 12, 'latin1');
  data.writeUIntLE(width - 1, 24, 3);
  data.writeUIntLE(height - 1, 27, 3);
  return data;
}

/** A stand-in for the sandboxed decoder: reports the declared size and records what it was asked to encode. */
function loader(requests: Array<{ width: number; height: number; format: ImageFormat }> = [], fail = false): ImageLoader {
  return async (buffer, format) => {
    if (fail) return null;
    const size = readDimensions(buffer, format)!;
    return { width: size.width, height: size.height, encode: async (target, out) => { requests.push({ ...target, format: out }); return Buffer.from(`${out}:${target.width}x${target.height}`); } };
  };
}

const folders: string[] = [];
const folder = async () => { const dir = await fs.mkdtemp(join(tmpdir(), 'pos-photos-')); folders.push(dir); return dir; };
afterEach(async () => { for (const dir of folders.splice(0)) await fs.rm(dir, { recursive: true, force: true }); });

describe('product photos: what a file really is', () => {
  it('recognises JPEG, PNG and WebP by their content, whatever the file is called', () => {
    expect(detectFormat(jpeg(10, 10))).toBe('jpg');
    expect(detectFormat(png(10, 10))).toBe('png');
    expect(detectFormat(webp(10, 10))).toBe('webp');
    for (const other of [Buffer.from('GIF89a......'), Buffer.from('%PDF-1.7'), Buffer.from('MZ executable'), Buffer.from('<svg></svg>'), Buffer.alloc(0)]) expect(detectFormat(other)).toBeNull();
  });

  it('reads the declared size from each header, before decoding', () => {
    expect(readDimensions(png(640, 480), 'png')).toEqual({ width: 640, height: 480 });
    expect(readDimensions(jpeg(3000, 2000), 'jpg')).toEqual({ width: 3000, height: 2000 });
    expect(readDimensions(webp(1024, 768), 'webp')).toEqual({ width: 1024, height: 768 });
    expect(readDimensions(Buffer.from([0xff, 0xd8, 0xff]), 'jpg')).toBeNull();
  });

  it('fits pictures inside the size without enlarging or distorting them', () => {
    expect(fitWithin(4000, 3000, 1200)).toEqual({ width: 1200, height: 900 });
    expect(fitWithin(600, 1500, 1200)).toEqual({ width: 480, height: 1200 });
    expect(fitWithin(300, 200, 1200)).toEqual({ width: 300, height: 200 });
  });
});

describe('product photos: storing', () => {
  it('stores a 1200 px copy and a 320 px thumbnail in the original format, named by the copy\'s SHA-256', async () => {
    const dir = await folder();
    const requests: Array<{ width: number; height: number; format: ImageFormat }> = [];
    const image = await storeImage(dir, jpeg(4000, 2000), loader(requests));
    const full = Buffer.from('jpg:1200x600');
    expect(requests).toEqual([{ width: 1200, height: 600, format: 'jpg' }, { width: 320, height: 160, format: 'jpg' }]);
    expect(image).toEqual({ sha256: createHash('sha256').update(full).digest('hex'), fileName: `${image.sha256}.jpg`, thumbFileName: `${image.sha256}-thumb.jpg`, mimeType: 'image/jpeg', width: 1200, height: 600, bytes: full.length });
    expect(await fs.readFile(join(dir, image.fileName))).toEqual(full);
    expect((await fs.readdir(dir)).sort()).toEqual([image.fileName, image.thumbFileName].sort());
  });

  it('keeps PNG as PNG and WebP as WebP', async () => {
    expect(await storeImage(await folder(), png(500, 500), loader())).toMatchObject({ fileName: expect.stringMatching(/^[a-f0-9]{64}\.png$/), mimeType: 'image/png' });
    expect(await storeImage(await folder(), webp(900, 600), loader())).toMatchObject({ fileName: expect.stringMatching(/^[a-f0-9]{64}\.webp$/), thumbFileName: expect.stringMatching(/-thumb\.webp$/), mimeType: 'image/webp' });
  });

  it('a file whose name lies is judged by its content: a PNG called .jpg is stored as PNG; text called .jpg is refused', async () => {
    // The picker's file name is never passed in at all: only the bytes are.
    expect((await storeImage(await folder(), png(100, 100), loader())).mimeType).toBe('image/png');
    await expect(storeImage(await folder(), Buffer.from('this is a text file renamed to photo.jpg'), loader())).rejects.toThrow(/not a JPG, PNG or WebP picture \(whatever its name says\)/);
  });

  it('refuses files over 5 MB, empty files, unreadable and enormous pictures, and writes nothing', async () => {
    const dir = await folder();
    await expect(storeImage(dir, Buffer.concat([jpeg(100, 100), Buffer.alloc(5 * 1024 * 1024)]), loader())).rejects.toThrow(/5\.0 MB\. Choose one of 5 MB or less/);
    await expect(storeImage(dir, Buffer.alloc(0), loader())).rejects.toThrow(/empty/);
    await expect(storeImage(dir, jpeg(100, 100), loader([], true))).rejects.toThrow(/could not be read/);
    await expect(storeImage(dir, png(20000, 20000), loader())).rejects.toThrow(/too large to use/);
    await expect(storeImage(dir, Buffer.from([0xff, 0xd8, 0xff, 0x00]), loader())).rejects.toBeInstanceOf(ImageError);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it('stores an identical picture once', async () => {
    const dir = await folder();
    const first = await storeImage(dir, jpeg(900, 900), loader());
    const second = await storeImage(dir, jpeg(900, 900), loader());
    expect(second).toEqual(first);
    expect(await fs.readdir(dir)).toHaveLength(2);
  });
});

describe('product photos: serving and clean-up', () => {
  it('serves only photo names from the photo folder, with the right type', async () => {
    const dir = await folder();
    const name = `${'a'.repeat(64)}.jpg`;
    expect(imagePath(dir, name)).toBe(join(dir, name));
    expect(imagePath(dir, `${'a'.repeat(64)}-thumb.webp`)).toBe(join(dir, `${'a'.repeat(64)}-thumb.webp`));
    for (const bad of ['../credentials.json', `..\\${name}`, `${name}/../x`, 'C:\\Windows\\win.ini', `${'A'.repeat(64)}.jpg`, `${'a'.repeat(63)}.jpg`, `${'a'.repeat(64)}.exe`, `${'a'.repeat(64)}.gif`, '']) {
      expect(imagePath(dir, bad)).toBeNull();
    }
    expect([imageContentType('x.jpg'), imageContentType('x.png'), imageContentType('x.webp')]).toEqual(['image/jpeg', 'image/png', 'image/webp']);
  });

  it('removes only unused photos, and only after the grace period', async () => {
    const dir = await folder();
    const used = await storeImage(dir, jpeg(100, 100), loader());
    await storeImage(dir, png(100, 100), loader());
    await fs.writeFile(join(dir, 'notes.txt'), 'not a photo');
    const inUse = new Set([used.fileName, used.thumbFileName]);
    expect(await removeUnused(dir, inUse)).toBe(0); // just chosen: kept for now
    expect(await removeUnused(dir, inUse, Date.now() + UNUSED_GRACE_MS + 1000)).toBe(2);
    expect((await fs.readdir(dir)).sort()).toEqual([used.fileName, used.thumbFileName, 'notes.txt'].sort());
  });
});
