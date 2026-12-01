import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CloudStatusDto } from '@pos/shared-types';
import { cloudApi, cloudIsBusy, cloudStateLabel, cloudUploadLabel, driveServiceText, networkText, quotaText, uploadPercent } from './cloudApi.js';
import { formatBytes } from './backupApi.js';

const base: CloudStatusDto = {
  state: 'connected', account: { email: 'owner@example.com', name: null }, folder: { ready: true, path: 'Retail POS Backups/Drug Store/Daily Backups' },
  quota: null, lastUploadAt: null, lastError: null, pending: 0, failed: 0, uploaded: 3, authRequired: 0, progress: null, nextAttemptAt: null,
  drive: { state: 'available', checkedAt: null, message: null }, network: { state: 'online', reason: null, checkedAt: null, changedAt: null },
};

describe('Google Drive wording', () => {
  it('says "Connected" only when the service reports a working connection', () => {
    expect(cloudStateLabel(base)).toEqual({ label: 'Connected', tone: 'success' });
    expect(cloudStateLabel({ ...base, state: 'disconnected' }).label).toBe('Not connected');
    expect(cloudStateLabel({ ...base, state: 'not-configured' }).label).toBe('Not set up');
    expect(cloudStateLabel({ ...base, state: 'reconnect-needed' })).toEqual({ label: 'Reconnect needed', tone: 'danger' });
  });

  it('shows a full Drive and failed uploads instead of a green badge', () => {
    expect(cloudStateLabel({ ...base, failed: 1, lastError: { at: '2026-11-18T10:00:00Z', message: 'full', kind: 'quota' } })).toEqual({ label: 'Drive full', tone: 'danger' });
    expect(cloudStateLabel({ ...base, failed: 2 }).tone).toBe('warning');
  });

  it('never calls a pending or failed upload done', () => {
    expect(cloudUploadLabel('pending')).toEqual({ label: 'Drive upload pending', tone: 'warning' });
    expect(cloudUploadLabel('uploading').tone).toBe('warning');
    expect(cloudUploadLabel('failed').tone).toBe('danger');
    expect(cloudUploadLabel('uploaded')).toEqual({ label: 'On Drive', tone: 'success' });
    expect(cloudUploadLabel('paused')).toEqual({ label: 'Paused: no internet', tone: 'warning' });
    expect(cloudUploadLabel('auth-required')).toEqual({ label: 'Reconnect Drive', tone: 'danger' });
    expect(cloudUploadLabel('not-configured').tone).toBe('neutral');
  });

  it('computes progress and storage text', () => {
    expect(uploadPercent(null)).toBeNull();
    expect(uploadPercent({ backupId: 'x', sentBytes: 0, totalBytes: 0 })).toBeNull();
    expect(uploadPercent({ backupId: 'x', sentBytes: 8 * 1024 * 1024, totalBytes: 32 * 1024 * 1024 })).toBe(25);
    expect(quotaText(null, formatBytes)).toBeNull();
    expect(quotaText({ usage: 1024 ** 3, limit: 15 * 1024 ** 3 }, formatBytes)).toBe('1.0 GB of 15.0 GB used');
    expect(quotaText({ usage: 1024 ** 3, limit: null }, formatBytes)).toBe('1.0 GB used');
  });

  it('keeps checking only while an upload waits or runs', () => {
    expect(cloudIsBusy(null)).toBe(false);
    expect(cloudIsBusy(base)).toBe(false);
    expect(cloudIsBusy({ ...base, pending: 1 })).toBe(true);
    expect(cloudIsBusy({ ...base, state: 'reconnect-needed', pending: 4 })).toBe(false);
  });
});

