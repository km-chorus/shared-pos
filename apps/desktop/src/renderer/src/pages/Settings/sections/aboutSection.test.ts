import { describe, expect, it } from 'vitest';
import { describeDatabase } from './AboutSection.js';

describe('Application information: database line', () => {
  it('reports what the local service says, without connection details', () => {
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'connected', internet: null })).toMatch(/^Connected/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'unavailable', internet: null })).toMatch(/records file could not be opened/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'connected', internet: null })).not.toMatch(/MySQL/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'edition-mismatch', internet: null })).toMatch(/other edition/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'not-configured', internet: null })).toMatch(/DATABASE_URL/);
    expect(describeDatabase({ edition: 'drug-store', api: 'offline', database: 'unavailable', internet: null })).toMatch(/not answering/);
    expect(describeDatabase('checking')).toBe('Checking…');
  });
});
