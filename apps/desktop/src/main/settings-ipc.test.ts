import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { registerSettingsIpc, SETTINGS_CHANNELS } from './settings-ipc';

function setup(trusted = true) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  api.setSession('T'.repeat(43));
  const calls: { path: string; method: string; body?: unknown }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
    return { success: true, message: 'ok', data: {} } as never;
  });
  registerSettingsIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => trusted);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<{ success: boolean; code?: string }>;
  return { calls, invoke, handlers };
}

describe('settings IPC bridge', () => {
  it('reads and saves through the API with the session', async () => {
    const bridge = setup();
    expect([...bridge.handlers.keys()].sort()).toEqual([...SETTINGS_CHANNELS].sort());
    await bridge.invoke('settings:get');
    await bridge.invoke('settings:save', { business: { name: 'Shop' }, app: { sales: {} } });
    expect(bridge.calls).toEqual([{ path: '/settings', method: 'GET', body: undefined }, { path: '/settings', method: 'PUT', body: { business: { name: 'Shop' }, app: { sales: {} } } }]);
  });

  it('refuses odd shapes, oversized bodies and untrusted senders', async () => {
    const bridge = setup();
    expect(await bridge.invoke('settings:save', 'x')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('settings:save', { business: {}, app: {}, extra: 1 })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('settings:save', { business: { logoDataUrl: 'A'.repeat(500_000) }, app: {} })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(0);
    const untrusted = setup(false);
    expect(await untrusted.invoke('settings:get')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(untrusted.calls).toHaveLength(0);
  });
});
