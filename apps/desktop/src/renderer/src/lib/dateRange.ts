import { toIsoDate } from './format.js';

/** Date-range presets shared by the history pages (sales, reports). */

export const DATE_PRESETS = {
  today: 'Today',
  yesterday: 'Yesterday',
  last7: 'Last 7 days',
  thisMonth: 'This month',
  last30: 'Last 30 days',
  lastMonth: 'Last month',
  thisYear: 'This year',
  all: 'All time',
  custom: 'Custom range',
} as const;
export type DatePreset = keyof typeof DATE_PRESETS;

/** Inclusive local dates (YYYY-MM-DD); empty means no limit on that side. */
export interface DateRange {
  from: string;
  to: string;
}

export function resolveDateRange(preset: DatePreset, custom: DateRange, now: Date): DateRange {
  const day = (offset: number) => toIsoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  const today = day(0);
  switch (preset) {
    case 'today': return { from: today, to: today };
    case 'yesterday': return { from: day(-1), to: day(-1) };
    case 'last7': return { from: day(-6), to: today };
    case 'thisMonth': return { from: toIsoDate(new Date(now.getFullYear(), now.getMonth(), 1)), to: today };
    case 'last30': return { from: day(-29), to: today };
    case 'lastMonth': return { from: toIsoDate(new Date(now.getFullYear(), now.getMonth() - 1, 1)), to: toIsoDate(new Date(now.getFullYear(), now.getMonth(), 0)) };
    case 'thisYear': return { from: toIsoDate(new Date(now.getFullYear(), 0, 1)), to: today };
    case 'all': return { from: '', to: '' };
    case 'custom': return custom;
  }
}

/** True when a local calendar day (YYYY-MM-DD) falls inside the range. */
export function dayInRange(day: string, range: DateRange): boolean {
  return (!range.from || day >= range.from) && (!range.to || day <= range.to);
}
