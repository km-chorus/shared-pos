import { useCallback, useEffect, useRef, useState } from 'react';
import { Cloud, CloudDownload, CloudUpload, DatabaseBackup, FileUp, HardDriveDownload, History, KeyRound, RefreshCw, ShieldCheck, TriangleAlert, Usb } from 'lucide-react';
import type { BackupHistoryDto, BackupStatusDto, BackupSummaryDto, CloudBackupDto, CloudStatusDto, RestoreJobDto, RestorePreflightDto } from '@pos/shared-types';
import { cloudApi, cloudIsBusy, cloudStateLabel, cloudUploadLabel, driveServiceText, networkText, quotaText, uploadPercent } from '../../../api/cloudApi.js';
import { ConfirmationDialog } from '../../../components/ui/ConfirmationDialog.js';
import { Field, Switch, TextInput } from '../../../components/ui/form/FormControls.js';
import { StatusBadge } from '../../../components/ui/StatusBadge.js';
import { formatDateTime } from '../../../lib/format.js';
import { useAuth } from '../../../auth/AuthProvider.js';
import { backupApi, formatBytes, kindLabel, recoveryPasswordProblem, usbLabel, VERIFICATION_LABELS } from '../../../api/backupApi.js';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import type { SectionFeedback } from '../useSectionDraft.js';
import { edition } from '../../../edition/edition.js';

const RESTORE_WORD = 'RESTORE';

/**
 * Backup & Restore, connected to the backup service. Every status shown here comes from the service; nothing
 * is reported as done until the service says it is. Polls while an operation runs.
 */
