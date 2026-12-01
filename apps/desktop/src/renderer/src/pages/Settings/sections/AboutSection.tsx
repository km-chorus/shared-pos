import { useEffect, useState } from 'react';
import type { RuntimeStatus } from '@pos/shared-types';
import { SectionFrame, SettingsCard } from '../components/SectionFrame.js';
import { ChorvexLogo } from '../../../components/ui/ChorvexLogo.js';
import { edition } from '../../../edition/edition.js';

/** The version in apps/desktop/package.json, set at build time. */
export const APP_VERSION = __APP_VERSION__;

/** What the local service reports about its database, in plain words. Never a path or a connection string. */
export function describeDatabase(status: RuntimeStatus | null | 'checking'): string {
  if (status === 'checking') return 'Checking…';
  if (!status || status.api === 'offline') return 'Unknown: the local service is not answering';
  switch (status.database) {
    case 'connected': return 'Connected (saved on this computer). Products, stock, batches and sales are all saved in the database.';
    case 'not-configured': return 'Not configured: set DATABASE_URL in the .env file';
    case 'edition-mismatch': return 'Refused: this database belongs to the other edition';
    default: return 'Not available: the records file could not be opened. Close other copies of the app and try again';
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
          <div><dt>Made by</dt><dd className="about-maker"><ChorvexLogo className="about-maker-logo" /></dd></div>
          <div><dt>Application</dt><dd>{edition.appName}</dd></div>
          <div><dt>Edition</dt><dd>{edition.editionLabel}</dd></div>
          <div><dt>Version</dt><dd className="num">{APP_VERSION}</dd></div>
          <div><dt>Environment</dt><dd>{environment}</dd></div>
          <div><dt>Database</dt><dd>{describeDatabase(status)}</dd></div>
          <div><dt>About</dt><dd>{edition.about}</dd></div>
          <div><dt>Copyright</dt><dd>© {new Date().getFullYear()} Chorvex POS. All rights reserved.</dd></div>
        </dl>
      </SettingsCard>
    </SectionFrame>
  );
}
