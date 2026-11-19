import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { registerReportsIpc, REPORT_CHANNELS } from './reports-ipc';

function setup(trusted = true) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  api.setSession('T'.repeat(43));
  const calls: { path: string; method: string }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET' });
    return { success: true, message: 'ok', data: {} } as never;
  });
  registerReportsIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => trusted);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<{ success: boolean; code?: string }>;
  return { calls, invoke, handlers };
}

describe('report IPC bridge', () => {
  it('registers exactly the fixed, read-only report channels', async () => {
    const bridge = setup();
    expect([...bridge.handlers.keys()].sort()).toEqual([...REPORT_CHANNELS].sort());
    for (const channel of REPORT_CHANNELS) await bridge.invoke(channel, {});
    expect(bridge.calls.every((call) => call.method === 'GET')).toBe(true);
    expect(bridge.calls.map((call) => call.path)).toContain('/reports/sales/transactions');
    expect(bridge.calls.map((call) => call.path)).toContain('/dashboard/summary');
  });

  it('passes filters as a query string and refuses untrusted senders and odd input', async () => {
    const bridge = setup();
    await bridge.invoke('reports:sales', { range: 'custom', from: '2026-11-01', to: '2026-11-18', method: 'cash' });
    expect(bridge.calls.at(-1)!.path).toBe('/reports/sales?range=custom&from=2026-11-01&to=2026-11-18&method=cash');
    expect(await bridge.invoke('reports:sales', { nested: { a: 1 } })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('reports:sales', 'range=today')).toMatchObject({ code: 'BAD_REQUEST' });
    const untrusted = setup(false);
    expect(await untrusted.invoke('dashboard:summary', {})).toMatchObject({ code: 'BAD_REQUEST' });
    expect(untrusted.calls).toHaveLength(0);
  });
});
