import { describe, expect, it } from 'vitest';
import { parseRuntimeEnvironment } from './index.js';

describe('parseRuntimeEnvironment', () => {
  it('maps each BUSINESS_EDITION to its edition id and applies defaults', () => {
    const drug = parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: '' });
    expect(drug).toMatchObject({ edition: 'drug-store', API_PORT: 4317, NODE_ENV: 'development', SESSION_IDLE_MINUTES: 120, SESSION_MAX_HOURS: 12 });
    expect(drug.DATABASE_URL).toBeUndefined();
    expect(parseRuntimeEnvironment({ BUSINESS_EDITION: 'agro_chemicals' }).edition).toBe('agro-chemicals');
  });

  it('accepts a SQLite file: URL, relative or absolute', () => {
    expect(parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: 'file:./data/drug-store.db' }).DATABASE_URL).toBe('file:./data/drug-store.db');
    expect(parseRuntimeEnvironment({ BUSINESS_EDITION: 'supermarket', DATABASE_URL: 'file:C:/Users/Shop Owner/AppData/Roaming/MartStock/database/supermarket.db' }).DATABASE_URL).toMatch(/supermarket\.db$/);
  });

  it('rejects unsupported editions, server addresses (MySQL with the way forward) and a file: URL without a file', () => {
    expect(() => parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug-store' })).toThrow(/BUSINESS_EDITION/);
    expect(() => parseRuntimeEnvironment({ BUSINESS_EDITION: 'unknown' })).toThrow();
    expect(() => parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/drug_store_db' })).toThrow(/file: URL/);
    expect(() => parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: 'mysql://u:p@127.0.0.1:3306/drug_store_db' })).toThrow(/SQLite file/);
    expect(() => parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: 'file:' })).toThrow(/database file/);
  });

  it('requires a long client secret when one is set', () => {
    expect(() => parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', API_CLIENT_SECRET: 'short' })).toThrow(/API_CLIENT_SECRET/);
    expect(parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', API_CLIENT_SECRET: 'x'.repeat(32) }).API_CLIENT_SECRET).toHaveLength(32);
  });

  it('never repeats a rejected value in the error message', () => {
    const secretValue = 'not-a-url-with-sensitive-text';
    let errorMessage = '';
    try {
      parseRuntimeEnvironment({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: secretValue, API_CLIENT_SECRET: 'tiny-secret' });
    } catch (error) {
      errorMessage = error instanceof Error ? error.message : '';
    }
    expect(errorMessage).toContain('DATABASE_URL');
    expect(errorMessage).not.toContain(secretValue);
    expect(errorMessage).not.toContain('tiny-secret');
  });
});
