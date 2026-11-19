import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { BATCH_CHANNELS, registerBatchIpc } from './batch-ipc';

const ID = '3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b';

function setup(options: { trusted?: boolean; signedIn?: boolean } = {}) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  if (options.signedIn ?? true) api.setSession('T'.repeat(43));
  const calls: { path: string; method: string; body: unknown }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
    return { success: true, message: 'ok', data: {} } as never;
  });
  registerBatchIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => options.trusted ?? true);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<{ success: boolean; code?: string }>;
  return { calls, invoke, handlers };
}

describe('batch IPC bridge', () => {
  it('registers exactly the fixed batch channels', () => {
    expect([...setup().handlers.keys()].sort()).toEqual([...BATCH_CHANNELS].sort());
  });

  it('refuses untrusted senders and signed-out calls without reaching the API', async () => {
    const untrusted = setup({ trusted: false });
    for (const channel of BATCH_CHANNELS) expect(await untrusted.invoke(channel, ID, {})).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    const signedOut = setup({ signedIn: false });
    expect(await signedOut.invoke('batches:list', {})).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(untrusted.calls).toHaveLength(0);
    expect(signedOut.calls).toHaveLength(0);
  });

  it('maps each channel to its route, with ids checked before they reach a path', async () => {
    const bridge = setup();
    await bridge.invoke('batches:list', { state: 'expired', page: 2, includeEmpty: 'true' });
    await bridge.invoke('batches:get', ID);
    await bridge.invoke('batches:movements', ID, { page: 1, pageSize: 50 });
    await bridge.invoke('batches:product', ID);
    await bridge.invoke('batches:update', ID, { version: 1, reason: 'Fix', status: 'recalled' });
    await bridge.invoke('batches:adjust', ID, { adjustmentType: 'damaged', direction: 'decrease', quantity: 1, reason: 'x', date: '2026-11-18' });
    await bridge.invoke('batches:allocate', { productId: ID, quantity: 3 });
    await bridge.invoke('batches:save-settings', { warningDays: [7, 30] });
    expect(bridge.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /batches?state=expired&page=2&includeEmpty=true',
      `GET /batches/${ID}`,
      `GET /batches/${ID}/movements?page=1&pageSize=50`,
      `GET /batches/products/${ID}`,
      `PUT /batches/${ID}`,
      `POST /batches/${ID}/adjustments`,
      'POST /batches/allocate',
      'PUT /batches/settings',
    ]);
  });

  it('refuses malformed arguments', async () => {
    const bridge = setup();
    expect(await bridge.invoke('batches:get', '../inventory')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('batches:update', ID, { nested: { a: 1 } })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('batches:allocate', { productId: ID, quantity: 0 })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('batches:allocate', { productId: ID, quantity: 2, extra: true })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('batches:save-settings', { warningDays: [1, 2, 3, 4, 5] })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(0);
  });
});
