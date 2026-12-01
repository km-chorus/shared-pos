import { DEFAULT_DISPLAY_FORMATS, DATE_FORMATS, TIME_FORMATS, type DateFormat, type TimeFormat } from '../lib/format.js';
import { DEFAULT_EXPIRY_WINDOWS } from '../lib/stockRules.js';
import { isValidEmail, isValidGhanaPostGps, isValidPhone } from '../lib/validation.js';
import { isPaymentMethod, PAYMENT_METHODS, type PaymentMethod, type UnitOfMeasure } from '../inventory/types.js';
import { edition } from '../edition/edition.js';

/**
 * Store settings: one shared record, edited section by section on the Settings page and read by the
 * POS, receipts, Sales history, Stock, Batch & Expiry, Products, the Dashboard and Reports.
 * Saving a section replaces only that section. Passwords are never part of settings.
 */

export type PaperWidth = '58mm' | '80mm';

export interface BusinessSettings {
  name: string;
  address: string;
  phone: string;
  email: string;
  /** Ghana Post GPS digital address; optional. */
  gpsAddress: string;
  /** A small image kept as a data URL on this computer. */
  logoDataUrl: string | null;
  dateFormat: DateFormat;
  timeFormat: TimeFormat;
}

/** Fixed for both editions: shown in Settings, not editable. */
export const LOCALE = { currency: 'Ghana Cedi (GH₵)', currencyCode: 'GHS', country: 'Ghana', timeZone: 'Africa/Accra' } as const;

export interface ReceiptSettings {
  /** Blank means "use the business details". */
  header: string;
  address: string;
  phone: string;
  showLogo: boolean;
  footer: string;
  paperWidth: PaperWidth;
  showReference: boolean;
  showPaymentMethod: boolean;
  showAmountReceived: boolean;
  showChange: boolean;
}

export type PrintPreference = 'preview' | 'auto';

export interface SalesSettings {
  /** Which method the payment screen starts on. The cashier can always switch. */
  defaultPaymentMethod: PaymentMethod;
  /** Ask "Complete this sale?" before recording it. */
  confirmBeforeComplete: boolean;
  /** After a sale: show the receipt with a Print button, or open the print dialog straight away. */
  printPreference: PrintPreference;
}

export interface InventorySettings {
  /** Reorder level suggested for new products. Each product keeps its own level. */
  defaultReorderLevel: number;
  /** Low-stock items in the Dashboard's attention list. Stock statuses are shown regardless. */
  lowStockAlerts: boolean;
  expiryWarningDays: { critical: number; first: number; second: number; third: number };
  /** Batch and expiry tracking switched on for new products. */
  defaultTrackBatches: boolean;
  /** Unit of measure suggested for new products. */
  defaultUnit: UnitOfMeasure;
}

export type BackupFrequency = 'daily' | 'weekly';

export interface BackupSettings {
  /** A preference only: backups are not connected in this version. */
  frequency: BackupFrequency;
}

export interface Settings {
  business: BusinessSettings;
  receipt: ReceiptSettings;
  sales: SalesSettings;
  inventory: InventorySettings;
  backup: BackupSettings;
}

export type SettingsSection = keyof Settings;

export const DEFAULT_SETTINGS: Settings = {
  business: {
    name: edition.defaultBusinessName,
    address: '',
    phone: '',
    email: '',
    gpsAddress: '',
    logoDataUrl: null,
    ...DEFAULT_DISPLAY_FORMATS,
  },
  receipt: {
    header: '',
    address: '',
    phone: '',
    showLogo: false,
    footer: edition.defaultReceiptFooter,
    paperWidth: '80mm',
    showReference: true,
    showPaymentMethod: true,
    showAmountReceived: true,
    showChange: true,
  },
  // The print dialog opens by itself after every sale; the owner can switch it off in Settings › Sales.
  sales: { defaultPaymentMethod: 'Cash', confirmBeforeComplete: true, printPreference: 'auto' },
  inventory: { defaultReorderLevel: 10, lowStockAlerts: true, expiryWarningDays: { ...DEFAULT_EXPIRY_WINDOWS }, defaultTrackBatches: edition.defaultTrackBatches, defaultUnit: edition.defaultUnit },
  backup: { frequency: 'daily' },
};

