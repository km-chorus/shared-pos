import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, ChosenPhoto, ProductDto, ProductImageInput, ProductListResult } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';
import { ImageError, MAX_SOURCE_BYTES, removeUnused, storeImage, type ImageLoader } from './product-images.js';

/**
 * Product channels for the renderer. Like the auth channels, each is fixed and maps to one API route;
 * there is no way for the page to choose a URL, a method or a database. Main checks the sender and the
 * shape of the arguments, adds the owner's session (held only here), and the API applies the real rules.
 */
export const PRODUCT_CHANNELS = ['products:list', 'products:get', 'products:create', 'products:update', 'products:set-status'] as const;
/** Product photos: choose one in a native dialog, attach it to a product, or remove it. */
export const PRODUCT_PHOTO_CHANNELS = ['products:choose-image', 'products:set-image', 'products:remove-image'] as const;

/** What the photo channels need from the desktop: the native picker, the photo folder and the decoder. */
export interface ProductPhotoDesktop {
  /** Opens the native file picker; the chosen path, or null when cancelled. */
  choose(): Promise<string | null>;
  folder(): string;
  load: ImageLoader;
}

export const photoUrl = (name: string) => `pos-image://img/${name}`;
const STAGED_MS = 60 * 60_000;
const token = z.string().regex(/^[a-f0-9]{32}$/);

const id = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const scalar = z.union([z.string().max(200), z.number().finite(), z.boolean()]);
const listParams = z.record(z.string().max(40), scalar.optional()).refine((value) => Object.keys(value).length <= 12);
/** A product body: a plain object of plain values, small enough to be a product. The API checks every field. */
const body = z
  .record(z.string().max(40), z.union([scalar, z.null(), z.object({ amount: z.union([z.string().max(20), z.number().finite()]), unit: z.string().max(4) }).strict()]))
  .refine((value) => Object.keys(value).length <= 60 && JSON.stringify(value).length <= 32_000);
const status = z.enum(['active', 'inactive']);

const refused = (): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message: 'This request was not accepted.' });

export function registerProductIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean, photos?: ProductPhotoDesktop): void {
  // An ended session (idle, expired, revoked) means the token is useless: forget it.
  const call = async <T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };

  const handle = (channel: (typeof PRODUCT_CHANNELS)[number] | (typeof PRODUCT_PHOTO_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown>>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };

  handle('products:list', async (params) => {
    const parsed = listParams.safeParse(params ?? {});
    if (!parsed.success) return refused();
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.data)) if (value !== undefined && value !== '') query.set(key, String(value));
    return call<ProductListResult>(`/products${query.size > 0 ? `?${query}` : ''}`);
  });

  handle('products:get', async (productId) => {
    const parsed = id.safeParse(productId);
    return parsed.success ? call<ProductDto>(`/products/${parsed.data}`) : refused();
  });

  handle('products:create', async (input) => {
    const parsed = body.safeParse(input);
    return parsed.success ? call<ProductDto>('/products', { method: 'POST', body: parsed.data }) : refused();
  });

  handle('products:update', async (productId, changes) => {
    const parsedId = id.safeParse(productId);
    const parsedBody = body.safeParse(changes);
    return parsedId.success && parsedBody.success ? call<ProductDto>(`/products/${parsedId.data}`, { method: 'PATCH', body: parsedBody.data }) : refused();
  });

  handle('products:set-status', async (productId, next) => {
    const parsedId = id.safeParse(productId);
    const parsedStatus = status.safeParse(next);
    return parsedId.success && parsedStatus.success ? call<ProductDto>(`/products/${parsedId.data}/status`, { method: 'PATCH', body: { status: parsedStatus.data } }) : refused();
  });

  if (!photos) return;

  /** Photos chosen in this run and not yet saved with a product: token -> what was stored. */
  const staged = new Map<string, { image: ProductImageInput; at: number }>();
  const forget = () => { for (const [key, entry] of staged) if (Date.now() - entry.at > STAGED_MS) staged.delete(key); };
  /** Removes photo files no product uses (after a grace period). Best effort: a failure changes nothing. */
  const cleanUp = async () => {
    const inUse = await call<string[]>('/products/image-files');
    if (!inUse.success) return;
    const keep = new Set(inUse.data);
    for (const entry of staged.values()) { keep.add(entry.image.fileName); keep.add(entry.image.thumbFileName); }
    await removeUnused(photos.folder(), keep).catch(() => 0);
  };

  handle('products:choose-image', async () => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const path = await photos.choose();
    if (!path) return { success: false, code: 'CANCELLED', message: 'No photo was chosen.' };
    try {
      const stat = await fs.stat(path);
      if (!stat.isFile()) throw new ImageError('That is not a file. Choose a JPG, PNG or WebP photo.');
      if (stat.size > MAX_SOURCE_BYTES) throw new ImageError(`That photo is ${(stat.size / 1024 / 1024).toFixed(1)} MB. Choose one of 5 MB or less.`);
      const image = await storeImage(photos.folder(), await fs.readFile(path), photos.load);
      forget();
      const key = randomBytes(16).toString('hex');
      staged.set(key, { image, at: Date.now() });
      const chosen: ChosenPhoto = { token: key, url: photoUrl(image.fileName), thumbUrl: photoUrl(image.thumbFileName), width: image.width, height: image.height };
      return { success: true, message: 'Photo ready', data: chosen };
    } catch (error) {
      return { success: false, code: 'IMAGE_INVALID', message: error instanceof ImageError ? error.message : 'The photo could not be read. Choose a JPG or PNG photo.' };
    }
  });

  handle('products:set-image', async (productId, photo) => {
    const parsedId = id.safeParse(productId);
    const parsedToken = token.safeParse(photo);
    const entry = parsedToken.success ? staged.get(parsedToken.data) : undefined;
    if (!parsedId.success || !entry) return refused();
    const result = await call<ProductDto>(`/products/${parsedId.data}/image`, { method: 'PUT', body: entry.image });
    if (result.success) {
      staged.delete(parsedToken.data!);
      void cleanUp();
    }
    return result;
  });

  handle('products:remove-image', async (productId) => {
    const parsedId = id.safeParse(productId);
    if (!parsedId.success) return refused();
    const result = await call<ProductDto>(`/products/${parsedId.data}/image`, { method: 'DELETE' });
    if (result.success) void cleanUp();
    return result;
  });
}
