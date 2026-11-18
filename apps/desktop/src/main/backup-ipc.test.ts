import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { LocalApiClient } from './api-client';
import { BACKUP_CHANNELS, registerBackupIpc, type BackupDesktop } from './backup-ipc';
import { deriveKey, keyIdOf, loadKey, recoveryPasswordProblem, saveKey, type Protector, type StoredKey } from './backup-key';

/** A stand-in for Electron safeStorage: reversible, but marks that it was used. */
const protector: Protector = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`protected:${Buffer.from(text).toString('base64')}`),
  decryptString: (data) => Buffer.from(data.toString().replace('protected:', ''), 'base64').toString(),
};

async function setup(options: { file?: string | null; folder?: string | null; trusted?: boolean } = {}) {
  const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => Promise<unknown>>();
  const api = new LocalApiClient({ port: 4399, clientSecret: 's'.repeat(43) });
  api.setSession('T'.repeat(43));
  const calls: { path: string; method: string; body: unknown; withSession: boolean | undefined }[] = [];
  vi.spyOn(api, 'request').mockImplementation(async (path, init) => {
    calls.push({ path, method: init?.method ?? 'GET', body: init?.body, withSession: init?.withSession });
    return { success: true, message: 'ok', data: path === '/backups/status' ? { keyReady: true } : {} } as never;
  });
  const sent: StoredKey[] = [];
  let storage: 'windows' | 'session-only' | 'none' = 'none';
  const keyFolder = await fs.mkdtemp(join(tmpdir(), 'pos-key-'));
  const desktop: BackupDesktop = {
    chooseFolder: async () => (options.folder === undefined ? 'E:\\MedStock backups' : options.folder),
    chooseFile: async () => (options.file === undefined ? 'E:\\MedStock backups\\drug-store\\ds-daily-20261118-200000-abcdef.posbk' : options.file),
    keyFolder, protector,
    sendKey: (key) => sent.push(key),
    keyStorage: () => storage,
    setKeyStorage: (value) => { storage = value; },
    resendKey: () => undefined,
  };
  registerBackupIpc({ handle: (channel: string, handler: never) => handlers.set(channel, handler) } as never, api, () => options.trusted ?? true, desktop);
  const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)!({} as IpcMainInvokeEvent, ...args) as Promise<{ success: boolean; code?: string; data?: unknown; message?: string }>;
  return { api, calls, invoke, handlers, sent, keyFolder, storage: () => storage };
}

describe('backup IPC bridge', () => {
  it('registers exactly the fixed backup channels', async () => {
    expect([...(await setup()).handlers.keys()].sort()).toEqual([...BACKUP_CHANNELS].sort());
  });

  it('refuses untrusted senders', async () => {
    const bridge = await setup({ trusted: false });
    expect(await bridge.invoke('backup:run')).toMatchObject({ success: false, code: 'BAD_REQUEST' });
    expect(bridge.calls).toHaveLength(0);
  });

  it('takes the USB folder and the backup file only from native dialogs; the page gets a handle, never a path', async () => {
    const bridge = await setup();
    await bridge.invoke('backup:choose-usb');
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/usb', method: 'POST', body: { folder: 'E:\\MedStock backups' } });
    const chosen = await bridge.invoke('backup:choose-file');
    const data = chosen.data as { handle: string; fileName: string };
    expect(data.fileName).toBe('ds-daily-20261118-200000-abcdef.posbk');
    expect(JSON.stringify(chosen)).not.toContain('E:\\');
    await bridge.invoke('backup:preflight', { handle: data.handle, password: 'Recovery-Pass-2026' });
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/restore/preflight', body: { filePath: expect.stringContaining('.posbk'), from: 'file', password: 'Recovery-Pass-2026' } });
    // A path or an unknown handle from the page is refused.
    expect(await bridge.invoke('backup:preflight', { filePath: 'C:\\Windows\\win.ini' })).toMatchObject({ code: 'BAD_REQUEST' });
    expect(await bridge.invoke('backup:preflight', { handle: 'a'.repeat(32) })).toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('checks arguments before calling the API', async () => {
    const bridge = await setup();
    for (const [channel, ...args] of [
      ['backup:verify', '../../etc', 'integrity'],
      ['backup:verify', 'ds-daily-20261118-200000-abcdef', 'delete'],
      ['backup:restore', 'not-a-token', 'RESTORE'],
      ['backup:settings', { schedule: { time: '20:00' }, extra: true }],
    ] as const) {
      expect(await bridge.invoke(channel, ...args)).toMatchObject({ code: 'BAD_REQUEST' });
    }
    expect(bridge.calls).toHaveLength(0);
  });

  it('reads restore progress without needing the session (a restore ends it)', async () => {
    const bridge = await setup();
    bridge.api.setSession(null);
    await bridge.invoke('backup:restore-job');
    expect(bridge.calls.at(-1)).toMatchObject({ path: '/backups/restore/job', withSession: false });
  });

  it('sets the recovery password: derives the key in main, stores it protected, hands it to the API', async () => {
    const bridge = await setup();
    expect(await bridge.invoke('backup:set-recovery-password', 'short', 'short')).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    const result = await bridge.invoke('backup:set-recovery-password', 'Recovery-Pass-2026', 'Recovery-Pass-2026');
    expect(result).toMatchObject({ success: true, data: { keyStorage: 'windows' } });
    expect(bridge.sent).toHaveLength(1);
    expect(bridge.storage()).toBe('windows');
    // Neither the password nor the raw key is written to disk; the stored key reloads.
    const stored = await fs.readFile(join(bridge.keyFolder, 'backup-key.json'), 'utf8');
    expect(stored).not.toContain('Recovery-Pass-2026');
    expect(stored).not.toContain(bridge.sent[0]!.kek.toString('base64'));
    const loaded = await loadKey(bridge.keyFolder, protector);
    expect(loaded?.keyId).toBe(bridge.sent[0]!.keyId);
    // The page gets the key id and how it is stored, never the key.
    expect(JSON.stringify(result)).not.toContain(bridge.sent[0]!.kek.toString('base64'));
  });
});

describe('backup key', () => {
  it('requires a strong recovery password', () => {
    expect(recoveryPasswordProblem('short1A!', 'short1A!')).toMatch(/12/);
    expect(recoveryPasswordProblem('alllowercaseletters', 'alllowercaseletters')).toMatch(/three/);
    expect(recoveryPasswordProblem('Recovery-Pass-2026', 'Recovery-Pass-2025')).toMatch(/match/);
    expect(recoveryPasswordProblem('Recovery-Pass-2026', 'Recovery-Pass-2026')).toBeNull();
  });

  it('derives keys the same way as the API (scrypt, NFKC), with a fresh salt each time', async () => {
    const a = await deriveKey('Recovery-Pass-2026', { N: 2 ** 14, r: 8, p: 1 });
    const b = await deriveKey('Recovery-Pass-2026', { N: 2 ** 14, r: 8, p: 1 });
    expect(a.kdf.salt).not.toBe(b.kdf.salt);
    expect(a.keyId).toBe(keyIdOf(a.kek));
    expect(a.kek).toHaveLength(32);
  });

  it('keeps the key only for the session when Windows protection is unavailable', async () => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-key-'));
    const key = await deriveKey('Recovery-Pass-2026', { N: 2 ** 14, r: 8, p: 1 });
    expect(await saveKey(folder, key, { ...protector, isEncryptionAvailable: () => false })).toBe('session-only');
    await expect(fs.readdir(folder)).resolves.toEqual([]);
  });
});
