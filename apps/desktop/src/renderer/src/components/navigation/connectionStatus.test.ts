import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeConnection } from './connectionStatus.js';

const service = (database: 'connected' | 'unavailable' | 'edition-mismatch' | 'not-configured', api: 'online' | 'offline' = 'online') => ({ edition: 'drug-store' as const, api, database });

describe('sidebar connection status', () => {
  it('says Online when the records are reachable and the internet is up', () => {
    expect(describeConnection(service('connected'), true)).toEqual({ tone: 'positive', title: 'Online', detail: 'Records saved on this computer' });
  });

  it('treats a lost internet connection as normal: sales keep working', () => {
    expect(describeConnection(service('connected'), false)).toEqual({ tone: 'positive', title: 'No internet', detail: 'Sales keep working' });
  });

  it('shows a problem only when the local service or its database is not answering', () => {
    expect(describeConnection(null, true)).toMatchObject({ tone: 'negative', title: 'Reconnecting…' });
    expect(describeConnection(service('unavailable', 'offline'), true)).toMatchObject({ tone: 'negative', title: 'Reconnecting…' });
    expect(describeConnection(service('unavailable'), true)).toMatchObject({ tone: 'negative', detail: 'Waiting for the database' });
    expect(describeConnection(service('edition-mismatch'), true)).toMatchObject({ tone: 'negative', title: 'Wrong database' });
    expect(describeConnection(service('not-configured'), true)).toMatchObject({ tone: 'negative', title: 'Not set up' });
    expect(describeConnection('checking', true)).toMatchObject({ tone: 'neutral', title: 'Checking…' });
  });

  it('is no longer a fixed "Working offline" label', () => {
    const sidebar = readFileSync(join(__dirname, 'AppSidebar.tsx'), 'utf8');
    expect(sidebar).not.toMatch(/Working offline/);
    expect(sidebar).toMatch(/useConnectionStatus\(\)/);
  });
});
