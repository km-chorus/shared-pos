import { describe, expect, it } from 'vitest';
import { describeDatabase } from './AboutSection.js';

describe('Application information: database line', () => {
  it('reports what the local service says, without connection details', () => {
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'connected' })).toMatch(/^Connected/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'unavailable' })).toMatch(/MySQL service/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'edition-mismatch' })).toMatch(/other edition/);
    expect(describeDatabase({ edition: 'drug-store', api: 'online', database: 'not-configured' })).toMatch(/DATABASE_URL/);
    expect(describeDatabase({ edition: 'drug-store', api: 'offline', database: 'unavailable' })).toMatch(/not answering/);
    expect(describeDatabase('checking')).toBe('Checking…');
  });
});
