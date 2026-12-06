import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { CloudStatusDto, NetworkStatusDto, RuntimeStatus } from '@pos/shared-types';
import { describeCloud, describeConnection } from './connectionStatus.js';

const net = (state: NetworkStatusDto['state'], reason: NetworkStatusDto['reason'] = null): NetworkStatusDto => ({ state, reason, checkedAt: '2026-11-19T10:00:00.000Z', changedAt: null });
const service = (database: RuntimeStatus['database'], api: RuntimeStatus['api'] = 'online', internet: NetworkStatusDto | null = net('online')): RuntimeStatus => ({ edition: 'drug-store', api, database, internet });

const cloud = (overrides: Partial<CloudStatusDto> = {}): CloudStatusDto => ({
  state: 'connected', account: { email: 'owner@example.com', name: null }, folder: { ready: true, path: 'Retail POS Backups/Drug Store/Daily Backups' }, quota: null,
  lastUploadAt: null, lastError: null, pending: 0, failed: 0, uploaded: 0, authRequired: 0,
  drive: { state: 'available', checkedAt: null, message: null }, network: net('online'), progress: null, nextAttemptAt: null, ...overrides,
});

describe('sidebar connection status', () => {
  it('warns first when the disk holding the records is nearly full (sales may soon fail to save)', () => {
    expect(describeConnection({ ...service('connected'), storage: { level: 'critical', freeMb: 150 } })).toEqual({ tone: 'negative', title: 'Disk almost full', detail: '150 MB free · sales may not save · call support' });
    expect(describeConnection({ ...service('connected'), storage: { level: 'low', freeMb: 800 } })).toEqual({ tone: 'neutral', title: 'Disk space low', detail: '800 MB free · free some space soon' });
    expect(describeConnection({ ...service('connected'), storage: { level: 'ok', freeMb: 9000 } }).title).toBe('Internet connected');
    expect(describeConnection({ ...service('connected'), storage: null }).title).toBe('Internet connected');
  });

  it('says the internet is connected only when the local service\'s monitor found it', () => {
    expect(describeConnection(service('connected'))).toEqual({ tone: 'positive', title: 'Internet connected', detail: 'Records saved on this computer' });
  });

  it('says "Working offline" when there is no network, and keeps it calm: sales keep working', () => {
    expect(describeConnection(service('connected', 'online', net('offline', 'no-network')))).toEqual({ tone: 'neutral', title: 'Working offline', detail: 'Sales keep working' });
  });

  it('tells "Wi-Fi on but no internet" and a Wi-Fi sign-in page apart from no network', () => {
    expect(describeConnection(service('connected', 'online', net('connection-error', 'no-internet')))).toMatchObject({ tone: 'neutral', title: 'No internet access', detail: expect.stringMatching(/Network on, internet down/) });
    expect(describeConnection(service('connected', 'online', net('connection-error', 'captive-portal')))).toMatchObject({ title: 'No internet access', detail: expect.stringMatching(/Wi-Fi needs signing in/) });
  });

  it('shows "Checking connection…" before the first check', () => {
    expect(describeConnection(service('connected', 'online', net('checking')))).toMatchObject({ tone: 'positive', title: 'Checking connection…' });
    expect(describeConnection(service('connected', 'online', null))).toMatchObject({ title: 'Checking connection…' });
  });

  it('shows a problem only when the local service or its database is not answering', () => {
    expect(describeConnection(null)).toMatchObject({ tone: 'negative', title: 'Reconnecting…' });
    expect(describeConnection(service('unavailable', 'offline'))).toMatchObject({ tone: 'negative', title: 'Reconnecting…' });
    expect(describeConnection(service('unavailable'))).toMatchObject({ tone: 'negative', detail: 'Waiting for the database' });
    expect(describeConnection(service('edition-mismatch'))).toMatchObject({ tone: 'negative', title: 'Wrong database' });
    expect(describeConnection(service('not-configured'))).toMatchObject({ tone: 'negative', title: 'Not set up' });
    expect(describeConnection('checking')).toMatchObject({ tone: 'neutral', title: 'Checking…' });
  });

  it('does not rely on the browser\'s idea of "online" (navigator.onLine)', () => {
    const source = readFileSync(join(__dirname, 'connectionStatus.ts'), 'utf8');
    expect(source).not.toMatch(/navigator\.onLine/);
    const sidebar = readFileSync(join(__dirname, 'AppSidebar.tsx'), 'utf8');
    // The sidebar passes whether to include the owner's Google Drive status, nothing about the network.
    expect(sidebar).toMatch(/useConnectionStatus\((isOwner)?\)/);
  });
});

describe('sidebar cloud backup status', () => {
  it('is hidden when Google Drive is not set up or not connected', () => {
    expect(describeCloud(null)).toBeNull();
    expect(describeCloud(cloud({ state: 'not-configured' }))).toBeNull();
    expect(describeCloud(cloud({ state: 'disconnected' }))).toBeNull();
  });

  it('Cloud backup connected, with the last confirmed upload', () => {
    expect(describeCloud(cloud())).toEqual({ tone: 'positive', title: 'Cloud backup connected', detail: 'No uploads yet' });
    expect(describeCloud(cloud({ lastUploadAt: '2026-11-19T10:00:00.000Z', uploaded: 3 }))).toMatchObject({ tone: 'positive', detail: expect.stringMatching(/^Last upload /) });
  });

  it('Uploading backups, with progress', () => {
    expect(describeCloud(cloud({ pending: 3, progress: { backupId: 'b', sentBytes: 50, totalBytes: 200 } }))).toEqual({ tone: 'positive', title: 'Uploading backups', detail: '25% done · 2 more waiting' });
  });

  it('Backups waiting to upload: offline, they wait for the internet', () => {
    expect(describeCloud(cloud({ pending: 2, network: net('offline', 'no-network') }))).toEqual({ tone: 'neutral', title: 'Backups waiting to upload', detail: '2 backups · when the internet is back' });
    expect(describeCloud(cloud({ pending: 1 }))).toEqual({ tone: 'neutral', title: 'Backups waiting to upload', detail: '1 backup waiting' });
  });

  it('Cloud service unavailable: internet up but Drive not answering', () => {
    expect(describeCloud(cloud({ pending: 1, drive: { state: 'unavailable', checkedAt: null, message: 'down' } }))).toMatchObject({ tone: 'negative', title: 'Cloud service unavailable' });
  });

  it('Backup upload failed: failures, or a full Drive', () => {
    expect(describeCloud(cloud({ failed: 2 }))).toMatchObject({ tone: 'negative', title: 'Backup upload failed', detail: expect.stringMatching(/^2 backups/) });
    expect(describeCloud(cloud({ pending: 1, drive: { state: 'quota-exceeded', checkedAt: null, message: null } }))).toMatchObject({ title: 'Backup upload failed', detail: 'Google Drive is full' });
  });

  it('Reconnect Google Drive comes first when access was refused', () => {
    expect(describeCloud(cloud({ state: 'reconnect-needed', authRequired: 2, progress: null }))).toEqual({ tone: 'negative', title: 'Reconnect Google Drive', detail: '2 backups waiting · Settings → Backup' });
  });

  it('never says uploaded while something is still waiting or failing', () => {
    for (const status of [cloud({ pending: 1 }), cloud({ failed: 1 }), cloud({ authRequired: 1 }), cloud({ pending: 1, network: net('connection-error', 'no-internet') })]) {
      expect(describeCloud(status)?.title).not.toBe('Cloud backup connected');
    }
  });
});
