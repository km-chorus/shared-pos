import type { ApiFailure, BackupSummaryDto, CloudBackupDto, CloudStatusDto, RestorePreflightDto } from '@pos/shared-types';
import type { ApiResult } from './productsApi.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's Google Drive API: typed calls through window.pos.cloud. Sign-in happens in the owner's own
 * browser; the page only ever receives statuses and lists, never a token, a client secret or a Drive address.
 */

type Bridge = Window['pos']['cloud'];
const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Google Drive backups are only available inside the desktop app.' };

async function call<T>(run: (bridge: Bridge) => Promise<{ success: true; message: string; data: T } | ApiFailure>): Promise<ApiResult<T> & { message?: string }> {
  const bridge = typeof window !== 'undefined' ? window.pos?.cloud : undefined;
  if (!bridge) return { ok: false, failure: NO_BRIDGE };
  const result = await run(bridge);
  if (result.success) return { ok: true, data: result.data, message: result.message };
  if (result.code === 'UNAUTHENTICATED') notifySessionEnded();
  return { ok: false, failure: result };
}

export const cloudApi = {
  status: () => call<CloudStatusDto>((bridge) => bridge.status()),
  connect: () => call<CloudStatusDto>((bridge) => bridge.connect()),
  cancelConnect: () => call<null>((bridge) => bridge.cancelConnect()),
  disconnect: () => call<null>((bridge) => bridge.disconnect()),
  upload: (backupId?: string) => call<CloudStatusDto>((bridge) => bridge.upload(backupId)),
  retry: () => call<CloudStatusDto>((bridge) => bridge.retry()),
  list: () => call<CloudBackupDto[]>((bridge) => bridge.list()),
  preflight: (fileId: string, password?: string) => call<RestorePreflightDto>((bridge) => bridge.preflight(fileId, password)),
};

type Tone = 'success' | 'warning' | 'danger' | 'neutral';

/* ---------- Words for statuses (shared by the card and tested) ---------- */

/** The connection badge. "Connected" only when the API says Google accepted the stored access. */
export function cloudStateLabel(status: CloudStatusDto): { label: string; tone: Tone } {
  switch (status.state) {
    case 'connected':
      if (status.lastError?.kind === 'quota') return { label: 'Drive full', tone: 'danger' };
      if (status.failed > 0) return { label: 'Upload problem', tone: 'warning' };
      return { label: 'Connected', tone: 'success' };
    case 'reconnect-needed': return { label: 'Reconnect needed', tone: 'danger' };
    case 'disconnected': return { label: 'Not connected', tone: 'neutral' };
    default: return { label: 'Not set up', tone: 'neutral' };
  }
}

/** A backup's Google Drive column. Pending and failed are never shown as done. */
export function cloudUploadLabel(status: BackupSummaryDto['cloud']['status']): { label: string; tone: Tone } {
  switch (status) {
    case 'uploaded': return { label: 'On Drive', tone: 'success' };
    case 'uploading': return { label: 'Uploading', tone: 'warning' };
    case 'pending': return { label: 'Drive upload pending', tone: 'warning' };
    case 'failed': return { label: 'Drive upload failed', tone: 'danger' };
    default: return { label: 'Not on Drive', tone: 'neutral' };
  }
}

/** Upload progress as a whole percentage (0 to 100), or null when nothing is uploading. */
export function uploadPercent(progress: CloudStatusDto['progress']): number | null {
  if (!progress || progress.totalBytes <= 0) return null;
  return Math.min(100, Math.max(0, Math.floor((progress.sentBytes / progress.totalBytes) * 100)));
}

/** Google Drive's storage, e.g. "3.1 GB of 15.0 GB used". Unlimited or unknown limits say so. */
export function quotaText(quota: CloudStatusDto['quota'], format: (bytes: number) => string): string | null {
  if (!quota || quota.usage === null) return null;
  return quota.limit === null ? `${format(quota.usage)} used` : `${format(quota.usage)} of ${format(quota.limit)} used`;
}

/** Whether the screen should keep checking for changes (an upload is waiting or running). */
export function cloudIsBusy(status: CloudStatusDto | null): boolean {
  return Boolean(status && status.state === 'connected' && (status.progress || status.pending > 0));
}
