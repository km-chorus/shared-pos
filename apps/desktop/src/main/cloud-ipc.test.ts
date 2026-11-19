import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import type { Protector } from './backup-key';
import { CLOUD_CHANNELS, registerCloudIpc, type CloudDesktop } from './cloud-ipc';
import * as oauth from './google-oauth';

vi.mock('./google-oauth', async (original) => ({
  ...(await original<typeof import('./google-oauth')>()),
  authorize: vi.fn(),
  revoke: vi.fn(),
}));

const protector: Protector = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`protected:${Buffer.from(text).toString('base64')}`),
  decryptString: (data) => Buffer.from(data.toString().replace('protected:', ''), 'base64').toString(),
};

const connectedStatus = { state: 'connected', account: { email: 'owner@example.com', name: 'Owner' }, pending: 0, failed: 0, uploaded: 0 };

async function setup(options: { trusted?: boolean; configured?: boolean; signedIn?: boolean; apiState?: string } = {}) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  if (options.signedIn ?? true) api.setSession('T'.repeat(43));
  const calls: { path: string; method: string; body: unknown }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body });
    if (path === '/backups/cloud/status') return { success: true, message: 'ok', data: { ...connectedStatus, state: options.apiState ?? 'connected' } } as never;
    return { success: true, message: 'ok', data: {} } as never;
  });
  const sent: (string | null)[] = [];
  let token: string | null = null;
  const tokenFolder = await fs.mkdtemp(join(tmpdir(), 'pos-cloud-'));
  const desktop: CloudDesktop = {
    config: options.configured === false ? null : oauth.oauthConfig('123-test.apps.googleusercontent.com'),
    openBrowser: vi.fn(async () => undefined),
    tokenFolder, protector,
    sendToApi: (value) => sent.push(value),
    currentToken: () => token,
    setCurrentToken: (value) => { token = value; },
  };
  registerCloudIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => options.trusted ?? true, desktop);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<{ success: boolean; code?: string; data?: unknown; message?: string }>;
  return { api, calls, invoke, handlers, sent, tokenFolder, token: () => token, setToken: (value: string | null) => { token = value; } };
}

beforeEach(() => {
  vi.mocked(oauth.authorize).mockReset();
  vi.mocked(oauth.revoke).mockReset();
});