/* ---------- Validation ---------- */

export type FieldErrors = Record<string, string>;

export const MAX_LOGO_BYTES = 300 * 1024;
export const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

export function validateBusiness(values: BusinessSettings): FieldErrors {
  const errors: FieldErrors = {};
  if (!values.name.trim()) errors.name = 'Enter the business name.';
  else if (values.name.trim().length > 80) errors.name = 'Keep it under 80 characters.';
  if (!values.address.trim()) errors.address = 'Enter the business address. It is printed on receipts.';
  else if (values.address.trim().length > 160) errors.address = 'Keep it under 160 characters.';
  if (!values.phone.trim()) errors.phone = 'Enter a phone number. It is printed on receipts.';
  else if (!isValidPhone(values.phone)) errors.phone = 'Enter a phone number, for example 024 123 4567.';
  if (values.email.trim() && !isValidEmail(values.email)) errors.email = 'Enter an email address, for example shop@example.com.';
  if (values.gpsAddress.trim() && !isValidGhanaPostGps(values.gpsAddress)) errors.gpsAddress = 'Enter a Ghana Post GPS address, for example GA-123-4567.';
  if (!(values.dateFormat in DATE_FORMATS)) errors.dateFormat = 'Choose a date format.';
  if (!(values.timeFormat in TIME_FORMATS)) errors.timeFormat = 'Choose a time format.';
  return errors;
}

export function validateReceipt(values: ReceiptSettings): FieldErrors {
  const errors: FieldErrors = {};
  if (values.header.trim().length > 60) errors.header = 'Keep it under 60 characters so it fits the paper.';
  if (values.address.trim().length > 160) errors.address = 'Keep it under 160 characters.';
  if (values.phone.trim() && !isValidPhone(values.phone)) errors.phone = 'Enter a phone number, for example 024 123 4567.';
  if (values.footer.trim().length > 160) errors.footer = 'Keep it under 160 characters.';
  if (values.paperWidth !== '58mm' && values.paperWidth !== '80mm') errors.paperWidth = 'Choose 58mm or 80mm.';
  return errors;
}

export function validateSales(values: SalesSettings): FieldErrors {
  const errors: FieldErrors = {};
  if (!isPaymentMethod(values.defaultPaymentMethod)) errors.defaultPaymentMethod = 'Choose Cash or Mobile Money.';
  if (values.printPreference !== 'preview' && values.printPreference !== 'auto') errors.printPreference = 'Choose a printing preference.';
  return errors;
}

const wholeIn = (value: number, min: number, max: number) => Number.isInteger(value) && value >= min && value <= max;

export function validateInventory(values: InventorySettings): FieldErrors {
  const errors: FieldErrors = {};
  if (!wholeIn(values.defaultReorderLevel, 0, 100_000)) errors.defaultReorderLevel = 'Enter a whole number from 0.';
  const { critical, first, second, third } = values.expiryWarningDays;
  if (!wholeIn(critical, 1, 365)) errors.critical = 'Enter a whole number of days from 1 to 365.';
  if (!wholeIn(first, 1, 365)) errors.first = 'Enter a whole number of days from 1 to 365.';
  else if (!errors.critical && first <= critical) errors.first = 'Must be longer than the final warning.';
  if (!wholeIn(second, 1, 365)) errors.second = 'Enter a whole number of days from 1 to 365.';
  else if (!errors.first && second <= first) errors.second = 'Must be longer than the first warning.';
  if (!wholeIn(third, 1, 730)) errors.third = 'Enter a whole number of days from 1 to 730.';
  else if (!errors.second && third <= second) errors.third = 'Must be longer than the second warning.';
  if (!edition.units.includes(values.defaultUnit)) errors.defaultUnit = 'Choose a unit.';
  return errors;
}

