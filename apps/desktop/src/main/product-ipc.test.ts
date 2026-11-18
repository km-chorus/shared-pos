import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { PRODUCT_CHANNELS, registerProductIpc } from './product-ipc';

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
