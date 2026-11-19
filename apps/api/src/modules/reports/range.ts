import type { ReportPreset, ReportRangeDto } from '@pos/shared-types';
import { AppError } from '../../http/errors.js';
import { addDays, businessDayStart, businessRange, daysBetween } from '../batches/expiry.js';

/**
 * Report periods, always in business dates (the business's own calendar, Africa/Accra by default) and
 * resolved here, never by a computer's clock. Weeks run Monday to Sunday. Ranges are inclusive; as
 * instants they are [from 00:00, the day after `to` 00:00) in the business time zone.
 */

/** The longest custom range one request may cover, so a report can never scan unbounded history. */
export const MAX_RANGE_DAYS = 1100;

const weekday = (day: string) => (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday = 0
const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
const previousMonthStart = (day: string) => {
  const [year, month] = day.split('-').map(Number);
  return month === 1 ? `${year! - 1}-12-01` : `${year}-${String(month! - 1).padStart(2, '0')}-01`;
};

export function resolveRange(preset: ReportPreset, today: string, timeZone: string, custom: { from?: string | undefined; to?: string | undefined } = {}): ReportRangeDto {
  let from: string;
  let to = today;
  switch (preset) {
    case 'today': from = today; break;
    case 'yesterday': from = addDays(today, -1); to = from; break;
    case 'last7': from = addDays(today, -6); break;
    case 'last30': from = addDays(today, -29); break;
    case 'thisWeek': from = addDays(today, -weekday(today)); break;
    case 'lastWeek': from = addDays(today, -weekday(today) - 7); to = addDays(from, 6); break;
    case 'thisMonth': from = monthStart(today); break;
    case 'lastMonth': from = previousMonthStart(today); to = addDays(monthStart(today), -1); break;
    case 'thisYear': from = `${today.slice(0, 4)}-01-01`; break;
    default: {
      if (!custom.from || !custom.to) throw new AppError(400, 'VALIDATION_ERROR', 'Choose both dates for a custom range.', [{ path: 'query.from', message: 'Choose both dates.' }]);
      from = custom.from;
      to = custom.to;
    }
  }
  if (from > to) throw new AppError(400, 'VALIDATION_ERROR', 'The end date must be on or after the start date.', [{ path: 'query.to', message: 'Must be on or after the start date.' }]);
  if (daysBetween(from, to) + 1 > MAX_RANGE_DAYS) throw new AppError(400, 'VALIDATION_ERROR', `Choose at most ${MAX_RANGE_DAYS} days.`, [{ path: 'query.from', message: `At most ${MAX_RANGE_DAYS} days.` }]);
  return { preset, from, to, today, timeZone };
}

/** The range as instants for SQL, and the time zone's offset in minutes for grouping sales by local day. */
export function rangeInstants(range: { from: string; to: string; timeZone: string }) {
  const { gte, lt } = businessRange(range.from, range.to, range.timeZone);
  const offsetMinutes = Math.round((Date.parse(`${range.from}T00:00:00.000Z`) - businessDayStart(range.from, range.timeZone).getTime()) / 60_000);
  return { gte, lt, offsetMinutes };
}

/** The same number of days immediately before the range, for "compared with the previous period". */
export function previousRange(range: { from: string; to: string }): { from: string; to: string } {
  const length = daysBetween(range.from, range.to) + 1;
  return { from: addDays(range.from, -length), to: addDays(range.from, -1) };
}

/** Every period key in the range: days, Mondays of weeks, or months. */
export function periodKeys(range: { from: string; to: string }, groupBy: 'day' | 'week' | 'month'): string[] {
  const keys: string[] = [];
  if (groupBy === 'month') {
    for (let month = monthStart(range.from); month <= range.to; ) {
      keys.push(month.slice(0, 7));
      const [year, value] = month.split('-').map(Number);
      month = value === 12 ? `${year! + 1}-01-01` : `${year}-${String(value! + 1).padStart(2, '0')}-01`;
    }
    return keys;
  }
  const step = groupBy === 'week' ? 7 : 1;
  for (let day = groupBy === 'week' ? addDays(range.from, -weekday(range.from)) : range.from; day <= range.to; day = addDays(day, step)) keys.push(day);
  return keys;
}

/** Daily up to 92 days, weekly up to about a year, monthly beyond: charts and tables stay readable. */
export function defaultGrouping(range: { from: string; to: string }): 'day' | 'week' | 'month' {
  const days = daysBetween(range.from, range.to) + 1;
  return days <= 92 ? 'day' : days <= 371 ? 'week' : 'month';
}
