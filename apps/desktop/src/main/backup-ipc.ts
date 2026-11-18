import { randomBytes } from 'node:crypto';
import { basename } from 'node:path';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { z } from 'zod';
import type { ApiFailure, ApiResponse, BackupHistoryDto, BackupStatusDto, BackupSummaryDto, RestoreJobDto, RestorePreflightDto } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';
import { deriveKey, recoveryPasswordProblem, saveKey, type Protector, type StoredKey } from './backup-key.js';

/**
 * Backup channels. Fixed channels, sender-checked, arguments shape-checked. Paths never come from the page:
 * the USB folder and a backup file are chosen in native dialogs here, and the page only gets back a file
 * name and an opaque handle. The recovery password passes through main once, to derive the key (kept only
 * protected by Windows) or to open a backup for a restore check; it is never stored or logged.
 */
export const BACKUP_CHANNELS = [
  'backup:status', 'backup:list', 'backup:history', 'backup:run', 'backup:verify', 'backup:settings', 'backup:set-recovery-password',
  'backup:choose-usb', 'backup:clear-usb', 'backup:copy-usb', 'backup:choose-file', 'backup:preflight', 'backup:restore', 'backup:restore-job', 'backup:recover',
] as const;

export interface BackupDesktop {
  /** Shows a folder picker; returns the chosen folder or null. */
  chooseFolder(): Promise<string | null>;
  /** Shows a file picker for .posbk files; returns the chosen file or null. */
  chooseFile(): Promise<string | null>;
  /** Folder where the protected key is kept (Electron userData). */
  keyFolder: string;
  protector: Protector;
  /** Hands the key to the API process (over the private parent-child channel). */
  sendKey(key: StoredKey): void;
  /** How the current key is stored, for the status screen. */
  keyStorage(): 'windows' | 'session-only' | 'none';
  setKeyStorage(storage: 'windows' | 'session-only'): void;
  /** Sends the key again (the API process restarted or has not received it yet). */
  resendKey(): void;
}

const refused = (message = 'This request was not accepted.'): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message });
const backupId = z.string().regex(/^[a-z0-9-]{10,80}$/);
const settings = z.object({
  schedule: z.object({ enabled: z.boolean().optional(), time: z.string().max(5).optional() }).strict().optional(),
  retention: z.object({ daily: z.number().int().optional(), monthly: z.number().int().optional() }).strict().optional(),
}).strict();
const preflightInput = z.union([
  z.object({ backupId, password: z.string().min(1).max(128).optional() }).strict(),
  z.object({ handle: z.string().regex(/^[a-f0-9]{32}$/), password: z.string().min(1).max(128).optional() }).strict(),
]);

export function registerBackupIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean, desktop: BackupDesktop): void {
  // Files chosen in the dialog, by handle; the page never sees or sends a path.
  const chosenFiles = new Map<string, string>();

  const call = async <T>(path: string, init: { method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'; body?: unknown; session?: boolean } = {}): Promise<ApiResponse<T>> => {
    if (init.session !== false && !api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...(init.method ? { method: init.method as 'GET' } : {}), ...(init.body !== undefined ? { body: init.body } : {}), withSession: init.session !== false });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  const handle = (channel: (typeof BACKUP_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown> | { success: true; message: string; data: unknown }>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };

  handle('backup:status', async () => {
    let result = await call<BackupStatusDto>('/backups/status');
    if (result.success && !result.data.keyReady && desktop.keyStorage() !== 'none') {
      desktop.resendKey();
      await new Promise((resolve) => setTimeout(resolve, 200));
      result = await call<BackupStatusDto>('/backups/status');
    }
    return result.success ? { ...result, data: { ...result.data, keyStorage: desktop.keyStorage() } } : result;
  });
  handle('backup:list', () => call<BackupSummaryDto[]>('/backups'));
  handle('backup:history', () => call<BackupHistoryDto[]>('/backups/history?limit=50'));
  handle('backup:run', () => call<BackupSummaryDto>('/backups', { method: 'POST' }));
  handle('backup:verify', async (id, level) => {
    const parsedId = backupId.safeParse(id);
    const parsedLevel = z.enum(['integrity', 'restore-test']).safeParse(level);
    return parsedId.success && parsedLevel.success ? call<BackupSummaryDto>(`/backups/${parsedId.data}/verify`, { method: 'POST', body: { level: parsedLevel.data } }) : refused();
  });
  handle('backup:settings', async (input) => {
    const parsed = settings.safeParse(input);
    return parsed.success ? call('/backups/settings', { method: 'PUT', body: parsed.data }) : refused();
  });

  handle('backup:set-recovery-password', async (password, confirm) => {
    if (typeof password !== 'string' || typeof confirm !== 'string') return refused();
    // Only the signed-in owner may set it.
    const me = await call('/auth/me');
    if (!me.success) return me;
    const problem = recoveryPasswordProblem(password, confirm);
    if (problem) return { success: false, code: 'VALIDATION_ERROR', message: problem, errors: [{ path: 'password', message: problem }] };
    const key = await deriveKey(password);
    const storage = await saveKey(desktop.keyFolder, key, desktop.protector).catch(() => 'session-only' as const);
    desktop.setKeyStorage(storage);
    desktop.sendKey(key);
    return { success: true, message: storage === 'windows' ? 'Recovery password set. Backups can now run.' : 'Recovery password set for this session only: Windows could not protect the key, so it will be asked for again after a restart.', data: { keyId: key.keyId, keyStorage: storage } };
  });

  handle('backup:choose-usb', async () => {
    const folder = await desktop.chooseFolder();
    if (!folder) return { success: true, message: 'No folder chosen', data: null };
    return call<{ folder: string }>('/backups/usb', { method: 'POST', body: { folder } });
  });
  handle('backup:clear-usb', () => call('/backups/usb', { method: 'DELETE' }));
  handle('backup:copy-usb', () => call('/backups/usb/copy', { method: 'POST' }));

  handle('backup:choose-file', async () => {
    const file = await desktop.chooseFile();
    if (!file) return { success: true, message: 'No file chosen', data: null };
    const token = randomBytes(16).toString('hex');
    chosenFiles.set(token, file);
    return { success: true, message: 'File chosen', data: { handle: token, fileName: basename(file) } };
  });
  handle('backup:preflight', async (input) => {
    const parsed = preflightInput.safeParse(input);
    if (!parsed.success) return refused();
    if ('backupId' in parsed.data) return call<RestorePreflightDto>('/backups/restore/preflight', { method: 'POST', body: parsed.data });
    const filePath = chosenFiles.get(parsed.data.handle);
    if (!filePath) return refused('Choose the backup file again.');
    return call<RestorePreflightDto>('/backups/restore/preflight', { method: 'POST', body: { filePath, from: 'file', ...(parsed.data.password ? { password: parsed.data.password } : {}) } });
  });
  handle('backup:restore', async (token, confirmation) => {
    if (typeof token !== 'string' || !/^[a-f0-9]{48}$/.test(token) || typeof confirmation !== 'string' || confirmation.length > 20) return refused();
    return call<RestoreJobDto>('/backups/restore', { method: 'POST', body: { token, confirmation } });
  });
  // Progress stays readable after the restore has ended the session.
  handle('backup:restore-job', () => call<RestoreJobDto | null>('/backups/restore/job', { session: false }));
  handle('backup:recover', () => call('/backups/restore/recover', { method: 'POST' }));
}
