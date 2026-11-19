import type { BatchUnavailableReason, ExpiryState } from '@pos/shared-types';

/**
 * Expiry rules, worked out on the server for the business's own calendar date. The screens show these
 * results; they never decide on their own (a computer clock or a browser's time zone can be wrong).
 *
 * - A batch is EXPIRED once its expiry date is before today. It is still sellable on the expiry date.
 * - EXPIRING: from today up to the longest warning period (90 days by default).
 * - IN-DATE: beyond that. NO-EXPIRY: no expiry date (products that don't track expiry, such as many
 *   fertilizers and seeds). A batch without an expiry date is never treated as expired.
 */

export const DEFAULT_WARNING_DAYS = [7, 30, 60, 90] as const;
export const DEFAULT_TIME_ZONE = 'Africa/Accra';

/** Today's date (YYYY-MM-DD) in the business's time zone. */
export function businessDate(now: Date, timeZone: string = DEFAULT_TIME_ZONE): string {
  try {
    // en-CA formats as YYYY-MM-DD.
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return new Intl.DateTimeFormat('en-CA', { timeZone: DEFAULT_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  }
}

const dayNumber = (isoDay: string) => {
  const [year, month, day] = isoDay.split('-').map(Number);
  return Date.UTC(year!, month! - 1, day!) / 86_400_000;
};

/** Whole calendar days from `today` to `isoDay` (negative when it is in the past). */
export function daysBetween(today: string, isoDay: string): number {
  return Math.round(dayNumber(isoDay) - dayNumber(today));
}

/** `today` plus `days` calendar days. */
export function addDays(today: string, days: number): string {
  return new Date((dayNumber(today) + days) * 86_400_000).toISOString().slice(0, 10);
}

/** Warning periods as stored: distinct whole days, ascending. Falls back to the defaults. */
export function normaliseWarningDays(value: unknown): number[] {
  if (!Array.isArray(value)) return [...DEFAULT_WARNING_DAYS];
  const days = [...new Set(value.filter((item): item is number => Number.isInteger(item) && item >= 1 && item <= 730))].sort((a, b) => a - b);
  return days.length > 0 && days.length <= 4 ? days : [...DEFAULT_WARNING_DAYS];
}

export interface ExpiryInfo {
  state: ExpiryState;
  daysRemaining: number | null;
  warningDays: number | null;
}

export function expiryInfo(expiryDate: string | null, today: string, warningDays: readonly number[]): ExpiryInfo {
  if (!expiryDate) return { state: 'no-expiry', daysRemaining: null, warningDays: null };
  const daysRemaining = daysBetween(today, expiryDate);
  if (daysRemaining < 0) return { state: 'expired', daysRemaining, warningDays: null };
  const within = warningDays.find((days) => daysRemaining <= days) ?? null;
  return { state: within === null ? 'in-date' : 'expiring', daysRemaining, warningDays: within };
}

export interface SellabilityInput {
  quantityRemaining: number;
  expiryDate: string | null;
  status: 'ACTIVE' | 'QUARANTINED' | 'RECALLED';
  productActive: boolean;
}

/** The first reason a batch can't be sold, or null. Restrictions come before emptiness, so they stay visible. */
export function unavailableReason(batch: SellabilityInput, today: string): BatchUnavailableReason | null {
  if (batch.status === 'RECALLED') return 'recalled';
  if (batch.status === 'QUARANTINED') return 'quarantined';
  if (batch.expiryDate && batch.expiryDate < today) return 'expired';
  if (batch.quantityRemaining <= 0) return 'empty';
  if (!batch.productActive) return 'product-inactive';
  return null;
}

/* ---------- FEFO ---------- */

export interface FefoCandidate {
  id: string;
  batchNumber: string | null;
  expiryDate: string | null;
  receivedAt: Date;
  createdAt: Date;
  quantityRemaining: number;
  unitCost: string;
  status: 'ACTIVE' | 'QUARANTINED' | 'RECALLED';
}

/**
 * The FEFO selling order. Only batches that can be sold take part: active, holding stock and not expired.
 * Earliest expiry first; batches without an expiry date come after every dated batch. Ties (and products
 * without expiry dates) go oldest delivery first (FIFO), then oldest record, then id, so the order is
 * always the same.
 */
export function fefoOrder<T extends FefoCandidate>(batches: T[], today: string): T[] {
  return batches
    .filter((batch) => batch.status === 'ACTIVE' && batch.quantityRemaining > 0 && (!batch.expiryDate || batch.expiryDate >= today))
    .sort((left, right) =>
      (left.expiryDate ?? '9999-12-31').localeCompare(right.expiryDate ?? '9999-12-31')
      || left.receivedAt.getTime() - right.receivedAt.getTime()
      || left.createdAt.getTime() - right.createdAt.getTime()
      || left.id.localeCompare(right.id));
}

export interface FefoPlan<T> {
  allocations: Array<{ batch: T; quantity: number }>;
  available: number;
  shortfall: number;
}

/** Splits `quantity` over the batches in FEFO order. Plans only; nothing is changed. */
export function planFefo<T extends FefoCandidate>(batches: T[], quantity: number, today: string): FefoPlan<T> {
  const ordered = fefoOrder(batches, today);
  const available = ordered.reduce((sum, batch) => sum + batch.quantityRemaining, 0);
  let remaining = quantity;
  const allocations: Array<{ batch: T; quantity: number }> = [];
  for (const batch of ordered) {
    if (remaining === 0) break;
    const take = Math.min(batch.quantityRemaining, remaining);
    allocations.push({ batch, quantity: take });
    remaining -= take;
  }
  return { allocations, available, shortfall: remaining };
}

/* ---------- Business days as instants ---------- */

/** How far the business time zone is ahead of UTC at `at`, in milliseconds. */
function zoneOffsetMs(at: Date, timeZone: string): number {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(at);
  } catch {
    return 0;
  }
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** The instant a business day (YYYY-MM-DD) starts in the business time zone. */
export function businessDayStart(day: string, timeZone: string = DEFAULT_TIME_ZONE): Date {
  const guess = new Date(`${day}T00:00:00.000Z`);
  return new Date(guess.getTime() - zoneOffsetMs(guess, timeZone));
}

/** [from 00:00, the day after `to` 00:00) in the business time zone, for date-range filters. */
export function businessRange(from: string, to: string, timeZone: string = DEFAULT_TIME_ZONE): { gte: Date; lt: Date } {
  return { gte: businessDayStart(from, timeZone), lt: businessDayStart(addDays(to, 1), timeZone) };
}