describe('Google Drive IPC bridge', () => {
  it('registers exactly the fixed cloud channels', async () => {
    expect([...(await setup()).handlers.keys()].sort()).toEqual([...CLOUD_CHANNELS].sort());
  });

  it('refuses untrusted senders without calling the API or opening a browser', async () => {
    const bridge = await setup({ trusted: false });
    for (const channel of CLOUD_CHANNELS) expect(await bridge.invoke(channel)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(0);
    expect(oauth.authorize).not.toHaveBeenCalled();
  });

  it('needs a signed-in owner', async () => {
    const bridge = await setup({ signedIn: false });
    expect(await bridge.invoke('cloud:status')).toMatchObject({ success: false, code: 'UNAUTHENTICATED' });
    expect(await bridge.invoke('cloud:connect')).toMatchObject({ success: false, code: 'UNAUTHENTICATED' });
    expect(oauth.authorize).not.toHaveBeenCalled();
  });

  it('says plainly when no OAuth client is configured, and never pretends to connect', async () => {
    const bridge = await setup({ configured: false });
    expect(await bridge.invoke('cloud:connect')).toMatchObject({ success: false, code: 'CLOUD_NOT_CONFIGURED' });
    expect(oauth.authorize).not.toHaveBeenCalled();
    expect(bridge.sent).toEqual([]);
  });

  it('connects: stores the token protected, gives it to the API process, and returns only the status to the page', async () => {
    vi.mocked(oauth.authorize).mockResolvedValue({ refreshToken: 'refresh-secret-xyz' });
    const bridge = await setup();
    const result = await bridge.invoke('cloud:connect');
    expect(result).toMatchObject({ success: true, message: 'Google Drive connected.', data: { state: 'connected' } });
    expect(JSON.stringify(result)).not.toContain('refresh-secret-xyz');
    expect(bridge.sent).toEqual(['refresh-secret-xyz']);
    expect(bridge.token()).toBe('refresh-secret-xyz');
    expect(await oauth.loadRefreshToken(bridge.tokenFolder, protector)).toBe('refresh-secret-xyz');
    // Never sent over HTTP to the API.
    expect(JSON.stringify(bridge.calls)).not.toContain('refresh-secret-xyz');
  });

  it('reports a cancelled or failed sign-in without storing anything', async () => {
    const bridge = await setup();
    vi.mocked(oauth.authorize).mockRejectedValueOnce(new oauth.OAuthCancelled('Google Drive access was not granted.'));
    expect(await bridge.invoke('cloud:connect')).toMatchObject({ success: false, code: 'CLOUD_CONNECT_CANCELLED' });
    vi.mocked(oauth.authorize).mockRejectedValueOnce(new oauth.OAuthFailed('state check failed'));
    expect(await bridge.invoke('cloud:connect')).toMatchObject({ success: false, code: 'CLOUD_CONNECT_FAILED' });
    expect(bridge.sent).toEqual([]);
    expect(await oauth.loadRefreshToken(bridge.tokenFolder, protector)).toBeNull();
  });

  it('allows one sign-in at a time and can cancel it', async () => {
    let signal: AbortSignal | undefined;
    vi.mocked(oauth.authorize).mockImplementation((options) => new Promise((_, reject) => {
      signal = options.signal;
      options.signal?.addEventListener('abort', () => reject(new oauth.OAuthCancelled('Connecting Google Drive was cancelled.')));
    }));
    const bridge = await setup();
    const first = bridge.invoke('cloud:connect');
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(await bridge.invoke('cloud:connect')).toMatchObject({ success: false, code: 'CLOUD_CONNECT_IN_PROGRESS' });
    await bridge.invoke('cloud:cancel-connect');
    expect(signal?.aborted).toBe(true);
    expect(await first).toMatchObject({ success: false, code: 'CLOUD_CONNECT_CANCELLED' });
  });

  it('disconnects: revokes at Google, deletes the stored token and tells the API to forget it', async () => {
    vi.mocked(oauth.revoke).mockResolvedValue(true);
    const bridge = await setup();
    await oauth.saveRefreshToken(bridge.tokenFolder, 'refresh-abc', protector);
    bridge.setToken('refresh-abc');
    expect(await bridge.invoke('cloud:disconnect')).toMatchObject({ success: true });
    expect(oauth.revoke).toHaveBeenCalledWith(expect.anything(), 'refresh-abc');
    expect(bridge.token()).toBeNull();
    expect(bridge.sent).toEqual([null]);
    expect(await oauth.loadRefreshToken(bridge.tokenFolder, protector)).toBeNull();
  });

  it('still forgets the token locally when Google cannot be reached to revoke it', async () => {
    vi.mocked(oauth.revoke).mockResolvedValue(false);
    const bridge = await setup();
    bridge.setToken('refresh-abc');
    const result = await bridge.invoke('cloud:disconnect');
    expect(result).toMatchObject({ success: true });
    expect(result.message).toMatch(/third-party access/);
    expect(bridge.sent).toEqual([null]);
  });

  it('gives the token again when the API restarted and lost it', async () => {
    const bridge = await setup({ apiState: 'disconnected' });
    bridge.setToken('refresh-abc');
    await bridge.invoke('cloud:status');
    expect(bridge.sent).toEqual(['refresh-abc']);
  });

  it('validates the page\'s arguments before calling the API', async () => {
    const bridge = await setup();
    expect(await bridge.invoke('cloud:upload', '../../etc')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('cloud:upload', 42)).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('cloud:preflight', 'bad id!')).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('cloud:preflight', '1AbCdEfGhIjKlMnOp', 'x'.repeat(200))).toMatchObject({ code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(0);

    await bridge.invoke('cloud:upload', 'ds-daily-20261118-200000-abcdef');
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/cloud/upload', method: 'POST', body: { backupId: 'ds-daily-20261118-200000-abcdef' } });
    await bridge.invoke('cloud:retry');
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/cloud/retry', method: 'POST' });
    await bridge.invoke('cloud:list');
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/cloud/backups', method: 'GET' });
    await bridge.invoke('cloud:preflight', '1AbCdEfGhIjKlMnOp', 'recovery pass');
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/cloud/restore/preflight', method: 'POST', body: { fileId: '1AbCdEfGhIjKlMnOp', password: 'recovery pass' } });
  });
});
