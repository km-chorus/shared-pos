import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { INVENTORY_CHANNELS, registerInventoryIpc } from './inventory-ipc';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

function setup({ trusted = true, signedIn = true, response = { success: true, message: 'ok', data: {} } as unknown } = {}) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  if (signedIn) api.setSession('T'.repeat(43));
  const calls: { path: string; method: string }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET' });
    return response as never;
  });
  registerInventoryIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => trusted);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args);
  return { api, calls, invoke, handlers };
}

const receipt = { receivedDate: '2026-11-18', supplierName: 'Kama', invoiceReference: null, notes: null, lines: [{ productId: ID, quantity: 5, unitCost: '1.00', batchNumber: 'B1', manufactureDate: null, expiryDate: '2028-01-01' }] };

describe('inventory IPC bridge', () => {
  it('registers exactly the fixed inventory channels', () => {
    expect([...setup().handlers.keys()].sort()).toEqual([...INVENTORY_CHANNELS].sort());
  });

  it('maps each channel to one API route', async () => {
    const bridge = setup();
    await bridge.invoke('inventory:overview', { stock: 'low', page: 2 });
    await bridge.invoke('inventory:product', ID);
    await bridge.invoke('inventory:movements', { type: 'STOCK_RECEIVED', search: 'kama' });
    await bridge.invoke('inventory:movement', ID);
    await bridge.invoke('inventory:batches', { page: 1, pageSize: 500 });
    await bridge.invoke('inventory:receive', receipt);
    await bridge.invoke('inventory:adjust', { productId: ID, batchId: null, adjustmentType: 'lost', direction: 'decrease', quantity: 1, reason: 'Count', date: '2026-11-18' });
    expect(bridge.calls).toEqual([
      { method: 'GET', path: '/inventory?stock=low&page=2' },
      { method: 'GET', path: `/inventory/products/${ID}` },
      { method: 'GET', path: '/inventory/movements?type=STOCK_RECEIVED&search=kama' },
      { method: 'GET', path: `/inventory/movements/${ID}` },
      { method: 'GET', path: '/inventory/batches?page=1&pageSize=500' },
      { method: 'POST', path: '/inventory/receive' },
      { method: 'POST', path: '/inventory/adjustments' },
    ]);
  });

  it('refuses untrusted senders and malformed arguments before calling the API', async () => {
    expect(await setup({ trusted: false }).invoke('inventory:receive', receipt)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    const bridge = setup();
    for (const [channel, ...args] of [
      ['inventory:product', '../../auth/me'],
      ['inventory:movement', `${ID}/delete`],
      ['inventory:receive', { ...receipt, lines: [] }],
      ['inventory:receive', { ...receipt, lines: Array.from({ length: 101 }, () => receipt.lines[0]) }],
      ['inventory:receive', { ...receipt, lines: [{ ...receipt.lines[0], nested: { x: 1 } }] }],
      ['inventory:adjust', 'decrease 5'],
      ['inventory:adjust', { productId: ID, extra: { deep: true } }],
    ] as const) {
      expect(await bridge.invoke(channel, ...args)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    }
    expect(bridge.calls).toHaveLength(0);
  });

  it('needs a session, and forgets one the API ended', async () => {
    const signedOut = setup({ signedIn: false });
    expect(await signedOut.invoke('inventory:overview', {})).toMatchObject({ code: 'UNAUTHENTICATED' });
    expect(signedOut.calls).toHaveLength(0);
    const ended = setup({ response: { success: false, code: 'UNAUTHENTICATED', message: 'ended' } });
    await ended.invoke('inventory:movements', {});
    expect(ended.api.hasSession()).toBe(false);
  });
});
