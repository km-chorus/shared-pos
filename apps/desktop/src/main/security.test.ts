import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { AUTH_CHANNELS, registerAuthIpc } from './auth-ipc';
import { LocalApiClient } from './api-client';
import { PRODUCT_CHANNELS, PRODUCT_PHOTO_CHANNELS } from './product-ipc';
import { INVENTORY_CHANNELS } from './inventory-ipc';
import { BACKUP_CHANNELS } from './backup-ipc';
import { CLOUD_CHANNELS } from './cloud-ipc';
import { BATCH_CHANNELS } from './batch-ipc';
import { SALES_CHANNELS } from './sales-ipc';
import { REPORT_CHANNELS } from './reports-ipc';
import { SETTINGS_CHANNELS } from './settings-ipc';
import { STAFF_CHANNELS } from './staff-ipc';
import { isTrustedRendererUrl } from './ipc-security';

const source = (path: string) => readFileSync(join(__dirname, path), 'utf8');

describe('Electron window security (static)', () => {
  const main = source('index.ts');

  it('keeps context isolation, sandboxing and web security on, and Node out of the page', () => {
    expect(main).toMatch(/contextIsolation:\s*true/);
    expect(main).toMatch(/nodeIntegration:\s*false/);
    expect(main).toMatch(/sandbox:\s*true/);
    expect(main).toMatch(/webSecurity:\s*true/);
    expect(main).not.toMatch(/nodeIntegrationInWorker|allowRunningInsecureContent|enableRemoteModule|webviewTag:\s*true/);
  });

  it('blocks new windows, navigation and webviews', () => {
    expect(main).toMatch(/setWindowOpenHandler\(\(\) => \(\{ action: 'deny' \}\)\)/);
    expect(main).toMatch(/'will-navigate'/);
    expect(main).toMatch(/'will-attach-webview'/);
  });

  it('generates a per-launch client secret and stops the API gracefully', () => {
    expect(main).toMatch(/randomBytes\(32\)/);
    expect(main).toMatch(/postMessage\(\{ type: 'shutdown' \}\)/);
    expect(main).toMatch(/API_SHUTDOWN_TIMEOUT_MS/);
  });

  it('exposes only named functions from the preload, never ipcRenderer itself', () => {
    const preload = source('../preload/index.ts');
    expect(preload).toMatch(/exposeInMainWorld\('pos'/);
    expect(preload).not.toMatch(/ipcRenderer\.(send|on|once|sendSync|postMessage)\b/);
    expect(preload).not.toMatch(/ipcRenderer[,\s]*\}?\s*\)?\s*;?\s*$/m);
    const channels = [...preload.matchAll(/ipcRenderer\.invoke\('([^']+)'/g)].map((match) => match[1]);
    expect(channels.sort()).toEqual(['runtime:get-status', ...AUTH_CHANNELS, ...PRODUCT_CHANNELS, ...PRODUCT_PHOTO_CHANNELS, ...INVENTORY_CHANNELS, ...BACKUP_CHANNELS, ...CLOUD_CHANNELS, ...BATCH_CHANNELS, ...SALES_CHANNELS, ...REPORT_CHANNELS, ...SETTINGS_CHANNELS, ...STAFF_CHANNELS].sort());
  });

  it('never stores tokens in browser storage', () => {
    for (const file of ['index.ts', 'auth-ipc.ts', 'product-ipc.ts', 'inventory-ipc.ts', 'batch-ipc.ts', 'sales-ipc.ts', 'reports-ipc.ts', 'staff-ipc.ts', 'backup-ipc.ts', 'backup-key.ts', 'cloud-ipc.ts', 'google-oauth.ts', 'api-client.ts', '../preload/index.ts']) {
      expect(source(file)).not.toMatch(/\b(localStorage|sessionStorage|indexedDB)\s*[.[]/);
    }
  });

  it('serves product photos only through pos-image:, only photo names, and only in the Supermarket edition', () => {
    expect(main).toMatch(/registerSchemesAsPrivileged\(\[\{ scheme: 'pos-image'/);
    expect(main).toMatch(/imagePath\(imageFolder\(\), /);
    expect(main).toMatch(/edition === 'supermarket' \? \{ choose: choosePhoto/);
    const html = readFileSync(join(__dirname, '../renderer/index.html'), 'utf8');
    // Not 'self': the page is loaded from file://, where 'self' would let it show any picture on the computer.
    expect(/img-src ([^;]+)/.exec(html)?.[1]).toBe('data: pos-image:');
  });

  it('does not let the page call the API directly', () => {
    const html = readFileSync(join(__dirname, '../renderer/index.html'), 'utf8');
    const csp = /Content-Security-Policy"\s*content="([^"]+)"/.exec(html)?.[1] ?? '';
    expect(csp).toMatch(/connect-src 'self'/);
    expect(csp).not.toMatch(/http:\/\/127\.0\.0\.1/);
  });
});

describe('IPC sender check', () => {
  const rendererFile = 'C:\\Program Files\\MedStock\\resources\\app.asar\\out\\renderer\\index.html';

  it('accepts only the packaged renderer page', () => {
    expect(isTrustedRendererUrl('file:///C:/Program%20Files/MedStock/resources/app.asar/out/renderer/index.html?edition=drug-store', { rendererFile })).toBe(true);
    expect(isTrustedRendererUrl('file:///C:/Users/x/Downloads/evil.html', { rendererFile })).toBe(false);
    expect(isTrustedRendererUrl('https://evil.example/', { rendererFile })).toBe(false);
    expect(isTrustedRendererUrl(undefined, { rendererFile })).toBe(false);
    expect(isTrustedRendererUrl('not a url', { rendererFile })).toBe(false);
  });

  it('accepts only the local dev server during development', () => {
    const trusted = { devServerUrl: 'http://localhost:5173/', rendererFile };
    expect(isTrustedRendererUrl('http://localhost:5173/#/pos', trusted)).toBe(true);
    expect(isTrustedRendererUrl('http://localhost:5174/', trusted)).toBe(false);
    expect(isTrustedRendererUrl('http://evil.example:5173/', trusted)).toBe(false);
  });
});

describe('auth IPC bridge', () => {
  function setup(responses: Record<string, unknown>, trusted = true) {
    const handlers = new Map<string, (event: IpcMainInvokeEvent, input?: unknown) => Promise<unknown>>();
    const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
    const calls: { path: string; init: unknown }[] = [];
    vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
      calls.push({ path, init });
      return responses[path] as never;
    });
    registerAuthIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => trusted);
    const invoke = (channel: string, input?: unknown) => handlers.get(channel)!({} as IpcMainInvokeEvent, input);
    return { api, calls, invoke, handlers };
  }

  const signedIn = { success: true, message: 'Signed in', data: { owner: { id: '1', username: 'ama', displayName: 'Ama', lastLoginAt: null }, session: { token: 'T'.repeat(43), expiresAt: '2026-11-17T20:00:00.000Z' } } };

  it('registers exactly the fixed channels', () => {
    expect([...setup({}).handlers.keys()].sort()).toEqual([...AUTH_CHANNELS].sort());
  });

  it('keeps the token in main and returns the owner without it', async () => {
    const bridge = setup({ '/auth/login': signedIn });
    const result = await bridge.invoke('auth:login', { username: 'ama', password: 'Owner-Pass-2026' });
    expect(JSON.stringify(result)).not.toContain('T'.repeat(43));
    expect(result).toMatchObject({ success: true, data: { owner: { username: 'ama' }, expiresAt: expect.any(String) } });
    expect(bridge.api.hasSession()).toBe(true);
  });

  it('refuses untrusted senders before calling the API', async () => {
    const bridge = setup({ '/auth/login': signedIn }, false);
    expect(await bridge.invoke('auth:login', { username: 'ama', password: 'x' })).toMatchObject({ success: false });
    expect(bridge.calls).toHaveLength(0);
  });

  it('refuses malformed or oversized input before calling the API', async () => {
    const bridge = setup({ '/auth/login': signedIn });
    for (const input of [null, 'ama', { username: 'ama' }, { username: 'ama', password: 'x', role: 'owner' }, { username: 'ama', password: 'x'.repeat(500) }]) {
      expect(await bridge.invoke('auth:login', input)).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    }
    expect(bridge.calls).toHaveLength(0);
  });

  it('forgets the token on logout even if the API is unreachable', async () => {
    const bridge = setup({ '/auth/login': signedIn, '/auth/logout': { success: false, code: 'API_OFFLINE', message: 'offline' } });
    await bridge.invoke('auth:login', { username: 'ama', password: 'Owner-Pass-2026' });
    await bridge.invoke('auth:logout');
    expect(bridge.api.hasSession()).toBe(false);
  });

  it('forgets the token when the API says the session ended', async () => {
    const bridge = setup({ '/auth/login': signedIn, '/auth/me': { success: false, code: 'UNAUTHENTICATED', message: 'Your session has ended.' } });
    await bridge.invoke('auth:login', { username: 'ama', password: 'Owner-Pass-2026' });
    expect(await bridge.invoke('auth:me')).toMatchObject({ success: false, code: 'UNAUTHENTICATED' });
    expect(bridge.api.hasSession()).toBe(false);
  });
});
