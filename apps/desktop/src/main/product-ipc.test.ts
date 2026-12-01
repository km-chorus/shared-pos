import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PRODUCT_CHANNELS, PRODUCT_PHOTO_CHANNELS, registerProductIpc } from './product-ipc';
import type { ImageLoader } from './product-images';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function setup({ trusted = true, signedIn = true, response = { success: true, message: 'ok', data: {} } as unknown } = {}) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  if (signedIn) api.setSession('T'.repeat(43));
  const calls: { path: string; init: { method?: string; body?: unknown; withSession?: boolean } | undefined }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, init });
    return response as never;
  });
  registerProductIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => trusted);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args);
  return { api, calls, invoke, handlers };
}

describe('product IPC bridge', () => {
  it('registers exactly the fixed product channels', () => {
    expect([...setup().handlers.keys()].sort()).toEqual([...PRODUCT_CHANNELS].sort());
  });

  it('maps each channel to one API route with the owner session', async () => {
    const bridge = setup();
    await bridge.invoke('products:list', { search: 'para', status: 'active', page: 2, pageSize: 12, productType: '' });
    await bridge.invoke('products:get', ID);
    await bridge.invoke('products:create', { name: 'X', sku: 'X-1', packaging: { amount: '1', unit: 'L' } });
    await bridge.invoke('products:update', ID, { sellingPrice: '12.00', expectedUpdatedAt: '2026-11-18T10:00:00.000Z' });
    await bridge.invoke('products:set-status', ID, 'inactive');
    expect(bridge.calls.map((call) => [call.init?.method ?? 'GET', call.path])).toEqual([
      ['GET', '/products?search=para&status=active&page=2&pageSize=12'],
      ['GET', `/products/${ID}`],
      ['POST', '/products'],
      ['PATCH', `/products/${ID}`],
      ['PATCH', `/products/${ID}/status`],
    ]);
    expect(bridge.calls.every((call) => call.init?.withSession === true)).toBe(true);
  });

  it('refuses untrusted senders, malformed ids and unexpected values before calling the API', async () => {
    expect(await setup({ trusted: false }).invoke('products:list', {})).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    const bridge = setup();
    for (const [channel, ...args] of [
      ['products:get', '../auth/me'],
      ['products:get', `${ID}/status`],
      ['products:update', 'x', { name: 'A' }],
      ['products:set-status', ID, 'deleted'],
      ['products:create', 'not an object'],
      ['products:create', { nested: { deep: { value: 1 } } }],
      ['products:create', { huge: 'x'.repeat(40_000) }],
      ['products:list', { search: 'x'.repeat(300) }],
    ] as const) {
      expect(await bridge.invoke(channel, ...args)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    }
    expect(bridge.calls).toHaveLength(0);
  });

  it('answers UNAUTHENTICATED without a session, and forgets a session the API ended', async () => {
    const signedOut = setup({ signedIn: false });
    expect(await signedOut.invoke('products:list', {})).toMatchObject({ success: false, code: 'UNAUTHENTICATED' });
    expect(signedOut.calls).toHaveLength(0);

    const ended = setup({ response: { success: false, code: 'UNAUTHENTICATED', message: 'Your session has ended.' } });
    await ended.invoke('products:list', {});
    expect(ended.api.hasSession()).toBe(false);
  });
});

describe('product photo channels (Supermarket edition)', () => {
  async function photoSetup(choose: () => Promise<string | null>, load?: ImageLoader) {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
    const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
    api.setSession('T'.repeat(43));
    const calls: { path: string; init: { method?: string; body?: unknown } | undefined }[] = [];
    vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
      calls.push({ path, init });
      return (path === '/products/image-files' ? { success: true, message: 'ok', data: [] } : { success: true, message: 'ok', data: { id: ID } }) as never;
    });
    const dir = await fs.mkdtemp(join(tmpdir(), 'pos-photo-ipc-'));
    const loader: ImageLoader = load ?? (async () => ({ width: 1000, height: 500, encode: async (size, format) => Buffer.from(`${format}:${size.width}`) }));
    registerProductIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => true, { choose, folder: () => dir, load: loader });
    const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args);
    return { calls, invoke, handlers, dir };
  }

  it('registers the photo channels only when the desktop provides photos (the Supermarket edition)', async () => {
    expect([...setup().handlers.keys()]).not.toContain('products:choose-image');
    const bridge = await photoSetup(async () => null);
    expect([...bridge.handlers.keys()].sort()).toEqual([...PRODUCT_CHANNELS, ...PRODUCT_PHOTO_CHANNELS].sort());
  });

  it('chooses a photo: the page gets a one-time token and pos-image: addresses, never a path', async () => {
    const source = join(tmpdir(), `pos-photo-source-${Date.now()}.jpg`);
    // A JPEG header (start of image, then a start-of-frame giving 1000 × 500): the content says what it is.
    const sof = Buffer.alloc(19);
    sof.writeUInt16BE(0xffc0, 0);
    sof.writeUInt16BE(17, 2);
    sof[4] = 8;
    sof.writeUInt16BE(500, 5);
    sof.writeUInt16BE(1000, 7);
    await fs.writeFile(source, Buffer.concat([Buffer.from([0xff, 0xd8]), sof]));
    const bridge = await photoSetup(async () => source);
    const chosen = await bridge.invoke('products:choose-image') as { success: true; data: { token: string; url: string; thumbUrl: string } };
    expect(chosen.success).toBe(true);
    expect(chosen.data.token).toMatch(/^[a-f0-9]{32}$/);
    expect(chosen.data.url).toMatch(/^pos-image:\/\/img\/[a-f0-9]{64}\.jpg$/);
    expect(JSON.stringify(chosen)).not.toContain(source);
    expect(JSON.stringify(chosen)).not.toContain(bridge.dir);
    // Saving sends exactly what was stored; the token works once.
    await bridge.invoke('products:set-image', ID, chosen.data.token);
    const put = bridge.calls.find((call) => call.init?.method === 'PUT')!;
    expect(put.path).toBe(`/products/${ID}/image`);
    expect(put.init?.body).toMatchObject({ width: 1000, height: 500, mimeType: 'image/jpeg', fileName: expect.stringMatching(/^[a-f0-9]{64}\.jpg$/) });
    expect(await bridge.invoke('products:set-image', ID, chosen.data.token)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    await fs.rm(source, { force: true });
    await fs.rm(bridge.dir, { recursive: true, force: true });
  });

  it('a cancelled pick changes nothing; forged tokens and bad ids are refused; remove calls DELETE', async () => {
    const bridge = await photoSetup(async () => null);
    expect(await bridge.invoke('products:choose-image')).toMatchObject({ success: false, code: 'CANCELLED' });
    expect(await bridge.invoke('products:set-image', ID, 'f'.repeat(32))).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('products:set-image', ID, '../../secret')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('products:remove-image', '../auth')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(0);
    await bridge.invoke('products:remove-image', ID);
    expect(bridge.calls[0]).toMatchObject({ path: `/products/${ID}/image`, init: { method: 'DELETE' } });
    await fs.rm(bridge.dir, { recursive: true, force: true });
  });

  it('says plainly when the file is not a picture', async () => {
    const source = join(tmpdir(), `pos-photo-bad-${Date.now()}.jpg`);
    await fs.writeFile(source, 'text, not a picture');
    const bridge = await photoSetup(async () => source, async () => null);
    expect(await bridge.invoke('products:choose-image')).toMatchObject({ success: false, code: 'IMAGE_INVALID', message: expect.stringMatching(/not a JPG, PNG or WebP picture/) });
    await fs.rm(source, { force: true });
    await fs.rm(bridge.dir, { recursive: true, force: true });
  });
});
