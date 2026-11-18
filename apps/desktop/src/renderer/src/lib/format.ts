/**
 * Display formats shared by every screen, receipts included. Currency is the Ghana cedi; the date and
 * time styles come from Settings (Business information) and are applied here, so all modules follow them.
 * Stored values never change format: dates stay YYYY-MM-DD and times ISO, whatever is displayed.
 */

export const DATE_FORMATS = {
  'd MMM yyyy': '16 Nov 2026',
  'dd/MM/yyyy': '16/11/2026',
  'yyyy-MM-dd': '2026-11-16',
} as const;
export type DateFormat = keyof typeof DATE_FORMATS;

export const TIME_FORMATS = {
  '24h': '14:05 (24-hour)',
  '12h': '2:05 pm (12-hour)',
} as const;
export type TimeFormat = keyof typeof TIME_FORMATS;

export interface DisplayFormats {
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

export const DEFAULT_DISPLAY_FORMATS: DisplayFormats = { dateFormat: 'd MMM yyyy', timeFormat: '24h' };

let formats: DisplayFormats = { ...DEFAULT_DISPLAY_FORMATS };
let timeFormatter = makeTimeFormatter(formats.timeFormat);

function makeTimeFormatter(format: TimeFormat) {
  return new Intl.DateTimeFormat('en-GH', { hour: format === '12h' ? 'numeric' : '2-digit', minute: '2-digit', hour12: format === '12h' });
}

/** Applied by the settings store when the owner saves new formats (and once at start-up). */
export function setDisplayFormats(next: DisplayFormats): void {
  formats = { ...next };
  timeFormatter = makeTimeFormatter(formats.timeFormat);
}

export function displayFormats(): DisplayFormats {
  return formats;
}

/** Cedi amounts with two decimals and the sign before the symbol: GH₵1,250.00, −GH₵131.20. */
export function formatGhc(amount: number, maximumFractionDigits = 2): string {
  const formattedAmount = new Intl.NumberFormat('en-GH', {
    minimumFractionDigits: maximumFractionDigits === 2 ? 2 : 0,
    maximumFractionDigits,
  }).format(Math.abs(amount));
  return amount < 0 ? `−GH₵${formattedAmount}` : `GH₵${formattedAmount}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sept', 'Oct', 'Nov', 'Dec'];
const pad = (value: number) => String(value).padStart(2, '0');

function formatDateParts(year: number, month: number, day: number): string {
  switch (formats.dateFormat) {
    case 'dd/MM/yyyy': return `${pad(day)}/${pad(month)}/${year}`;
    case 'yyyy-MM-dd': return `${year}-${pad(month)}-${pad(day)}`;
    default: return `${day} ${MONTHS[month - 1]} ${year}`;
  }
}

/** A date-only value (YYYY-MM-DD) shown as a local calendar date, never shifted by time zone. */
export function formatCalendarDate(isoDate: string): string {
  const [year, month, day] = isoDate.split('-').map(Number);
  return formatDateParts(year!, month!, day!);
}

/** A percentage with one decimal and a true minus sign, matching formatGhc: 38.6%, −5.9%. */
export function formatPercent(value: number): string {
  const text = `${Math.abs(value).toFixed(1)}%`;
  return value < 0 && text !== '0.0%' ? `−${text}` : text;
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** A local calendar date as YYYY-MM-DD, the format date inputs and expiry dates use. */
export function toIsoDate(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** The time of day in the chosen style: 14:05 or 2:05 pm. */
export function formatTime(isoDateTime: string): string {
  return timeFormatter.format(new Date(isoDateTime));
}

/** Date and time in the chosen styles: 16 Nov 2026, 14:05. */
export function formatDateTime(isoDateTime: string): string {
  const date = new Date(isoDateTime);
  return `${formatDateParts(date.getFullYear(), date.getMonth() + 1, date.getDate())}, ${formatTime(isoDateTime)}`;
}
