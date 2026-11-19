import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { BatchDetailDto, BatchSummaryDto } from '@pos/shared-types';
import { bandTitle, listParamsFor, overviewFromSummary, rowFromDetail, unavailableText } from './batchesApi.js';

const dto = (overrides: Partial<BatchDetailDto> = {}): BatchDetailDto => ({
  id: 'b1', productId: 'p1', batchNumber: 'AMX-01', initialQuantity: 10, quantityReceived: 10, quantityRemaining: 6, manufactureDate: null, expiryDate: '2026-12-01',
  unitCost: '4.50', sellingPrice: null, supplierName: 'Kama', status: 'active', receivedAt: '2026-11-01T09:00:00.000Z', receiptReference: 'GRN-0001', version: 3,
  product: { id: 'p1', name: 'Amoxicillin', sku: 'AMX', unit: 'Pack', status: 'active', trackBatches: true, trackExpiry: true, reorderLevel: 5, sellingPrice: '9.00', genericName: null, dosageForm: null, dosageStrength: null, productType: null, packagingAmount: null, packagingUnit: null },
  expiry: { state: 'expiring', daysRemaining: 13, warningDays: 30 }, sellable: true, unavailableReason: null, value: '27.00',
  ...overrides,
});

const view = { search: '', status: 'all' as const, productId: '', dateField: 'expiry' as const, from: '', to: '', includeEmpty: false, sortKey: 'expiryDate' as const, sortDirection: 'asc' as const, page: 1, pageSize: 10 };

describe('batch screen mapping', () => {
  it('uses the service’s expiry status and days, never its own clock', () => {
    expect(rowFromDetail(dto(), undefined)).toMatchObject({ status: 'expiring-soon', daysToExpiry: 13, available: true, productName: 'Amoxicillin', unit: 'Pack' });
    expect(rowFromDetail(dto({ expiry: { state: 'expired', daysRemaining: -2, warningDays: null }, sellable: false, unavailableReason: 'expired' }), undefined)).toMatchObject({ status: 'expired', available: false });
    expect(rowFromDetail(dto({ expiry: { state: 'no-expiry', daysRemaining: null, warningDays: null }, expiryDate: null }), undefined).status).toBe('no-expiry');
    expect(rowFromDetail(dto({ status: 'recalled', sellable: false, unavailableReason: 'recalled' }), undefined).batch).toMatchObject({ status: 'recalled', version: 3, quantity: 6 });
  });

  it('turns the page’s view into a service query', () => {
    expect(listParamsFor({ ...view, status: 'expiring-soon', sortKey: 'status', search: '  amox ' })).toMatchObject({ state: 'expiring', sort: 'state', search: 'amox' });
    expect(listParamsFor({ ...view, status: 'quarantined' })).toMatchObject({ status: 'quarantined' });
    expect(listParamsFor({ ...view, status: 'quarantined' })).not.toHaveProperty('state');
    expect(listParamsFor({ ...view, status: 'active' }).state).toBe('in-date');
  });

  it('reads the summary cards and band headings from the service', () => {
    const summary = { byState: { expired: 1, expiring: 2, 'in-date': 3, 'no-expiry': 4 }, withStock: { units: 40 }, expired: { units: 5 } } as unknown as BatchSummaryDto;
    expect(overviewFromSummary(summary)).toEqual({ active: 3, expiringSoon: 2, expired: 1, noExpiry: 4, totalUnits: 40, expiredUnits: 5 });
    expect(bandTitle({ fromDays: 0, withinDays: 7 })).toEqual({ title: 'Expiring within 7 days', range: 'Today to 7 days' });
    expect(bandTitle({ fromDays: 8, withinDays: 30 }).range).toBe('8 to 30 days');
    expect(unavailableText('quarantined')).toBe('Quarantined');
    expect(unavailableText(null)).toBeNull();
  });
});

describe('batch screens (static)', () => {
  const page = readFileSync(join(__dirname, '../pages/Batches/BatchesPage.tsx'), 'utf8');
  const details = readFileSync(join(__dirname, '../pages/Batches/BatchDetailsPage.tsx'), 'utf8');
  it('load from the batch service instead of working out expiry themselves', () => {
    expect(page).toMatch(/batchesApi\.list\(/);
    expect(page).toMatch(/batchesApi\.summary\(\)/);
    expect(details).toMatch(/batchesApi\.get\(/);
    expect(details).toMatch(/batchesApi\.movements\(/);
    for (const source of [page, details]) {
      expect(source).not.toMatch(/\b(expiryStatus|daysToExpiry|fefoOrder|buildBatchRows|summarizeBatches|expiryAlerts)\(/);
      expect(source).not.toMatch(/store\.now/);
    }
  });
  it('never edit quantities directly', () => {
    expect(details).not.toMatch(/quantityRemaining\s*:/);
  });
});
