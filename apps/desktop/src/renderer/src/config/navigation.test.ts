import { describe, expect, it } from 'vitest';
import { getNavigationItem, getNavigationSection, navigationItems, navigationSections } from './navigation.js';

describe('Drug Store navigation', () => {
  it('contains exactly the eight modules in scope, in order', () => {
    expect(navigationItems.map((item) => item.label)).toEqual([
      'Dashboard', 'Products', 'Stock management', 'Batch and expiry',
      'Point of sale', 'Sales history', 'Reports', 'Settings',
    ]);
    const paths = navigationItems.map((item) => item.path);
    expect(new Set(paths).size).toBe(paths.length);
    expect(navigationSections.map((section) => section.label)).toEqual(['Overview', 'Inventory', 'Sales', 'Store']);
  });

  it('has no entry for the removed modules', () => {
    for (const path of ['/categories', '/users', '/suppliers', '/expenses', '/purchases']) {
      expect(getNavigationItem(path)).toBeUndefined();
    }
    const text = JSON.stringify(navigationSections.map((section) => [section.label, section.items.map((item) => [item.label, item.description])])).toLowerCase();
    expect(text).not.toMatch(/categor|supplier|expense|users|purchas/);
  });

  it('finds the section a page belongs to', () => {
    expect(getNavigationSection('/batches')?.label).toBe('Inventory');
    expect(getNavigationSection('/missing')).toBeUndefined();
  });

  it('maps product sub-pages to the Products item', () => {
    expect(getNavigationItem('/products/new')?.label).toBe('Products');
    expect(getNavigationItem('/products/prd-001/edit')?.label).toBe('Products');
    expect(getNavigationItem('/productsx')).toBeUndefined();
  });
});