export function validateBackup(values: BackupSettings): FieldErrors {
  return values.frequency === 'daily' || values.frequency === 'weekly' ? {} : { frequency: 'Choose how often to back up.' };
}

export const VALIDATORS: { [S in SettingsSection]: (values: Settings[S]) => FieldErrors } = {
  business: validateBusiness,
  receipt: validateReceipt,
  sales: validateSales,
  inventory: validateInventory,
  backup: validateBackup,
};

/* ---------- Loading saved settings ---------- */

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Saved values of the right type replace the defaults; anything missing or wrong falls back to them. */
function mergeSection<T extends object>(defaults: T, saved: unknown): T {
  if (!isObject(saved)) return { ...defaults };
  const result = { ...defaults } as Record<string, unknown>;
  for (const [key, fallback] of Object.entries(defaults)) {
    const value = saved[key];
    if (fallback === null ? value === null || typeof value === 'string' : typeof value === typeof fallback && !(isObject(fallback) && !isObject(value))) {
      result[key] = isObject(fallback) ? mergeSection(fallback, value) : value;
    }
  }
  return result as T;
}

/**
 * Rebuilds settings from what was saved on this computer. A section that fails validation is replaced by
 * its defaults rather than half-applied, so a damaged or out-of-date record can never break the app.
 */
/**
 * Revision of the saved settings record. Revision 2 made automatic receipt printing the default; records
 * saved before it held the old default ("preview") without the owner ever choosing it, so they move to
 * "auto" once. A choice saved from revision 2 on is kept.
 */
export const SETTINGS_REVISION = 2;

export function restoreSettings(saved: unknown): Settings {
  const source = isObject(saved) ? saved : {};
  const restored = {} as Settings;
  for (const section of Object.keys(DEFAULT_SETTINGS) as SettingsSection[]) {
    const merged = mergeSection(DEFAULT_SETTINGS[section], source[section]);
    const valid = Object.keys((VALIDATORS[section] as (values: unknown) => FieldErrors)(merged)).length === 0
      // Business details may still be blank on a new install; that only stops saving, not loading.
      || section === 'business';
    (restored as Record<SettingsSection, unknown>)[section] = valid ? merged : { ...DEFAULT_SETTINGS[section] };
  }
  if (!PAYMENT_METHODS.includes(restored.sales.defaultPaymentMethod)) restored.sales = { ...DEFAULT_SETTINGS.sales };
  const revision = typeof source.revision === 'number' ? source.revision : 1;
  if (revision < 2) restored.sales = { ...restored.sales, printPreference: 'auto' };
  return restored;
}

/* ---------- What receipts print ---------- */

/** Everything the receipt needs, resolved from business and receipt settings. */
export interface ReceiptProfile {
  name: string;
  address: string | null;
  phone: string | null;
  logoDataUrl: string | null;
  footer: string;
  showReference: boolean;
  showPaymentMethod: boolean;
  showAmountReceived: boolean;
  showChange: boolean;
}

export function receiptProfile(settings: Pick<Settings, 'business' | 'receipt'>): ReceiptProfile {
  const { business, receipt } = settings;
  const pick = (override: string, fallback: string) => (override.trim() || fallback.trim()) || null;
  return {
    name: pick(receipt.header, business.name) ?? DEFAULT_SETTINGS.business.name,
    address: pick(receipt.address, business.address),
    phone: pick(receipt.phone, business.phone),
    logoDataUrl: receipt.showLogo ? business.logoDataUrl : null,
    footer: receipt.footer.trim(),
    showReference: receipt.showReference,
    showPaymentMethod: receipt.showPaymentMethod,
    showAmountReceived: receipt.showAmountReceived,
    showChange: receipt.showChange,
  };
}