export function BackupSection({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [status, setStatus] = useState<BackupStatusDto | null>(null);
  const [backups, setBackups] = useState<BackupSummaryDto[]>([]);
  const [history, setHistory] = useState<BackupHistoryDto[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<SectionFeedback | null>(null);
  const [working, setWorking] = useState<string | null>(null);
  const [cloud, setCloud] = useState<CloudStatusDto | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const [statusResult, listResult, historyResult, cloudResult] = await Promise.all([backupApi.status(), backupApi.list(), backupApi.history(), cloudApi.status()]);
    // Google Drive is optional: its status failing never hides the local backups.
    if (cloudResult.ok) { setCloud(cloudResult.data); setCloudError(null); } else setCloudError(cloudResult.failure.message);
    if (!statusResult.ok) { setLoadError(statusResult.failure.message); return; }
    setLoadError(null);
    setStatus(statusResult.data);
    if (listResult.ok) setBackups(listResult.data);
    if (historyResult.ok) setHistory(historyResult.data as BackupHistoryDto[]);
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);
  // While the service is busy (a scheduled backup, a USB copy, a Drive upload), keep the screen current.
  const cloudBusy = cloudIsBusy(cloud);
  useEffect(() => {
    if (!status?.running && !cloudBusy) return undefined;
    const timer = window.setInterval(() => void refresh(), status?.running ? 1500 : 2500);
    return () => window.clearInterval(timer);
  }, [status?.running, cloudBusy, refresh]);

  const act: Act = async (label, run, success) => {
    setWorking(label);
    setFeedback(null);
    const result = await run();
    setWorking(null);
    setFeedback(result.ok ? { tone: 'success', message: success } : { tone: 'error', message: result.failure.message });
    await refresh();
  };

  if (loadError && !status) {
    return (
      <SectionFrame title="Backup & Restore" description="Copies of the store's data, so it can be recovered if this computer fails.">
        <div className="list-error" role="alert">
          <p>The backup status could not be loaded. {loadError}</p>
          <button className="button" type="button" onClick={() => void refresh()}><RefreshCw size={15} aria-hidden="true" />Try again</button>
        </div>
      </SectionFrame>
    );
  }
  if (!status) return <SectionFrame title="Backup & Restore" description="Loading…"><p className="field-hint">Loading backup status…</p></SectionFrame>;

  const latest = backups[0] ?? null;
  return (
    <SectionFrame
      title="Backup & Restore"
      description={`Encrypted copies of this ${edition.editionLabel} database, made every day on this computer and on a USB drive, so the business can be recovered if the computer fails.`}
      feedback={feedback}
      onDismissFeedback={() => setFeedback(null)}
    >
      {status.interruptedRestore && <InterruptedRestore status={status} onDone={refresh} onFeedback={setFeedback} />}
      {!status.toolsFound && (
        <div className="settings-rule is-warning" role="alert"><TriangleAlert size={18} aria-hidden="true" /><p><strong>Backups can't read the records file.</strong> Close other copies of the app and open Backup again.</p></div>
      )}

      <RecoveryPasswordCard status={status} onSaved={refresh} onFeedback={setFeedback} />

      <SettingsCard title="Backups" aside={status.running ? <StatusBadge tone="warning">{runningLabel(status.running)}</StatusBadge> : status.keyReady && status.schedule.enabled ? <StatusBadge tone="success">Automatic</StatusBadge> : <StatusBadge tone="warning">Not running</StatusBadge>}>
        <dl className="backup-facts">
          <div><dt>Last backup</dt><dd>{latest ? <>{formatDateTime(latest.createdAt)} · {formatBytes(latest.size)} <StatusBadge tone={VERIFICATION_LABELS[latest.verification.level].tone}>{VERIFICATION_LABELS[latest.verification.level].label}</StatusBadge></> : 'None yet'}</dd></div>
          <div><dt>Last verified</dt><dd>{status.lastVerified ? <>{formatDateTime(status.lastVerified.createdAt)} · {VERIFICATION_LABELS[status.lastVerified.verification.level].detail}</> : 'No verified backup yet'}</dd></div>
          <div><dt>Next scheduled</dt><dd>{!status.keyReady ? 'Waiting for a recovery password' : !status.schedule.enabled ? 'Automatic backups are off' : status.schedule.nextAt ? formatDateTime(status.schedule.nextAt) : '—'}</dd></div>
          {status.lastFailure && (!latest || status.lastFailure.at > latest.createdAt) && <div><dt>Last problem</dt><dd className="text-danger">{formatDateTime(status.lastFailure.at)}: {status.lastFailure.message}</dd></div>}
          <div><dt>Stored on this computer</dt><dd className="num">{status.storage.folder}{status.storage.freeBytes !== null ? ` · ${formatBytes(status.storage.freeBytes)} free` : ''}</dd></div>
          <div><dt>Backups kept</dt><dd>{status.counts.daily} daily · {status.counts.monthly} monthly · {status.counts.preRestore} safety copies</dd></div>
        </dl>
        <div className="backup-actions">
          <button className="button button-primary" type="button" disabled={!status.keyReady || !status.toolsFound || Boolean(status.running) || working !== null} onClick={() => void act('backup', () => backupApi.run(), 'Backup made and verified.')}>
            <DatabaseBackup size={16} strokeWidth={1.75} aria-hidden="true" />
            {working === 'backup' ? 'Backing up…' : 'Back up now'}
          </button>
          {latest && latest.verification.level !== 'failed' && (
            <button className="button" type="button" disabled={Boolean(status.running) || working !== null} onClick={() => void act('test', () => backupApi.verify(latest.id, 'restore-test'), 'The latest backup was restored into a test database and checked.')}>
              <ShieldCheck size={16} strokeWidth={1.75} aria-hidden="true" />
              {working === 'test' ? 'Testing…' : 'Test-restore latest'}
            </button>
          )}
        </div>
      </SettingsCard>

      <ScheduleCard key={`${status.schedule.time}-${status.schedule.enabled}-${status.retention.daily}-${status.retention.monthly}`} status={status} onDirtyChange={onDirtyChange} onSaved={refresh} onFeedback={setFeedback} />
      <UsbCard status={status} working={working} act={act} />
      <CloudCard cloud={cloud} loadError={cloudError} keyReady={status.keyReady} onChanged={refresh} onFeedback={setFeedback} />
      <BackupList backups={backups} history={history} busy={Boolean(status.running) || working !== null} act={act} showCloud={Boolean(cloud && cloud.state !== 'not-configured')} />
      <RestoreCard status={status} backups={backups} cloud={cloud} onFeedback={setFeedback} onChanged={refresh} />
    </SectionFrame>
  );
}

type Act = (label: string, run: () => Promise<{ ok: true } | { ok: false; failure: { message: string } }>, success: string) => Promise<void>;

function runningLabel(running: NonNullable<BackupStatusDto['running']>): string {
  const what = { backup: 'Backup running', restore: 'Restore running', verify: 'Checking a backup', 'usb-copy': 'Copying to USB' }[running.operation];
  return running.step ? `${what}: ${running.step}` : what;
}

/* ---------- Recovery password ---------- */

function RecoveryPasswordCard({ status, onSaved, onFeedback }: { status: BackupStatusDto; onSaved: () => Promise<void>; onFeedback: (feedback: SectionFeedback | null) => void }) {
  const [open, setOpen] = useState(!status.keyReady);
  const password = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [understood, setUnderstood] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const problem = recoveryPasswordProblem(password.current?.value ?? '', confirm.current?.value ?? '');
    if (problem) { setError(problem); return; }
    if (!understood) { setError('Confirm that you have stored the password somewhere safe.'); return; }
    setSaving(true);
    const result = await backupApi.setRecoveryPassword(password.current!.value, confirm.current!.value);
    setSaving(false);
    // The password is never kept in the page.
    if (password.current) password.current.value = '';
    if (confirm.current) confirm.current.value = '';
    if (!result.ok) { setError(result.failure.message); return; }
    setError(null);
    setOpen(false);
    setUnderstood(false);
    onFeedback({ tone: 'success', message: (result.data as { keyStorage?: string }).keyStorage === 'windows' ? 'Recovery password set. Backups can now run.' : 'Recovery password set for this session. Windows could not protect it, so you will be asked again after a restart.' });
    await onSaved();
  };

  return (
    <SettingsCard title="Recovery password" aside={status.keyReady ? <StatusBadge tone="success">Set</StatusBadge> : <StatusBadge tone="danger">Not set</StatusBadge>}>
      {!status.keyReady && <div className="settings-rule is-warning" role="note"><KeyRound size={18} aria-hidden="true" /><p><strong>Backups don't run until you set a recovery password.</strong> Every backup is encrypted with it.</p></div>}
      <p className="field-hint settings-card-intro">
        The recovery password unlocks your backups on <strong>any</strong> computer, for example a new one after this computer fails. Write it down and keep it somewhere safe, away from this computer. <strong>If it is lost, encrypted backups can't be opened by anyone.</strong>
        {status.keyReady && ` This computer keeps a ${status.keyStorage === 'session-only' ? 'temporary (this session only)' : 'Windows-protected'} key so backups run on their own. Changing the password applies to new backups; older ones still need the old password.`}
      </p>
      {status.keyReady && !open && <button className="button" type="button" onClick={() => setOpen(true)}><KeyRound size={16} aria-hidden="true" />Change recovery password</button>}
      {open && (
        <form className="settings-grid" onSubmit={(event) => { event.preventDefault(); void save(); }} noValidate>
          <Field id="recovery-password" label="Recovery password" hint="At least 12 characters, mixing three of: lower-case, upper-case, numbers, symbols." error={error ?? undefined}>
            <input ref={password} id="recovery-password" className="input" type="password" autoComplete="new-password" maxLength={128} onChange={() => setError(null)} />
          </Field>
          <Field id="recovery-confirm" label="Type it again">
            <input ref={confirm} id="recovery-confirm" className="input" type="password" autoComplete="new-password" maxLength={128} onChange={() => setError(null)} />
          </Field>
          <label className="restore-check backup-span">
            <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
            <span>I have written this password down and stored it safely. I understand backups can't be recovered without it.</span>
          </label>
          <div className="backup-actions backup-span">
            {status.keyReady && <button className="button" type="button" onClick={() => { setOpen(false); setError(null); }}>Cancel</button>}
            <button className="button button-primary" type="submit" disabled={saving}>{saving ? 'Saving…' : 'Set recovery password'}</button>
          </div>
        </form>
      )}
    </SettingsCard>
  );
}

/* ---------- Schedule and retention ---------- */

function ScheduleCard({ status, onDirtyChange, onSaved, onFeedback }: { status: BackupStatusDto; onDirtyChange: (dirty: boolean) => void; onSaved: () => Promise<void>; onFeedback: (feedback: SectionFeedback | null) => void }) {
  const initial = { enabled: status.schedule.enabled, time: status.schedule.time, daily: String(status.retention.daily), monthly: String(status.retention.monthly) };
  const [draft, setDraft] = useState(initial);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);
  const [error, setError] = useState<string | null>(null);

  const save = async () => {
    const daily = Number(draft.daily);
    const monthly = Number(draft.monthly);
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.time)) { setError('Enter a time like 20:00.'); return; }
    if (!Number.isInteger(daily) || daily < 7 || daily > 365) { setError('Keep between 7 and 365 daily backups.'); return; }
    if (!Number.isInteger(monthly) || monthly < 0 || monthly > 120) { setError('Keep between 0 and 120 monthly archives.'); return; }
    const result = await backupApi.saveSettings({ schedule: { enabled: draft.enabled, time: draft.time }, retention: { daily, monthly } });
    if (!result.ok) { setError(result.failure.message); return; }
    setError(null);
    onFeedback({ tone: 'success', message: 'Backup schedule saved.' });
    onDirtyChange(false);
    await onSaved();
  };

  return (
    <SettingsCard title="Schedule and how long backups are kept">
      <Switch id="backup-enabled" label="Back up automatically every day" description="Runs while the app is open. If the app was closed at that time, the backup is made the next time it starts." checked={draft.enabled} onChange={(enabled) => setDraft({ ...draft, enabled })} />
      <div className="settings-grid is-thirds">
        <Field id="backup-time" label="Time of day" hint="Local time on this computer.">
          <TextInput id="backup-time" type="time" value={draft.time} onChange={(event) => setDraft({ ...draft, time: event.target.value })} />
        </Field>
        <Field id="backup-daily" label="Daily backups to keep" hint="7 to 365. Default 30.">
          <TextInput id="backup-daily" inputMode="numeric" value={draft.daily} onChange={(event) => setDraft({ ...draft, daily: event.target.value })} />
        </Field>
        <Field id="backup-monthly" label="Monthly archives to keep" hint="One per month, kept after the daily ones expire. Default 12.">
          <TextInput id="backup-monthly" inputMode="numeric" value={draft.monthly} onChange={(event) => setDraft({ ...draft, monthly: event.target.value })} />
        </Field>
      </div>
      <p className="field-hint">Safety copies made before a restore are never removed automatically, and the newest verified backup is always kept. Nothing on the USB drive is ever deleted.</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="backup-actions">
        <button className="button" type="button" disabled={!dirty} onClick={() => { setDraft(initial); setError(null); }}>Cancel</button>
        <button className="button button-primary" type="button" disabled={!dirty} onClick={() => void save()}>Save schedule</button>
      </div>
    </SettingsCard>
  );
}

