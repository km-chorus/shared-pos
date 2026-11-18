import type { ApiFailure, BackupStatusDto, BackupSummaryDto, RestoreJobDto, VerificationLevel } from '@pos/shared-types';
import type { ApiResult } from './productsApi.js';
import { notifySessionEnded } from './session.js';

/**
 * The renderer's backup API: typed calls through window.pos.backup. The page never handles a file path or a
 * key: folders and files are chosen in native dialogs in the main process, and the recovery password goes
 * straight to main, which keeps only the derived key, protected by Windows.
 */

type Bridge = Window['pos']['backup'];
const NO_BRIDGE: ApiFailure = { success: false, code: 'NO_BRIDGE', message: 'Backups are only available inside the desktop app.' };

async function call<T>(run: (bridge: Bridge) => Promise<{ success: true; data: T } | ApiFailure>, options: { sessionCheck?: boolean } = {}): Promise<ApiResult<T>> {
  const bridge = typeof window !== 'undefined' ? window.pos?.backup : undefined;
  if (!bridge) return { ok: false, failure: NO_BRIDGE };
  const result = await run(bridge);
  if (result.success) return { ok: true, data: result.data };
  if (result.code === 'UNAUTHENTICATED' && options.sessionCheck !== false) notifySessionEnded();
  return { ok: false, failure: result };
}

export const backupApi = {
  status: () => call<BackupStatusDto>((bridge) => bridge.status()),
  list: () => call<BackupSummaryDto[]>((bridge) => bridge.list()),
  history: () => call((bridge) => bridge.history()),
  run: () => call<BackupSummaryDto>((bridge) => bridge.run()),
  verify: (id: string, level: 'integrity' | 'restore-test') => call<BackupSummaryDto>((bridge) => bridge.verify(id, level)),
  saveSettings: (settings: { schedule?: { enabled?: boolean; time?: string }; retention?: { daily?: number; monthly?: number } }) => call((bridge) => bridge.saveSettings(settings)),
  setRecoveryPassword: (password: string, confirm: string) => call((bridge) => bridge.setRecoveryPassword(password, confirm)),
  chooseUsbFolder: () => call((bridge) => bridge.chooseUsbFolder()),
  clearUsbFolder: () => call((bridge) => bridge.clearUsbFolder()),
  copyToUsb: () => call((bridge) => bridge.copyToUsb()),
  chooseFile: () => call((bridge) => bridge.chooseFile()),
  preflight: (source: { backupId: string } | { handle: string }, password?: string) => call((bridge) => bridge.preflight(source, password)),
  restore: (token: string, confirmation: string) => call<RestoreJobDto>((bridge) => bridge.restore(token, confirmation)),
  // Readable after the restore has ended the session: don't treat "signed out" as an error here.
  restoreJob: () => call<RestoreJobDto | null>((bridge) => bridge.restoreJob(), { sessionCheck: false }),
  recover: () => call((bridge) => bridge.recover()),
};

/* ---------- Words for statuses (shared by the cards and tested) ---------- */

export const VERIFICATION_LABELS: Record<VerificationLevel, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral'; detail: string }> = {
  created: { label: 'Created', tone: 'warning', detail: 'Written, not yet checked.' },
  'integrity-verified': { label: 'Verified', tone: 'success', detail: 'Checksum, tamper check and contents all pass.' },
  'restore-tested': { label: 'Restore-tested', tone: 'success', detail: 'Also restored into a test database and checked.' },
  failed: { label: 'Failed check', tone: 'danger', detail: 'This backup is damaged and can\'t be used.' },
};

export function usbLabel(status: BackupSummaryDto['usb']['status']): { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' } {
  switch (status) {
    case 'copied': return { label: 'On USB', tone: 'success' };
    case 'pending': return { label: 'USB copy pending', tone: 'warning' };
    case 'failed': return { label: 'USB copy failed', tone: 'danger' };
    default: return { label: 'Not on USB', tone: 'neutral' };
  }
}

export function kindLabel(kind: BackupSummaryDto['kind'], trigger: BackupSummaryDto['trigger']): string {
  if (kind === 'pre-restore') return 'Safety copy before a restore';
  if (kind === 'monthly') return 'Monthly archive';
  return trigger === 'scheduled' ? 'Daily (scheduled)' : 'Daily (manual)';
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
}

/** Same rules as main's recoveryPasswordProblem(), so mistakes show before anything is sent. */
export function recoveryPasswordProblem(password: string, confirm: string): string | null {
  if (password.length < 12) return 'Use at least 12 characters.';
  if (password.length > 128) return 'Use 128 characters or fewer.';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((pattern) => pattern.test(password)).length;
  if (kinds < 3) return 'Mix at least three of: lower-case, upper-case, numbers, symbols.';
  if (password !== confirm) return 'The two passwords do not match.';
  return null;
}
