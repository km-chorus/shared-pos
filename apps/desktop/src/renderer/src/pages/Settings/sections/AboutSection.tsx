import { useEffect, useState } from 'react';
import type { RuntimeStatus } from '@pos/shared-types';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import { edition } from '../../../edition/edition.js';

/** The version is set when the app is packaged; this preview build carries a placeholder. */
export const APP_VERSION = '0.1.0 (preview)';

/** What the local service reports about its database, in plain words. Never a path or a connection string. */
export function describeDatabase(status: RuntimeStatus | null | 'checking'): string {
  if (status === 'checking') return 'Checking…';
  if (!status || status.api === 'offline') return 'Unknown: the local service is not answering';
  switch (status.database) {
    case 'connected': return 'Connected (MySQL on this computer). Products are saved; stock, batches and sales are saved in a later update.';
    case 'not-configured': return 'Not configured: set DATABASE_URL in the .env file';
    case 'edition-mismatch': return 'Refused: this database belongs to the other edition';
    default: return 'Not available: check that the MySQL service is running';
  }
}

/** Read-only facts about the app. No paths, credentials or environment variables are shown. */
export function AboutSection() {
  const environment = import.meta.env.MODE === 'production' ? 'Production build' : 'Development';
  const [status, setStatus] = useState<RuntimeStatus | null | 'checking'>('checking');
  useEffect(() => {
    let cancelled = false;
    const bridge = typeof window !== 'undefined' ? window.pos : undefined;
    if (!bridge) { setStatus(null); return undefined; }
    void bridge.getRuntimeStatus().then((result) => { if (!cancelled) setStatus(result); }).catch(() => { if (!cancelled) setStatus(null); });
    return () => { cancelled = true; };
  }, []);

  return (
    <SectionFrame title="Application information" description={`About this copy of ${edition.appName}.`}>
      <SettingsCard title={edition.appName}>
        <dl className="backup-facts about-facts">
          <div><dt>Application</dt><dd>{edition.appName}</dd></div>
          <div><dt>Edition</dt><dd>{edition.editionLabel}</dd></div>
          <div><dt>Version</dt><dd className="num">{APP_VERSION}</dd></div>
          <div><dt>Environment</dt><dd>{environment}</dd></div>
          <div><dt>Database</dt><dd>{describeDatabase(status)}</dd></div>
          <div><dt>About</dt><dd>{edition.about}</dd></div>
          <div><dt>Copyright</dt><dd>© {new Date().getFullYear()} {edition.appName}. All rights reserved.</dd></div>
        </dl>
      </SettingsCard>
    </SectionFrame>
  );
}
