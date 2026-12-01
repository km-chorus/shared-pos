import { randomBytes } from 'node:crypto';
import { BrowserWindow } from 'electron';
import { MIME_TYPES, type ImageFormat, type ImageLoader } from './product-images.js';

/**
 * Decodes and resizes product photos in a hidden, sandboxed window, with Chromium's own decoders (JPEG, PNG and
 * WebP; Electron's nativeImage cannot read WebP). Untrusted pictures are therefore decoded in a sandboxed
 * renderer process, never in main. The window has no preload, no Node, a content policy that allows nothing to
 * load, and no navigation or new windows. Main hands it the bytes and gets back resized images; nothing else
 * passes between them. No new dependency is needed.
 */

const PAGE = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src blob: data:">`;
const QUALITY = 0.86;
let window: BrowserWindow | null = null;

async function decoder(): Promise<BrowserWindow> {
  if (window && !window.isDestroyed()) return window;
  const created = new BrowserWindow({
    show: false,
    width: 64,
    height: 64,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false, backgroundThrottling: false },
  });
  created.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  created.webContents.on('will-navigate', (event) => event.preventDefault());
  created.webContents.on('will-attach-webview', (event) => event.preventDefault());
  await created.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(PAGE)}`);
  window = created;
  return created;
}

/** Closes the decoder window (at quit). */
export function closeImageDecoder(): void {
  if (window && !window.isDestroyed()) window.destroy();
  window = null;
}

/** Only base64 text and numbers are ever put into the scripts below. */
const isBase64 = (value: string) => /^[A-Za-z0-9+/]*={0,2}$/.test(value);

export const sandboxedImageLoader: ImageLoader = async (buffer: Buffer, format: ImageFormat) => {
  const view = await decoder();
  const key = randomBytes(8).toString('hex');
  const data = buffer.toString('base64');
  if (!isBase64(data)) return null;
  const size = await view.webContents.executeJavaScript(`(async () => {
    const bytes = Uint8Array.from(atob('${data}'), (c) => c.charCodeAt(0));
    const bitmap = await createImageBitmap(new Blob([bytes], { type: '${MIME_TYPES[format]}' }));
    (globalThis.__photos ??= new Map()).set('${key}', bitmap);
    return { width: bitmap.width, height: bitmap.height };
  })()`) as { width: number; height: number } | null;
  if (!size || !Number.isInteger(size.width) || !Number.isInteger(size.height)) return null;
  return {
    width: size.width,
    height: size.height,
    async encode(target, out) {
      const width = Math.max(1, Math.round(target.width));
      const height = Math.max(1, Math.round(target.height));
      const encoded = await view.webContents.executeJavaScript(`(async () => {
        const bitmap = globalThis.__photos.get('${key}');
        const canvas = new OffscreenCanvas(${width}, ${height});
        const context = canvas.getContext('2d');
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, ${width}, ${height});
        const blob = await canvas.convertToBlob({ type: '${MIME_TYPES[out]}', quality: ${QUALITY} });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        let text = '';
        for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
        return { type: blob.type, data: btoa(text) };
      })()`) as { type: string; data: string };
      // The canvas must have produced the format asked for (a browser falls back to PNG for unknown types).
      if (encoded.type !== MIME_TYPES[out] || !isBase64(encoded.data)) throw new Error('unexpected output');
      return Buffer.from(encoded.data, 'base64');
    },
    release() {
      void view.webContents.executeJavaScript(`(() => { const b = globalThis.__photos?.get('${key}'); b?.close(); globalThis.__photos?.delete('${key}'); return true; })()`).catch(() => undefined);
    },
  };
};