/* ---------- USB ---------- */

function UsbCard({ status, working, act }: { status: BackupStatusDto; working: string | null; act: Act }) {
  const usb = status.usb;
  const badge = !usb.configured ? <StatusBadge tone="warning">Not set up</StatusBadge> : usb.available ? <StatusBadge tone="success">Connected</StatusBadge> : <StatusBadge tone="warning">Not connected</StatusBadge>;
  return (
    <SettingsCard title="USB backup drive" aside={badge}>
      <p className="field-hint settings-card-intro">A copy on a USB drive survives if this computer's own drive fails. Keep the drive plugged in at backup time, or plug it in later: waiting copies are made automatically. Store it safely away from the computer when you can.</p>
      <dl className="backup-facts">
        <div><dt>Folder</dt><dd className="num">{usb.folder ?? 'Not chosen'}</dd></div>
        <div><dt>Waiting to copy</dt><dd>{usb.pending === 0 ? 'Nothing' : `${usb.pending} backup${usb.pending === 1 ? '' : 's'}${usb.configured && !usb.available ? ' (plug in the drive)' : ''}`}</dd></div>
      </dl>
      <div className="backup-actions">
        <button className="button" type="button" disabled={working !== null} onClick={() => void act('usb', async () => {
          const result = await backupApi.chooseUsbFolder();
          return result.ok && result.data === null ? { ok: false, failure: { message: 'No folder was chosen.' } } : result;
        }, 'USB backup folder set. Backups will be copied there.')}>
          <Usb size={16} strokeWidth={1.75} aria-hidden="true" />
          {usb.configured ? 'Choose a different folder' : 'Choose USB folder'}
        </button>
        {usb.configured && <button className="button" type="button" disabled={working !== null || !usb.available || usb.pending === 0} onClick={() => void act('copy', () => backupApi.copyToUsb(), 'Waiting backups copied to the USB drive and checked.')}><HardDriveDownload size={16} strokeWidth={1.75} aria-hidden="true" />Copy now</button>}
        {usb.configured && <button className="button button-quiet" type="button" disabled={working !== null} onClick={() => void act('clear', () => backupApi.clearUsbFolder(), 'USB folder removed from the settings. Nothing on the drive was deleted.')}>Stop using this drive</button>}
      </div>
    </SettingsCard>
  );
}

