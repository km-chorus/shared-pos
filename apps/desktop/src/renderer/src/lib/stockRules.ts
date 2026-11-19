/**
 * Stock rules shared by every screen that judges stock levels or expiry.
 *
 * The expiry warning windows come from Settings (Inventory preferences); the defaults are 7, 30, 60 and 90 days.
 * The batch service keeps the same four periods and works out the Batch and expiry figures with them.
 * They only decide when a warning is raised. Whether a batch is expired never depends on them: a batch
 * whose expiry date is before today is expired and cannot be sold, whatever the settings say.
 */

export interface ExpiryWindows {
  /** The final warning, for example 7 days: sell or remove now. */
  critical: number;
  /** The urgent warning, for example 30 days. Also the "short expiry" warning when receiving. */
  first: number;
  second: number;
  /** The outer horizon: beyond it a batch is simply in date. */
  third: number;
}

export const DEFAULT_EXPIRY_WINDOWS: ExpiryWindows = { critical: 7, first: 30, second: 60, third: 90 };

/** The four periods as the batch service stores them (ascending days). */
export const windowsToDays = (value: ExpiryWindows) => [value.critical, value.first, value.second, value.third];
export const daysToWindows = (days: number[]): ExpiryWindows | null =>
  days.length === 4 ? { critical: days[0]!, first: days[1]!, second: days[2]!, third: days[3]! } : null;

let windows: ExpiryWindows = { ...DEFAULT_EXPIRY_WINDOWS };

/** The expiry warning windows in force. */
export function expiryWindows(): ExpiryWindows {
  return windows;
}

/** Applied by the settings store when the owner saves new windows (and once at start-up). */
export function setExpiryWindows(next: ExpiryWindows): void {
  windows = { ...next };
}

/** Whole calendar days from today to a date-only expiry value; negative once expired. */
export function calendarDaysRemaining(expiryDate: string, now: Date): number {
  const [year, month, day] = expiryDate.split('-').map(Number);
  const expiryDay = Date.UTC(year!, month! - 1, day!);
  const today = Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
  return Math.round((expiryDay - today) / 86_400_000);
}

/** A product is low on stock when what can be sold is at or below its reorder level. */
export function isLowStock(available: number, reorderLevel: number): boolean {
  return available <= reorderLevel;
}
