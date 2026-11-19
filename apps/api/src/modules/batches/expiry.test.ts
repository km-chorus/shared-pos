import { describe, expect, it } from 'vitest';
import { addDays, businessDate, businessDayStart, businessRange, daysBetween, expiryInfo, fefoOrder, normaliseWarningDays, planFefo, unavailableReason, type FefoCandidate } from './expiry.js';
import { expiryBands } from './batches.repository.js';

const WARN = [7, 30, 60, 90];
const TODAY = '2026-11-18';

describe('business date', () => {
  it('uses the business time zone, not the computer clock', () => {
    // 23:30 UTC on 18 Nov is still the 18th in Accra (UTC+0) but already the 19th in Lagos (UTC+1).
    const late = new Date('2026-11-18T23:30:00.000Z');
    expect(businessDate(late, 'Africa/Accra')).toBe('2026-11-18');
    expect(businessDate(late, 'Africa/Lagos')).toBe('2026-11-19');
    expect(businessDate(late, 'Not/A_Zone')).toBe('2026-11-18');
  });

  it('counts whole calendar days across months, years and leap days', () => {
    expect(daysBetween(TODAY, TODAY)).toBe(0);
    expect(daysBetween(TODAY, '2026-11-17')).toBe(-1);
    expect(daysBetween('2027-12-31', '2028-03-01')).toBe(61);
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays(TODAY, 90)).toBe('2027-02-16');
  });
});

describe('expiry status', () => {
  it('is expired only after the expiry date; the expiry day itself still sells', () => {
    expect(expiryInfo('2026-11-17', TODAY, WARN)).toEqual({ state: 'expired', daysRemaining: -1, warningDays: null });
    expect(expiryInfo(TODAY, TODAY, WARN)).toEqual({ state: 'expiring', daysRemaining: 0, warningDays: 7 });
  });

  it('puts each batch in its shortest warning period', () => {
    expect(expiryInfo('2026-11-25', TODAY, WARN).warningDays).toBe(7);
    expect(expiryInfo('2026-11-26', TODAY, WARN).warningDays).toBe(30);
    expect(expiryInfo('2027-01-17', TODAY, WARN).warningDays).toBe(60);
    expect(expiryInfo('2027-02-16', TODAY, WARN)).toEqual({ state: 'expiring', daysRemaining: 90, warningDays: 90 });
    expect(expiryInfo('2027-02-17', TODAY, WARN)).toEqual({ state: 'in-date', daysRemaining: 91, warningDays: null });
  });

  it('never marks a product without an expiry date as expired', () => {
    expect(expiryInfo(null, TODAY, WARN)).toEqual({ state: 'no-expiry', daysRemaining: null, warningDays: null });
    expect(unavailableReason({ quantityRemaining: 5, expiryDate: null, status: 'ACTIVE', productActive: true }, TODAY)).toBeNull();
  });

  it('follows configured warning periods and falls back to the defaults for bad values', () => {
    expect(expiryInfo('2026-12-10', TODAY, [14, 45]).warningDays).toBe(45);
    expect(normaliseWarningDays([90, 30, 30, 7])).toEqual([7, 30, 90]);
    expect(normaliseWarningDays('nope')).toEqual(WARN);
    expect(normaliseWarningDays([0, -3])).toEqual(WARN);
    expect(normaliseWarningDays([1, 2, 3, 4, 5])).toEqual(WARN);
  });

  it('gives the reason a batch cannot be sold', () => {
    const base = { quantityRemaining: 5, expiryDate: '2027-01-01', status: 'ACTIVE' as const, productActive: true };
    expect(unavailableReason(base, TODAY)).toBeNull();
    expect(unavailableReason({ ...base, status: 'RECALLED' }, TODAY)).toBe('recalled');
    expect(unavailableReason({ ...base, status: 'QUARANTINED' }, TODAY)).toBe('quarantined');
    expect(unavailableReason({ ...base, expiryDate: '2026-11-01' }, TODAY)).toBe('expired');
    expect(unavailableReason({ ...base, quantityRemaining: 0 }, TODAY)).toBe('empty');
    expect(unavailableReason({ ...base, productActive: false }, TODAY)).toBe('product-inactive');
  });

  it('builds non-overlapping bands', () => {
    const bands = expiryBands(WARN, [{ days: 0, batches: 1, units: 2, value: '3.00' }, { days: 7, batches: 1, units: 1, value: '1.50' }, { days: 8, batches: 2, units: 4, value: '6.00' }, { days: 90, batches: 1, units: 9, value: '9.00' }]);
    expect(bands.map((band) => [band.fromDays, band.withinDays, band.batches, band.units, band.value])).toEqual([[0, 7, 2, 3, '4.50'], [8, 30, 2, 4, '6.00'], [31, 60, 0, 0, '0.00'], [61, 90, 1, 9, '9.00']]);
  });
});

