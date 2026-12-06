import { useEffect, useState } from 'react';
import type { CloudStatusDto, NetworkStatusDto, RuntimeStatus } from '@pos/shared-types';
import { cloudApi, uploadPercent } from '../../api/cloudApi.js';
import { formatDateTime } from '../../lib/format.js';

/** How often the sidebar asks the local service how it, its database, the internet and the backups are doing. */
export const STATUS_POLL_MS = 5_000;

export type ConnectionTone = 'positive' | 'negative' | 'neutral';

export interface ConnectionSummary {
  tone: ConnectionTone;
  title: string;
  detail: string;
}

/**
 * The sidebar's first line, in plain words. Sales, stock and reports only need the local service and its
 * database, so those decide whether anything is wrong (red). The internet comes from the local service's
 * network monitor, which checks real access to Google, not just whether Wi-Fi is on. Losing it is shown
 * honestly (grey) but never as a fault: the shop keeps working.
 */
export function describeConnection(service: RuntimeStatus | null | 'checking'): ConnectionSummary {
  if (service === 'checking') return { tone: 'neutral', title: 'Checking…', detail: 'Starting the shop records' };
  if (!service || service.api === 'offline') return { tone: 'negative', title: 'Reconnecting…', detail: 'Please wait' };
  switch (service.database) {
    case 'connected':
      // A nearly full disk comes first: saving sales may soon fail.
      if (service.storage?.level === 'critical') return { tone: 'negative', title: 'Disk almost full', detail: `${service.storage.freeMb ?? 0} MB free · sales may not save · call support` };
      if (service.storage?.level === 'low') return { tone: 'neutral', title: 'Disk space low', detail: `${service.storage.freeMb ?? 0} MB free · free some space soon` };
      return describeInternet(service.internet);
    case 'edition-mismatch':
      return { tone: 'negative', title: 'Wrong database', detail: 'Call your support person' };
    case 'not-configured':
      return { tone: 'negative', title: 'Not set up', detail: 'Call your support person' };
    default:
      return { tone: 'negative', title: 'Reconnecting…', detail: 'Waiting for the database' };
  }
}

function describeInternet(internet: NetworkStatusDto | null): ConnectionSummary {
  switch (internet?.state) {
    case 'online':
      return { tone: 'positive', title: 'Internet connected', detail: 'Records saved on this computer' };
    case 'offline':
      return { tone: 'neutral', title: 'Working offline', detail: 'Sales keep working' };
    case 'connection-error':
      return internet.reason === 'captive-portal'
        ? { tone: 'neutral', title: 'No internet access', detail: 'Wi-Fi needs signing in · Sales keep working' }
        : { tone: 'neutral', title: 'No internet access', detail: 'Network on, internet down · Sales keep working' };
    default:
      return { tone: 'positive', title: 'Checking connection…', detail: 'Records saved on this computer' };
  }
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/**
 * The sidebar's second line: Google Drive backups. Nothing is shown when Drive is not set up or not connected.
 * "Uploaded" is only ever said about what the local service has confirmed with Google.
 */
export function describeCloud(cloud: CloudStatusDto | null): ConnectionSummary | null {
  if (!cloud || cloud.state === 'not-configured' || cloud.state === 'disconnected') return null;
  const internetUp = cloud.network.state === 'online' || cloud.network.state === 'checking';
  if (cloud.state === 'reconnect-needed' || cloud.authRequired > 0) {
    const waiting = cloud.authRequired + cloud.pending + cloud.failed;
    return { tone: 'negative', title: 'Reconnect Google Drive', detail: waiting > 0 ? `${plural(waiting, 'backup')} waiting · Settings → Backup` : 'Settings → Backup' };
  }
  if (cloud.progress) {
    const percent = uploadPercent(cloud.progress);
    return { tone: 'positive', title: 'Uploading backups', detail: `${percent ?? 0}% done${cloud.pending > 1 ? ` · ${cloud.pending - 1} more waiting` : ''}` };
  }
  if (!internetUp) {
    return cloud.pending + cloud.failed > 0
      ? { tone: 'neutral', title: 'Backups waiting to upload', detail: `${plural(cloud.pending + cloud.failed, 'backup')} · when the internet is back` }
      : { tone: 'neutral', title: 'Cloud backup connected', detail: 'Nothing waiting to upload' };
  }
  if (cloud.drive.state === 'quota-exceeded') return { tone: 'negative', title: 'Backup upload failed', detail: 'Google Drive is full' };
  if (cloud.drive.state === 'unavailable' && cloud.pending + cloud.failed > 0) {
    return { tone: 'negative', title: 'Cloud service unavailable', detail: `${plural(cloud.pending + cloud.failed, 'backup')} waiting · retrying` };
  }
  if (cloud.failed > 0) return { tone: 'negative', title: 'Backup upload failed', detail: `${plural(cloud.failed, 'backup')} · Settings → Backup` };
  if (cloud.pending > 0) return { tone: 'neutral', title: 'Backups waiting to upload', detail: `${plural(cloud.pending, 'backup')} waiting` };
  return { tone: 'positive', title: 'Cloud backup connected', detail: cloud.lastUploadAt ? `Last upload ${formatDateTime(cloud.lastUploadAt)}` : 'No uploads yet' };
}

/** Polls the local service (through Electron main) for the sidebar's connection and backup lines. */
export function useConnectionStatus(includeCloud = true): { connection: ConnectionSummary; cloud: ConnectionSummary | null } {
  const [service, setService] = useState<RuntimeStatus | null | 'checking'>('checking');
  const [cloud, setCloud] = useState<CloudStatusDto | null>(null);

  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.pos : undefined;
    if (!bridge) { setService(null); return undefined; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const [result, drive] = await Promise.all([
        bridge.getRuntimeStatus().catch(() => null),
        // Google Drive backups are the owner's: an attendant's sidebar does not ask.
        bridge.cloud && includeCloud ? cloudApi.status().catch(() => null) : Promise.resolve(null),
      ]);
      if (cancelled) return;
      setService(result);
      setCloud(drive && drive.ok ? drive.data : null);
      timer = setTimeout(() => { void check(); }, STATUS_POLL_MS);
    };
    void check();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [includeCloud]);

  return { connection: describeConnection(service), cloud: describeCloud(cloud) };
}