/* ---------- Google Drive ---------- */

function CloudCard({ cloud, loadError, keyReady, onChanged, onFeedback }: { cloud: CloudStatusDto | null; loadError: string | null; keyReady: boolean; onChanged: () => Promise<void>; onFeedback: (feedback: SectionFeedback | null) => void }) {
  const [connecting, setConnecting] = useState(false);
  const [working, setWorking] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  const connect = async () => {
    setConnecting(true);
    onFeedback(null);
    const result = await cloudApi.connect();
    setConnecting(false);
    // Cancelling is the owner's own choice: say so quietly, not as an error.
    if (!result.ok) onFeedback({ tone: result.failure.code === 'CLOUD_CONNECT_CANCELLED' ? 'info' : 'error', message: result.failure.message });
    else onFeedback({ tone: 'success', message: result.message ?? 'Google Drive connected.' });
    await onChanged();
  };

  const run = async (label: string, action: () => Promise<{ ok: boolean; message?: string; failure?: { message: string } }>, success: string) => {
    setWorking(label);
    onFeedback(null);
    const result = await action();
    setWorking(null);
    onFeedback(result.ok ? { tone: 'success', message: result.message && label === 'disconnect' ? result.message : success } : { tone: 'error', message: result.failure?.message ?? 'Something went wrong.' });
    await onChanged();
  };

  if (!cloud) {
    return (
      <SettingsCard title="Google Drive (off-site copy)" aside={<StatusBadge tone="neutral">Unavailable</StatusBadge>}>
        <p className="field-hint">The Google Drive status could not be loaded{loadError ? `: ${loadError}` : '.'} Local and USB backups are not affected.</p>
      </SettingsCard>
    );
  }

  const badge = cloudStateLabel(cloud);
  const percent = uploadPercent(cloud.progress);
  const quota = quotaText(cloud.quota, formatBytes);
  const internet = networkText(cloud.network);
  const service = driveServiceText(cloud.drive);
  const busy = connecting || working !== null;
  return (
    <SettingsCard title="Google Drive (off-site copy)" aside={<StatusBadge tone={badge.tone}>{connecting ? 'Waiting for sign-in' : badge.label}</StatusBadge>}>
      <p className="field-hint settings-card-intro">
        An extra copy of every backup goes to the app's own folder in your Google Drive, so the business can be recovered even if this computer and the USB drive are lost together. Backups are encrypted with the recovery password <strong>before</strong> they leave this computer: Google can't read them, and the app can see only the files it put there itself.
      </p>

      {cloud.state === 'not-configured' && (
        <div className="settings-rule" role="note"><Cloud size={18} aria-hidden="true" /><p><strong>Google Drive isn't set up for this installation.</strong> Whoever installed the app needs to add a Google sign-in client first (see docs/GOOGLE_DRIVE_SETUP.md). Local and USB backups work without it.</p></div>
      )}
      {cloud.state === 'reconnect-needed' && (
        <div className="settings-rule is-warning" role="alert"><TriangleAlert size={18} aria-hidden="true" /><p><strong>Google no longer accepts this app's access.</strong> It was removed from the Google account, the password was changed, or it expired. Uploads are paused{cloud.authRequired > 0 ? ` (${cloud.authRequired} backup${cloud.authRequired === 1 ? '' : 's'} waiting)` : ''}; waiting backups are kept and upload after you connect again.</p></div>
      )}
      {cloud.state === 'connected' && cloud.lastError?.kind === 'quota' && (
        <div className="settings-rule is-warning" role="alert"><TriangleAlert size={18} aria-hidden="true" /><p><strong>Your Google Drive is full.</strong> Free up space in Google Drive (or buy more storage), then choose Retry failed uploads. Backups on this computer and the USB drive are not affected.</p></div>
      )}
      {cloud.state !== 'not-configured' && !keyReady && <p className="field-hint">Uploads start once a recovery password is set, because only encrypted backups are ever uploaded.</p>}

      {cloud.state === 'connected' && (
        <dl className="backup-facts">
          <div><dt>Google account</dt><dd>{cloud.account?.email ?? cloud.account?.name ?? 'Connected (account name not available yet)'}</dd></div>
          <div><dt>Folder</dt><dd>{cloud.folder.path}{cloud.folder.ready ? '' : ' (made with the first upload)'}</dd></div>
          <div><dt>Internet</dt><dd className={internet.tone === 'warning' ? 'text-warning' : undefined}>{internet.label}</dd></div>
          <div><dt>Google Drive</dt><dd className={service.tone === 'danger' ? 'text-danger' : service.tone === 'warning' ? 'text-warning' : undefined}>{service.label}</dd></div>
          <div><dt>Last upload</dt><dd>{cloud.lastUploadAt ? formatDateTime(cloud.lastUploadAt) : 'None yet'}</dd></div>
          <div><dt>Uploads</dt><dd>{cloud.uploaded} on Drive · {cloud.pending} waiting · <span className={cloud.failed > 0 ? 'text-danger' : undefined}>{cloud.failed} failed</span>{cloud.failed > 0 && cloud.nextAttemptAt ? ` (next try ${formatDateTime(cloud.nextAttemptAt)})` : ''}{cloud.pending > 0 && (cloud.network.state === 'offline' || cloud.network.state === 'connection-error') ? '. They upload by themselves when the internet is back.' : ''}</dd></div>
          {quota && <div><dt>Drive storage</dt><dd>{quota}</dd></div>}
          {cloud.lastError && <div><dt>Last problem</dt><dd className="text-danger">{formatDateTime(cloud.lastError.at)}: {cloud.lastError.message}</dd></div>}
        </dl>
      )}
      {cloud.state === 'connected' && cloud.progress && (
        <div className="cloud-progress" role="status" aria-live="polite">
          <p className="field-hint">Uploading {formatBytes(cloud.progress.sentBytes)} of {formatBytes(cloud.progress.totalBytes)}{percent !== null ? ` (${percent}%)` : ''}</p>
          <progress max={100} value={percent ?? 0} aria-label="Upload progress" />
        </div>
      )}

      {connecting && (
        <div className="inline-notice is-info" role="status">
          <p>Your web browser has opened Google's sign-in page. Sign in and allow access, then come back here. Nothing is connected until Google confirms it.</p>
        </div>
      )}

      {cloud.state !== 'not-configured' && (
        <div className="backup-actions">
          {connecting ? (
            <button className="button" type="button" onClick={() => void cloudApi.cancelConnect()}>Cancel sign-in</button>
          ) : cloud.state === 'connected' ? (
            <>
              <button className="button" type="button" disabled={busy || !keyReady} onClick={() => void run('upload', () => cloudApi.upload(), 'Backups not yet on Google Drive are being uploaded in the background.')}>
                <CloudUpload size={16} strokeWidth={1.75} aria-hidden="true" />Upload now
              </button>
              {cloud.failed > 0 && <button className="button" type="button" disabled={busy} onClick={() => void run('retry', () => cloudApi.retry(), 'Failed uploads are being tried again.')}><RefreshCw size={16} strokeWidth={1.75} aria-hidden="true" />Retry failed uploads</button>}
              <button className="button button-quiet" type="button" disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect</button>
            </>
          ) : (
            <>
              <button className="button button-primary" type="button" disabled={busy} onClick={() => void connect()}>
                <Cloud size={16} strokeWidth={1.75} aria-hidden="true" />{cloud.state === 'reconnect-needed' ? 'Connect again' : 'Connect Google Drive'}
              </button>
              {cloud.state === 'reconnect-needed' && <button className="button button-quiet" type="button" disabled={busy} onClick={() => setConfirmDisconnect(true)}>Disconnect</button>}
            </>
          )}
        </div>
      )}

      <ConfirmationDialog
        open={confirmDisconnect}
        title="Disconnect Google Drive?"
        confirmLabel="Disconnect"
        onCancel={() => setConfirmDisconnect(false)}
        onConfirm={() => { setConfirmDisconnect(false); void run('disconnect', () => cloudApi.disconnect(), 'Google Drive disconnected.'); }}
      >
        <p>New backups will no longer be copied to Google Drive. Backups already in Google Drive are <strong>not</strong> deleted and can still be restored after connecting again. Local and USB backups continue as before.</p>
      </ConfirmationDialog>
    </SettingsCard>
  );
}

