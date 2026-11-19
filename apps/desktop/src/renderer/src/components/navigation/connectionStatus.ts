import { useEffect, useState } from 'react';
import type { RuntimeStatus } from '@pos/shared-types';

/** How often the sidebar asks the local service whether it and its database are answering. */
export const STATUS_POLL_MS = 5_000;

export type ConnectionTone = 'positive' | 'negative' | 'neutral';

export interface ConnectionSummary {
  tone: ConnectionTone;
  title: string;
  detail: string;
}

/**
 * The sidebar status in plain words. Sales, stock and reports only need the local service and its
 * database; the internet only matters for Google Drive backups, so losing it is not shown as a fault.
 */
export function describeConnection(service: RuntimeStatus | null | 'checking', internet: boolean): ConnectionSummary {
  if (service === 'checking') return { tone: 'neutral', title: 'Checking…', detail: 'Starting the shop records' };
  if (!service || service.api === 'offline') return { tone: 'negative', title: 'Reconnecting…', detail: 'Please wait' };
  switch (service.database) {
    case 'connected':
      return internet
        ? { tone: 'positive', title: 'Online', detail: 'Records saved on this computer' }
        : { tone: 'positive', title: 'No internet', detail: 'Sales keep working' };
    case 'edition-mismatch':
      return { tone: 'negative', title: 'Wrong database', detail: 'Call your support person' };
    case 'not-configured':
      return { tone: 'negative', title: 'Not set up', detail: 'Call your support person' };
    default:
      return { tone: 'negative', title: 'Reconnecting…', detail: 'Waiting for the database' };
  }
}

/** Keeps the summary current: the local service is checked every few seconds, the internet as Windows reports it. */
export function useConnectionStatus(): ConnectionSummary {
  const [service, setService] = useState<RuntimeStatus | null | 'checking'>('checking');
  const [internet, setInternet] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));

  useEffect(() => {
    const bridge = typeof window !== 'undefined' ? window.pos : undefined;
    if (!bridge) { setService(null); return undefined; }
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = async () => {
      const result = await bridge.getRuntimeStatus().catch(() => null);
      if (cancelled) return;
      setService(result);
      timer = setTimeout(() => { void check(); }, STATUS_POLL_MS);
    };
    void check();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, []);

  useEffect(() => {
    const update = () => setInternet(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => { window.removeEventListener('online', update); window.removeEventListener('offline', update); };
  }, []);

  return describeConnection(service, internet);
}