describe('Google Drive bridge calls', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('fails clearly outside the desktop app', async () => {
    vi.stubGlobal('window', {});
    expect(await cloudApi.status()).toMatchObject({ ok: false, failure: { code: 'NO_BRIDGE' } });
  });

  it('passes results through and keeps the service message', async () => {
    const cloud = { connect: vi.fn(async () => ({ success: true, message: 'Google Drive connected.', data: base })), preflight: vi.fn(async () => ({ success: false, code: 'BACKUP_PASSWORD_REQUIRED', message: 'Enter the recovery password.' })) };
    vi.stubGlobal('window', { pos: { cloud } });
    expect(await cloudApi.connect()).toEqual({ ok: true, data: base, message: 'Google Drive connected.' });
    expect(await cloudApi.preflight('1AbCdEfGhIjK')).toMatchObject({ ok: false, failure: { code: 'BACKUP_PASSWORD_REQUIRED' } });
    expect(cloud.preflight).toHaveBeenCalledWith('1AbCdEfGhIjK', undefined);
  });
});

describe('Google Drive card (static)', () => {
  const source = readFileSync(join(__dirname, '../pages/Settings/sections/BackupSection.tsx'), 'utf8');
  it('uses the cloud service and offers every control', () => {
    expect(source).toMatch(/cloudApi\.status\(\)/);
    for (const call of ['cloudApi.connect()', 'cloudApi.cancelConnect()', 'cloudApi.disconnect()', 'cloudApi.upload()', 'cloudApi.retry()', 'cloudApi.list()', 'cloudApi.preflight(']) expect(source).toContain(call);
  });
  it('restores Drive backups through the same checked restore flow', () => {
    expect(source).toMatch(/fileId: cloudSelected/);
    expect(source).toMatch(/backupApi\.restore\(preflight\.token/);
  });
  it('never handles tokens in the page', () => {
    const api = readFileSync(join(__dirname, 'cloudApi.ts'), 'utf8');
    for (const text of [source, api]) {
      expect(text).not.toMatch(/refresh_?token|access_?token|client_?secret/i);
      expect(text).not.toMatch(/\b(localStorage|sessionStorage)\s*[.[]/);
    }
  });
});

describe('internet and Google Drive, told apart', () => {
  it('describes the internet as the monitor found it', () => {
    expect(networkText({ state: 'online', reason: null, checkedAt: null, changedAt: null })).toEqual({ label: 'Connected', tone: 'success' });
    expect(networkText({ state: 'offline', reason: 'no-network', checkedAt: null, changedAt: null }).label).toMatch(/working offline/);
    expect(networkText({ state: 'connection-error', reason: 'no-internet', checkedAt: null, changedAt: null }).label).toMatch(/network is connected but the internet is not reachable/);
    expect(networkText({ state: 'connection-error', reason: 'captive-portal', checkedAt: null, changedAt: null }).label).toMatch(/signing in/);
    expect(networkText({ state: 'checking', reason: null, checkedAt: null, changedAt: null }).label).toBe('Checking…');
  });

  it('describes Google Drive itself separately', () => {
    expect(driveServiceText({ state: 'available', checkedAt: null, message: null }).tone).toBe('success');
    expect(driveServiceText({ state: 'unavailable', checkedAt: null, message: 'Google Drive is temporarily unavailable (503)' }).label).toMatch(/Not answering \(Google Drive is temporarily unavailable \(503\)\)/);
    expect(driveServiceText({ state: 'auth-required', checkedAt: null, message: null }).tone).toBe('danger');
    expect(driveServiceText({ state: 'quota-exceeded', checkedAt: null, message: null }).label).toBe('Full');
  });

  it('the card badge: waiting for internet, or Drive unavailable, instead of a green "Connected"', () => {
    expect(cloudStateLabel({ ...base, network: { state: 'offline', reason: 'no-network', checkedAt: null, changedAt: null } })).toEqual({ label: 'Waiting for internet', tone: 'neutral' });
    expect(cloudStateLabel({ ...base, drive: { state: 'unavailable', checkedAt: null, message: null } })).toEqual({ label: 'Drive unavailable', tone: 'warning' });
    expect(cloudStateLabel({ ...base, drive: { state: 'quota-exceeded', checkedAt: null, message: null } }).label).toBe('Drive full');
  });
});
