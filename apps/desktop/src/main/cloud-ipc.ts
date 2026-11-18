import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import type { ApiFailure, ApiResponse, CloudBackupDto, CloudStatusDto, RestorePreflightDto } from '@pos/shared-types';
import type { LocalApiClient } from './api-client.js';
import type { Protector } from './backup-key.js';
import { authorize, deleteRefreshToken, OAuthCancelled, revoke, saveRefreshToken, type OAuthConfig } from './google-oauth.js';

/**
 * Google Drive channels. The page can ask to connect, disconnect, upload, retry, list and restore; it never
 * sees a token, a client secret or a Drive address. Sign-in happens in the owner's browser; the refresh token
 * goes from Google to main to the API process, and is stored only protected by Windows.
 */
export const CLOUD_CHANNELS = ['cloud:status', 'cloud:connect', 'cloud:cancel-connect', 'cloud:disconnect', 'cloud:upload', 'cloud:retry', 'cloud:list', 'cloud:preflight'] as const;

export interface CloudDesktop {
  /** Null when no OAuth client is configured. */
  config: OAuthConfig | null;
  /** Opens a URL in the owner's normal browser (only Google's sign-in page). */
  openBrowser(url: string): Promise<void>;
  tokenFolder: string;
  protector: Protector;
  /** Hands the refresh token to the API process; null tells it to forget the connection. */
  sendToApi(refreshToken: string | null): void;
  /** The refresh token held in memory for this run (to revoke on disconnect, and resend if the API restarts). */
  currentToken(): string | null;
  setCurrentToken(token: string | null): void;
}

const refused = (message = 'This request was not accepted.'): ApiFailure => ({ success: false, code: 'BAD_REQUEST', message });

export function registerCloudIpc(ipc: Pick<IpcMain, 'handle'>, api: LocalApiClient, isTrustedSender: (event: IpcMainInvokeEvent) => boolean, desktop: CloudDesktop): void {
  let connecting: AbortController | null = null;

  const call = async <T>(path: string, init: { method?: 'GET' | 'POST'; body?: unknown } = {}): Promise<ApiResponse<T>> => {
    if (!api.hasSession()) return { success: false, code: 'UNAUTHENTICATED', message: 'Sign in to continue.' };
    const result = await api.request<T>(path, { ...init, withSession: true });
    if (!result.success && result.code === 'UNAUTHENTICATED') api.setSession(null);
    return result;
  };
  const handle = (channel: (typeof CLOUD_CHANNELS)[number], handler: (...args: unknown[]) => Promise<ApiResponse<unknown> | { success: true; message: string; data: unknown }>) => {
    ipc.handle(channel, async (event, ...args: unknown[]) => (isTrustedSender(event) ? handler(...args) : refused()));
  };

  handle('cloud:status', async () => {
    let result = await call<CloudStatusDto>('/backups/cloud/status');
    // The API restarted without the token: give it again.
    if (result.success && result.data.state === 'disconnected' && desktop.currentToken()) {
      desktop.sendToApi(desktop.currentToken());
      await new Promise((resolve) => setTimeout(resolve, 200));
      result = await call<CloudStatusDto>('/backups/cloud/status');
    }
    return result;
  });

  handle('cloud:connect', async () => {
    if (!desktop.config) return { success: false, code: 'CLOUD_NOT_CONFIGURED', message: 'Google Drive is not configured for this installation. See GOOGLE_DRIVE_SETUP.md.' };
    const me = await call('/auth/me');
    if (!me.success) return me;
    if (connecting) return { success: false, code: 'CLOUD_CONNECT_IN_PROGRESS', message: 'A Google sign-in is already open in your browser.' };
    connecting = new AbortController();
    try {
      const { refreshToken } = await authorize({ config: desktop.config, openBrowser: desktop.openBrowser, signal: connecting.signal });
      const storage = await saveRefreshToken(desktop.tokenFolder, refreshToken, desktop.protector).catch(() => 'session-only' as const);
      desktop.setCurrentToken(refreshToken);
      desktop.sendToApi(refreshToken);
      await new Promise((resolve) => setTimeout(resolve, 200));
      const status = await call<CloudStatusDto>('/backups/cloud/status');
      return status.success
        ? { success: true, message: storage === 'windows' ? 'Google Drive connected.' : 'Google Drive connected for this session only: Windows could not protect the access, so you will be asked again after a restart.', data: status.data }
        : status;
    } catch (error) {
      if (error instanceof OAuthCancelled) return { success: false, code: 'CLOUD_CONNECT_CANCELLED', message: error.message };
      return { success: false, code: 'CLOUD_CONNECT_FAILED', message: (error as Error).message };
    } finally {
      connecting = null;
    }
  });

  handle('cloud:cancel-connect', async () => {
    connecting?.abort();
    return { success: true, message: 'Cancelled', data: null };
  });

  handle('cloud:disconnect', async () => {
    const me = await call('/auth/me');
    if (!me.success) return me;
    const token = desktop.currentToken();
    // Revoke at Google (best effort), then forget it here and in the API either way.
    const revoked = token && desktop.config ? await revoke(desktop.config, token) : false;
    await deleteRefreshToken(desktop.tokenFolder);
    desktop.setCurrentToken(null);
    desktop.sendToApi(null);
    return { success: true, message: revoked ? 'Google Drive disconnected and the app\'s access removed from your Google account.' : 'Google Drive disconnected on this computer. If the internet was off, also remove the app under your Google account\'s third-party access.', data: null };
  });

  handle('cloud:upload', async (backupId) => {
    if (backupId !== undefined && (typeof backupId !== 'string' || !/^[a-z0-9-]{10,80}$/.test(backupId))) return refused();
    return call<CloudStatusDto>('/backups/cloud/upload', { method: 'POST', body: backupId ? { backupId } : {} });
  });
  handle('cloud:retry', () => call<CloudStatusDto>('/backups/cloud/retry', { method: 'POST' }));
  handle('cloud:list', () => call<CloudBackupDto[]>('/backups/cloud/backups'));
  handle('cloud:preflight', async (fileId, password) => {
    if (typeof fileId !== 'string' || !/^[A-Za-z0-9_-]{10,200}$/.test(fileId)) return refused();
    if (password !== undefined && (typeof password !== 'string' || password.length < 1 || password.length > 128)) return refused();
    return call<RestorePreflightDto>('/backups/cloud/restore/preflight', { method: 'POST', body: { fileId, ...(password ? { password } : {}) } });
  });
}
