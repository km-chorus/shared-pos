import { describe, expect, it } from 'vitest';
import { INSTALLED_EDITIONS, packagedEdition, WINDOW_TITLES } from './editions.js';

describe('installed editions', () => {
  it('has one row per edition, each with its own data folder, title and database', () => {
    expect(Object.keys(INSTALLED_EDITIONS)).toEqual(['drug_store', 'agro_chemicals', 'supermarket']);
    expect(INSTALLED_EDITIONS.supermarket).toEqual({ id: 'supermarket', appName: 'MartStock', title: 'MartStock | Supermarket', databaseFile: 'supermarket.db' });
    for (const field of ['id', 'appName', 'title', 'databaseFile'] as const) {
      const values = Object.values(INSTALLED_EDITIONS).map((entry) => entry[field]);
      expect(new Set(values).size).toBe(values.length);
    }
    expect(WINDOW_TITLES.supermarket).toBe('MartStock | Supermarket');
    expect(WINDOW_TITLES['drug-store']).toBe('MedStock | Drug Store');
  });

  it('reads the packaged edition, and never turns the Supermarket edition into another one', () => {
    expect(packagedEdition('supermarket')).toBe('supermarket');
    expect(packagedEdition('agro_chemicals')).toBe('agro_chemicals');
    expect(packagedEdition('drug_store')).toBe('drug_store');
    expect(packagedEdition('cloud')).toBe('drug_store');
    expect(packagedEdition(undefined)).toBe('drug_store');
  });
});