const batch = (id: string, expiryDate: string | null, quantityRemaining: number, received: string, extra: Partial<FefoCandidate> = {}): FefoCandidate => ({
  id, batchNumber: id.toUpperCase(), expiryDate, quantityRemaining, unitCost: '1.00', status: 'ACTIVE',
  receivedAt: new Date(`${received}T09:00:00Z`), createdAt: new Date(`${received}T09:00:00Z`), ...extra,
});

describe('FEFO order and allocation', () => {
  it('sells the earliest expiry first and skips expired, empty, quarantined and recalled batches', () => {
    const batches = [
      batch('late', '2027-06-30', 10, '2026-10-01'),
      batch('soon', '2026-12-31', 5, '2026-11-10'),
      batch('expired', '2026-11-17', 50, '2026-01-01'),
      batch('empty', '2026-11-30', 0, '2026-01-01'),
      batch('held', '2026-11-20', 9, '2026-01-01', { status: 'QUARANTINED' }),
      batch('recalled', '2026-11-21', 9, '2026-01-01', { status: 'RECALLED' }),
      batch('today', TODAY, 2, '2026-11-01'),
    ];
    expect(fefoOrder(batches, TODAY).map((item) => item.id)).toEqual(['today', 'soon', 'late']);
  });

  it('puts batches without an expiry date last, and orders them oldest delivery first', () => {
    const batches = [batch('newer', null, 5, '2026-11-10'), batch('dated', '2028-01-01', 5, '2026-11-15'), batch('older', null, 5, '2026-09-01')];
    expect(fefoOrder(batches, TODAY).map((item) => item.id)).toEqual(['dated', 'older', 'newer']);
  });

  it('breaks expiry ties by the oldest delivery, then the id', () => {
    const batches = [batch('b', '2027-01-01', 5, '2026-11-02'), batch('a', '2027-01-01', 5, '2026-11-02'), batch('c', '2027-01-01', 5, '2026-11-01')];
    expect(fefoOrder(batches, TODAY).map((item) => item.id)).toEqual(['c', 'a', 'b']);
  });

  it('spreads a quantity over several batches and reports a shortfall', () => {
    const batches = [batch('x', '2026-12-01', 3, '2026-11-01'), batch('y', '2027-01-01', 4, '2026-11-01'), batch('z', '2026-11-01', 100, '2026-10-01')];
    const plan = planFefo(batches, 5, TODAY);
    expect(plan.allocations.map((item) => [item.batch.id, item.quantity])).toEqual([['x', 3], ['y', 2]]);
    expect(plan).toMatchObject({ available: 7, shortfall: 0 });
    expect(planFefo(batches, 9, TODAY)).toMatchObject({ available: 7, shortfall: 2 });
  });
});

describe('business days as instants', () => {
  it('starts each day at local midnight in the business time zone', () => {
    expect(businessDayStart('2026-11-18', 'Africa/Accra').toISOString()).toBe('2026-11-18T00:00:00.000Z');
    expect(businessDayStart('2026-11-18', 'Africa/Lagos').toISOString()).toBe('2026-11-17T23:00:00.000Z');
    expect(businessRange('2026-11-01', '2026-11-30', 'Africa/Accra')).toEqual({ gte: new Date('2026-11-01T00:00:00.000Z'), lt: new Date('2026-12-01T00:00:00.000Z') });
  });
});
