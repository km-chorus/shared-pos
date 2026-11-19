import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { registerSalesIpc, SALES_CHANNELS } from './sales-ipc';

const ID = '3f2b8c1e-4a5d-4e6f-8a9b-0c1d2e3f4a5b';
const body = { clientRequestId: ID, lines: [{ productId: ID, quantity: 2 }], payment: { method: 'cash', amountReceived: '20' }, expectedTotal: '19.00' };

function setup(trusted = true) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  api.setSession('T'.repeat(43));
  const calls: { path: string; method: string; body: unknown }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
    return { success: true, message: 'ok', data: {} } as never;
  });
  registerSalesIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => trusted);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<{ success: boolean; code?: string }>;
  return { calls, invoke, handlers };
}

describe('sales IPC bridge', () => {
  it('registers exactly the fixed sales channels and refuses untrusted senders', async () => {
    expect([...setup().handlers.keys()].sort()).toEqual([...SALES_CHANNELS].sort());
    const untrusted = setup(false);
    expect(await untrusted.invoke('sales:complete', body)).toMatchObject({ code: 'BAD_REQUEST' });
    expect(untrusted.calls).toHaveLength(0);
  });

  it('sends a checkout as what is sold and how it was paid, never prices or costs', async () => {
    const bridge = setup();
    await bridge.invoke('sales:complete', body);
    await bridge.invoke('sales:list', { from: '2026-11-01', page: 2 });
    await bridge.invoke('sales:get', ID);
    expect(bridge.calls.map((call) => `${call.method} ${call.path}`)).toEqual(['POST /sales', 'GET /sales?from=2026-11-01&page=2', `GET /sales/${ID}`]);
    for (const bad of [{ ...body, lines: [{ productId: ID, quantity: 1, unitPrice: '0.01' }] }, { ...body, cashierId: ID }, { ...body, clientRequestId: 'sale-1' }, { ...body, lines: [] }]) {
      expect(await bridge.invoke('sales:complete', bad)).toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(await bridge.invoke('sales:get', '../inventory')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(3);
  });
});