/* ---------- Backup list and history ---------- */

function BackupList({ backups, history, busy, act, showCloud }: { backups: BackupSummaryDto[]; history: BackupHistoryDto[]; busy: boolean; act: Act; showCloud: boolean }) {
  const [showHistory, setShowHistory] = useState(false);
  return (
    <SettingsCard title="Backups on this computer" aside={<History size={18} aria-hidden="true" className="settings-card-icon" />}>
      {backups.length === 0 ? (
        <div className="empty-state is-compact"><h2>No backups yet</h2><p>Set the recovery password, then choose Back up now or wait for the scheduled time.</p></div>
      ) : (
        <div className="table-scroll">
          <table className="stock-table backup-table">
            <thead><tr><th scope="col">Made</th><th scope="col">Kind</th><th scope="col" className="is-end">Size</th><th scope="col">Check</th><th scope="col">USB</th>{showCloud && <th scope="col">Google Drive</th>}<th scope="col"><span className="visually-hidden">Actions</span></th></tr></thead>
            <tbody>
              {backups.slice(0, 40).map((backup) => {
                const check = VERIFICATION_LABELS[backup.verification.level];
                const usb = usbLabel(backup.usb.status);
                return (
                  <tr key={backup.id}>
                    <td className="num">{formatDateTime(backup.createdAt)}{backup.scheduledFor && <span className="cell-sub">For {backup.scheduledFor}</span>}</td>
                    <td>{kindLabel(backup.kind, backup.trigger)}</td>
                    <td className="is-end num">{formatBytes(backup.size)}</td>
                    <td><span title={backup.verification.message ?? check.detail}><StatusBadge tone={check.tone}>{check.label}</StatusBadge></span></td>
                    <td><span title={backup.usb.message ?? undefined}><StatusBadge tone={usb.tone}>{usb.label}</StatusBadge></span></td>
                    {showCloud && <td>{backup.kind === 'pre-restore' ? <span className="field-hint">Stays on this computer</span> : <span title={backup.cloud.message ?? (backup.cloud.uploadedAt ? `Uploaded ${formatDateTime(backup.cloud.uploadedAt)}` : undefined)}><StatusBadge tone={cloudUploadLabel(backup.cloud.status).tone}>{cloudUploadLabel(backup.cloud.status).label}</StatusBadge></span>}</td>}
                    <td className="is-end"><button className="button button-small" type="button" disabled={busy} onClick={() => void act(`verify-${backup.id}`, () => backupApi.verify(backup.id, 'integrity'), 'The backup was checked: checksum, tamper check and contents pass.')}>Verify</button></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <button className="text-button" type="button" onClick={() => setShowHistory((value) => !value)}>{showHistory ? 'Hide activity' : 'Show backup activity'}</button>
      {showHistory && (
        <ul className="requirements-list">
          {history.slice(0, 30).map((entry, index) => (
            <li key={`${entry.at}-${index}`} className={entry.outcome === 'failure' ? 'text-danger' : undefined}><span className="num">{formatDateTime(entry.at)}</span>: {entry.message}</li>
          ))}
          {history.length === 0 && <li>No activity yet.</li>}
        </ul>
      )}
    </SettingsCard>
  );
}

/* ---------- Restore ---------- */

type RestoreSource = { backupId: string } | { handle: string } | { fileId: string };

type RestoreStage =
  | { kind: 'idle' }
  | { kind: 'password'; source: RestoreSource; label: string; error: string | null }
  | { kind: 'checking'; fromCloud: boolean }
  | { kind: 'confirm'; preflight: RestorePreflightDto }
  | { kind: 'running'; job: RestoreJobDto }
  | { kind: 'done'; job: RestoreJobDto };

function RestoreCard({ status, backups, cloud, onFeedback, onChanged }: { status: BackupStatusDto; backups: BackupSummaryDto[]; cloud: CloudStatusDto | null; onFeedback: (feedback: SectionFeedback | null) => void; onChanged: () => Promise<void> }) {
  const { signOut } = useAuth();
  const [stage, setStage] = useState<RestoreStage>({ kind: 'idle' });
  const [selected, setSelected] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [typed, setTyped] = useState('');
  const passwordRef = useRef<HTMLInputElement>(null);
  const usable = backups.filter((backup) => backup.verification.level !== 'failed');
  const [cloudBackups, setCloudBackups] = useState<CloudBackupDto[] | null>(null);
  const [cloudSelected, setCloudSelected] = useState('');
  const [loadingCloud, setLoadingCloud] = useState(false);

  const loadCloud = async () => {
    setLoadingCloud(true);
    const result = await cloudApi.list();
    setLoadingCloud(false);
    if (!result.ok) { onFeedback({ tone: 'error', message: `The Google Drive backups could not be listed. ${result.failure.message}` }); return; }
    setCloudBackups(result.data);
  };

  const check = async (source: RestoreSource, label: string, password?: string) => {
    const fromCloud = 'fileId' in source;
    setStage({ kind: 'checking', fromCloud });
    onFeedback(null);
    // A Drive backup is downloaded to this computer first, then given exactly the same checks as a local one.
    const result = fromCloud ? await cloudApi.preflight(source.fileId, password) : await backupApi.preflight(source, password);
    if (passwordRef.current) passwordRef.current.value = '';
    if (result.ok) { setStage({ kind: 'confirm', preflight: result.data as RestorePreflightDto }); return; }
    if (result.failure.code === 'BACKUP_PASSWORD_REQUIRED' || result.failure.code === 'BACKUP_WRONG_PASSWORD') {
      setStage({ kind: 'password', source, label, error: result.failure.code === 'BACKUP_WRONG_PASSWORD' ? result.failure.message : null });
      return;
    }
    setStage({ kind: 'idle' });
    onFeedback({ tone: 'error', message: `This backup can't be restored. ${result.failure.message}` });
  };

  const chooseFile = async () => {
    const result = await backupApi.chooseFile();
    if (!result.ok) { onFeedback({ tone: 'error', message: result.failure.message }); return; }
    const chosen = result.data as { handle: string; fileName: string } | null;
    if (chosen) await check({ handle: chosen.handle }, chosen.fileName);
  };

  const start = async (preflight: RestorePreflightDto) => {
    const result = await backupApi.restore(preflight.token, typed.trim().toUpperCase());
    setUnderstood(false);
    setTyped('');
    if (!result.ok) { setStage({ kind: 'idle' }); onFeedback({ tone: 'error', message: result.failure.message }); return; }
    setStage({ kind: 'running', job: result.data });
  };

  // Follow the restore until it ends; the result stays readable after the restore ends the session.
  useEffect(() => {
    if (stage.kind !== 'running') return undefined;
    const timer = window.setInterval(() => {
      void backupApi.restoreJob().then((result) => {
        if (!result.ok || !result.data) return;
        const job = result.data;
        setStage(job.state === 'running' ? { kind: 'running', job } : { kind: 'done', job });
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [stage.kind]);

  const disabled = Boolean(status.running) || stage.kind === 'checking' || stage.kind === 'running';
  return (
    <SettingsCard title="Restore" aside={<span className="tag">Replaces all data</span>}>
      <p className="field-hint settings-card-intro">Restoring replaces <strong>all</strong> current data (products, stock, sales and the owner account) with the data in the backup. A safety copy of the current data is made and checked first, and if anything goes wrong your data is put back.</p>
      <div className="restore-row">
        <select className="input select" value={selected} onChange={(event) => setSelected(event.target.value)} aria-label="Backup to restore" disabled={disabled || usable.length === 0}>
          <option value="">{usable.length === 0 ? 'No backups on this computer' : 'Choose a backup on this computer'}</option>
          {usable.map((backup) => <option key={backup.id} value={backup.id}>{formatDateTime(backup.createdAt)} · {kindLabel(backup.kind, backup.trigger)}</option>)}
        </select>
        <button className="button" type="button" disabled={disabled || !selected} onClick={() => void check({ backupId: selected }, 'the selected backup')}>Check and restore…</button>
        <button className="button" type="button" disabled={disabled} onClick={() => void chooseFile()}><FileUp size={16} strokeWidth={1.75} aria-hidden="true" />From USB or a file…</button>
      </div>
      {cloud?.state === 'connected' && (
        cloudBackups === null ? (
          <div className="restore-row">
            <button className="button" type="button" disabled={disabled || loadingCloud} onClick={() => void loadCloud()}><CloudDownload size={16} strokeWidth={1.75} aria-hidden="true" />{loadingCloud ? 'Listing Google Drive backups…' : 'From Google Drive…'}</button>
          </div>
        ) : (
          <div className="restore-row">
            <select className="input select" value={cloudSelected} onChange={(event) => setCloudSelected(event.target.value)} aria-label="Google Drive backup to restore" disabled={disabled || cloudBackups.length === 0}>
              <option value="">{cloudBackups.length === 0 ? 'No backups in Google Drive yet' : 'Choose a backup in Google Drive'}</option>
              {cloudBackups.map((item) => <option key={item.fileId} value={item.fileId}>{item.createdAt ? formatDateTime(item.createdAt) : item.name}{item.size !== null ? ` · ${formatBytes(item.size)}` : ''}</option>)}
            </select>
            <button className="button" type="button" disabled={disabled || !cloudSelected} onClick={() => void check({ fileId: cloudSelected }, 'the Google Drive backup')}>Download, check and restore…</button>
            <button className="button button-quiet" type="button" disabled={disabled || loadingCloud} onClick={() => void loadCloud()}><RefreshCw size={15} aria-hidden="true" /><span className="visually-hidden">Refresh the Google Drive list</span></button>
          </div>
        )
      )}
      {stage.kind === 'checking' && <p className="field-hint" role="status">{stage.fromCloud ? 'Downloading the backup from Google Drive, then checking it' : 'Checking the backup'}: format, edition, checksum, tamper check and database version…</p>}
      {(stage.kind === 'running' || stage.kind === 'done') && <RestoreProgress job={stage.job} />}
      {stage.kind === 'done' && (
        <div className="backup-actions">
          {stage.job.state === 'succeeded'
            ? <button className="button button-primary" type="button" onClick={() => void signOut('The backup was restored. Sign in with the owner account as it was in that backup.')}>Sign in again</button>
            : <button className="button" type="button" onClick={() => { setStage({ kind: 'idle' }); void onChanged(); }}>Close</button>}
        </div>
      )}

      <ConfirmationDialog
        open={stage.kind === 'password'}
        title="Recovery password needed"
        confirmLabel="Check backup"
        onCancel={() => setStage({ kind: 'idle' })}
        onConfirm={() => { if (stage.kind === 'password') void check(stage.source, stage.label, passwordRef.current?.value || undefined); }}
      >
        <p>{stage.kind === 'password' && stage.error ? stage.error : `Enter the recovery password that was set when ${stage.kind === 'password' ? stage.label : 'this backup'} was made.`}</p>
        <label className="restore-type"><span>Recovery password</span><input ref={passwordRef} className="input backup-password" type="password" autoComplete="off" maxLength={128} /></label>
      </ConfirmationDialog>

      <ConfirmationDialog
        open={stage.kind === 'confirm'}
        title="Replace all current data?"
        tone="danger"
        confirmLabel="Restore"
        confirmDisabled={!understood || typed.trim().toUpperCase() !== RESTORE_WORD}
        onCancel={() => { setStage({ kind: 'idle' }); setUnderstood(false); setTyped(''); }}
        onConfirm={() => { if (stage.kind === 'confirm') void start(stage.preflight); }}
      >
        {stage.kind === 'confirm' && (
          <>
            <p>Backup from <strong className="num">{formatDateTime(stage.preflight.backup.createdAt)}</strong> ({stage.preflight.backup.fileName}, {formatBytes(stage.preflight.backup.size)}).</p>
            <ul className="dialog-list">{stage.preflight.checks.map((item) => <li key={item}>✓ {item}</li>)}</ul>
            <ul className="dialog-list">{stage.preflight.warnings.map((item) => <li key={item}><strong>{item}</strong></li>)}</ul>
            <label className="restore-check"><input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} /><span>I understand that restoring replaces all current data.</span></label>
            <label className="restore-type"><span>Type <strong>{RESTORE_WORD}</strong> to confirm</span><input className="input" value={typed} autoComplete="off" onChange={(event) => setTyped(event.target.value)} /></label>
          </>
        )}
      </ConfirmationDialog>
    </SettingsCard>
  );
}

function RestoreProgress({ job }: { job: RestoreJobDto }) {
  const tone = job.state === 'succeeded' ? 'is-success' : job.state === 'running' ? 'is-info' : 'is-warning';
  const headline = {
    running: `Restoring: ${job.step}…`,
    succeeded: 'Restore complete.',
    'failed-unchanged': 'Restore stopped. Nothing was changed.',
    'failed-rolled-back': 'Restore failed. Your data was put back as it was.',
    'failed-needs-recovery': 'Restore failed. Recovery is needed.',
  }[job.state];
  return (
    <div className={`inline-notice ${tone} backup-progress`} role="status" aria-live="polite">
      <div>
        <p><strong>{headline}</strong></p>
        <ol className="dialog-list">
          {job.steps.map((step) => <li key={step.name}>{step.state === 'done' ? '✓' : step.state === 'failed' ? '✕' : step.state === 'running' ? '…' : '○'} {step.name}{step.message ? `: ${step.message}` : ''}</li>)}
        </ol>
        {job.state !== 'running' && job.message && <p>{job.message}</p>}
      </div>
    </div>
  );
}

function InterruptedRestore({ status, onDone, onFeedback }: { status: BackupStatusDto; onDone: () => Promise<void>; onFeedback: (feedback: SectionFeedback | null) => void }) {
  const [working, setWorking] = useState(false);
  return (
    <div className="settings-rule is-warning" role="alert">
      <TriangleAlert size={18} aria-hidden="true" />
      <div>
        <p><strong>A restore was interrupted.</strong> Changes are paused because the database may be incomplete. Recover puts back the safety copy made just before the restore (from {status.interruptedRestore ? formatDateTime(status.interruptedRestore.startedAt) : ''}).</p>
        <button className="button button-primary" type="button" disabled={working} onClick={() => {
          setWorking(true);
          void backupApi.recover().then(async (result) => {
            setWorking(false);
            onFeedback(result.ok ? { tone: 'success', message: 'The safety copy was put back. Sign in again if asked.' } : { tone: 'error', message: `Recovery failed: ${result.failure.message} See the backup guide's recovery steps.` });
            await onDone();
          });
        }}>{working ? 'Recovering…' : 'Recover'}</button>
      </div>
    </div>
  );
}
