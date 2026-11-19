import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { Receipt } from '../components/receipt/Receipt.js';
import { alertBand, expiryAlertBands, expiryStatus, isAvailableForSale, planFefoDeduction } from '../inventory/batches.js';
import { createProductMockData } from '../inventory/mockData.js';
import { createSampleSales } from '../inventory/salesMockData.js';
import { batchStatus, summarizeStock } from '../inventory/stock.js';
import { DEFAULT_DISPLAY_FORMATS, formatCalendarDate, formatDateTime, formatTime, setDisplayFormats } from '../lib/format.js';
import { DEFAULT_EXPIRY_WINDOWS, setExpiryWindows } from '../lib/stockRules.js';
import { passwordStrength, validatePasswordChange } from '../pages/Settings/sections/passwordRules.js';
import { expiryReport } from '../pages/Reports/utils/reports.js';
import {
  DEFAULT_SETTINGS,
  LOCALE,
  receiptProfile,
  restoreSettings,
  validateBusiness,
  validateInventory,
  validateReceipt,
  validateSales,
  type Settings,
} from './settings.js';

const now = new Date(2026, 10, 15, 14, 0, 0);
const data = createProductMockData(now);
const sale = createSampleSales(data.products, now)[0]!;
const business = { ...DEFAULT_SETTINGS.business, address: '12 Ring Road, Accra', phone: '024 123 4567' };

afterEach(() => {
  setExpiryWindows(DEFAULT_EXPIRY_WINDOWS);
  setDisplayFormats(DEFAULT_DISPLAY_FORMATS);
});

describe('defaults', () => {
  it('start as the requirements ask', () => {
    expect(DEFAULT_SETTINGS.business.name).toBe('MedStock Drug Store');
    expect(LOCALE).toEqual({ currency: 'Ghana Cedi (GH₵)', currencyCode: 'GHS', country: 'Ghana', timeZone: 'Africa/Accra' });
    expect(DEFAULT_SETTINGS.inventory.expiryWarningDays).toEqual({ critical: 7, first: 30, second: 60, third: 90 });
    expect(DEFAULT_SETTINGS.sales.defaultPaymentMethod).toBe('Cash');
    expect(DEFAULT_SETTINGS.receipt.paperWidth).toBe('80mm');
  });
});

describe('business information', () => {
  it('requires name, address and phone, and checks email, phone and GPS address', () => {
    expect(Object.keys(validateBusiness({ ...business, name: ' ', address: '', phone: '' })).sort()).toEqual(['address', 'name', 'phone']);
    expect(validateBusiness(business)).toEqual({});
    expect(validateBusiness({ ...business, email: 'not-an-email' }).email).toBeDefined();
    expect(validateBusiness({ ...business, email: 'shop@medstock.com.gh' })).toEqual({});
    expect(validateBusiness({ ...business, phone: '12ab' }).phone).toBeDefined();
    expect(validateBusiness({ ...business, phone: '+233 24 123 4567' })).toEqual({});
    expect(validateBusiness({ ...business, gpsAddress: 'GA1234567' }).gpsAddress).toBeDefined();
    expect(validateBusiness({ ...business, gpsAddress: 'GA-183-8164' })).toEqual({});
  });
});

describe('sales preferences', () => {
  it('accept only Cash or Mobile Money as the default method', () => {
    expect(validateSales({ ...DEFAULT_SETTINGS.sales, defaultPaymentMethod: 'Mobile Money' })).toEqual({});
    expect(validateSales({ ...DEFAULT_SETTINGS.sales, defaultPaymentMethod: 'Card' as never }).defaultPaymentMethod).toBeDefined();
    expect(validateSales({ ...DEFAULT_SETTINGS.sales, defaultPaymentMethod: 'Other' as never }).defaultPaymentMethod).toBeDefined();
  });
});

describe('saved settings', () => {
  it('fall back to defaults for anything missing, mistyped or invalid, section by section', () => {
    expect(restoreSettings(null)).toEqual(DEFAULT_SETTINGS);
    const restored = restoreSettings({
      business: { name: 'Akwaaba Pharmacy', phone: 42 },
      receipt: { paperWidth: '58mm', footer: 'Get well soon' },
      sales: { defaultPaymentMethod: 'Card' },
      inventory: { expiryWarningDays: { first: 90, second: 60, third: 30 } },
    });
    expect(restored.business.name).toBe('Akwaaba Pharmacy');
    expect(restored.business.phone).toBe('');
    expect(restored.receipt).toMatchObject({ paperWidth: '58mm', footer: 'Get well soon', showChange: true });
    expect(restored.sales).toEqual(DEFAULT_SETTINGS.sales); // a retired method is never restored
    expect(restored.inventory).toEqual(DEFAULT_SETTINGS.inventory); // windows out of order are refused
  });

  it('keep one section’s values when another section changes', () => {
    const settings: Settings = { ...DEFAULT_SETTINGS, receipt: { ...DEFAULT_SETTINGS.receipt, footer: 'Kept' } };
    const saved: Settings = { ...settings, sales: { ...settings.sales, defaultPaymentMethod: 'Mobile Money' } };
    expect(saved.receipt.footer).toBe('Kept');
    expect(saved.business).toBe(settings.business);
  });
});

describe('receipts', () => {
  it('use the business details unless the receipt settings give their own', () => {
    const profile = receiptProfile({ business, receipt: DEFAULT_SETTINGS.receipt });
    expect(profile).toMatchObject({ name: 'MedStock Drug Store', address: '12 Ring Road, Accra', phone: '024 123 4567', logoDataUrl: null });
    const custom = receiptProfile({ business, receipt: { ...DEFAULT_SETTINGS.receipt, header: 'MedStock Osu', phone: '030 222 0000' } });
    expect(custom).toMatchObject({ name: 'MedStock Osu', address: '12 Ring Road, Accra', phone: '030 222 0000' });
  });

  it('print the logo only when there is one and it is switched on', () => {
    const logo = 'data:image/png;base64,iVBORw0KGgo=';
    expect(receiptProfile({ business: { ...business, logoDataUrl: logo }, receipt: { ...DEFAULT_SETTINGS.receipt, showLogo: false } }).logoDataUrl).toBeNull();
    expect(receiptProfile({ business: { ...business, logoDataUrl: logo }, receipt: { ...DEFAULT_SETTINGS.receipt, showLogo: true } }).logoDataUrl).toBe(logo);
    expect(receiptProfile({ business, receipt: { ...DEFAULT_SETTINGS.receipt, showLogo: true } }).logoDataUrl).toBeNull();
  });

  it('render each optional line only when switched on, with the footer and paper width chosen', () => {
    const render = (receipt: Partial<Settings['receipt']>, paper: '58mm' | '80mm' = '80mm') => renderToStaticMarkup(createElement(Receipt, {
      sale, paper, profile: receiptProfile({ business: { ...business, logoDataUrl: 'data:image/png;base64,AAAA' }, receipt: { ...DEFAULT_SETTINGS.receipt, ...receipt } }),
    }));
    const full = render({ showLogo: true, footer: 'Get well soon' });
    for (const text of ['Receipt', sale.receiptNumber, 'Paid by', 'Amount received', 'Change', 'Get well soon', 'receipt-logo', 'Tel: 024 123 4567', 'is-80mm']) expect(full).toContain(text);
    const trimmed = render({ showReference: false, showPaymentMethod: false, showAmountReceived: false, showChange: false, footer: '' }, '58mm');
    for (const text of ['<dt>Receipt</dt>', 'Paid by', 'Amount received', '<dt>Change</dt>', 'receipt-logo']) expect(trimmed).not.toContain(text);
    expect(trimmed).toContain('is-58mm');
    expect(trimmed).toContain('TOTAL');
  });

  it('validate receipt fields', () => {
    expect(validateReceipt({ ...DEFAULT_SETTINGS.receipt, phone: 'abc' }).phone).toBeDefined();
    expect(validateReceipt({ ...DEFAULT_SETTINGS.receipt, header: 'x'.repeat(61) }).header).toBeDefined();
    expect(validateReceipt(DEFAULT_SETTINGS.receipt)).toEqual({});
  });
});

describe('inventory preferences', () => {
  it('need four whole-number windows, each longer than the one before', () => {
    const check = (first: number, second: number, third: number, critical = 7) => validateInventory({ ...DEFAULT_SETTINGS.inventory, expiryWarningDays: { critical, first, second, third } });
    expect(check(30, 60, 90)).toEqual({});
    expect(check(14, 45, 120)).toEqual({});
    expect(check(30, 30, 90).second).toBeDefined();
    expect(check(30, 60, 45).third).toBeDefined();
    expect(check(0, 60, 90).first).toBeDefined();
    expect(check(Number.NaN, 60, 90).first).toBeDefined();
    expect(check(30, 60, 90, 30).first).toBeDefined();
    expect(check(30, 60, 90, 0).critical).toBeDefined();
    expect(validateInventory({ ...DEFAULT_SETTINGS.inventory, defaultReorderLevel: -1 }).defaultReorderLevel).toBeDefined();
  });

  it('move expiry alerts, statuses and reports when the windows change', () => {
    const batch = data.batches.find((item) => item.batchNumber === 'AMX-24B11')!; // 42 days left
    expect([alertBand(42), expiryStatus(batch, now), batchStatus(batch, now)]).toEqual(['within-60', 'expiring-soon', 'approaching']);
    setExpiryWindows({ critical: 1, first: 45, second: 60, third: 90 });
    expect([alertBand(42), batchStatus(batch, now)]).toEqual(['within-30', 'expires-soon']);
    expect(expiryAlertBands()[1]!.title).toBe('Expiring within 45 days');
    setExpiryWindows({ critical: 1, first: 7, second: 14, third: 30 });
    expect([alertBand(42), expiryStatus(batch, now)]).toEqual([null, 'active']);
    expect(expiryReport(data.products, data.batches, now).some((row) => row.batchNumber === 'AMX-24B11')).toBe(false);
  });

  it('never make expired stock sellable, whatever the windows', () => {
    const expired = data.batches.find((item) => item.batchNumber === 'MVT-24E02')!;
    for (const windows of [{ critical: 1, first: 1, second: 2, third: 3 }, { critical: 1, first: 300, second: 500, third: 730 }]) {
      setExpiryWindows(windows);
      expect(expiryStatus(expired, now)).toBe('expired');
      expect(alertBand(-6)).toBe('expired');
      expect(isAvailableForSale(expired, now)).toBe(false);
      expect(planFefoDeduction('prd-009', 100, data.batches, now).allocations.every((allocation) => allocation.batchId !== expired.id)).toBe(true);
      expect(summarizeStock(data.products.find((item) => item.id === 'prd-009')!, data.batches, now)).toMatchObject({ available: 27, expiredQuantity: 7 });
    }
  });

  it('do not change any stock when they change', () => {
    const before = JSON.stringify(data.batches);
    setExpiryWindows({ critical: 1, first: 10, second: 20, third: 30 });
    expect(JSON.stringify(data.batches)).toBe(before);
  });
});

describe('date and time formats', () => {
  it('apply everywhere dates and times are formatted', () => {
    expect(formatCalendarDate('2026-11-04')).toBe('4 Nov 2026');
    expect(formatCalendarDate('2028-09-30')).toBe('30 Sept 2028');
    setDisplayFormats({ dateFormat: 'dd/MM/yyyy', timeFormat: '12h' });
    expect(formatCalendarDate('2026-11-04')).toBe('04/11/2026');
    const afternoon = new Date(2026, 10, 15, 14, 5).toISOString();
    expect(formatTime(afternoon)).toMatch(/^2:05\s?pm$/i);
    expect(formatDateTime(afternoon)).toMatch(/^15\/11\/2026, 2:05\s?pm$/i);
    setDisplayFormats({ dateFormat: 'yyyy-MM-dd', timeFormat: '24h' });
    expect(formatDateTime(afternoon)).toBe('2026-11-15, 14:05');
  });
});

describe('password change form', () => {
  it('checks every field, matching and minimum length, without echoing passwords', () => {
    expect(Object.keys(validatePasswordChange('', '', '')).sort()).toEqual(['confirm', 'current', 'next']);
    expect(validatePasswordChange('old-pass-1', 'Short1!', 'Short1!').next).toBe('Use at least 10 characters.');
    expect(validatePasswordChange('old-pass-1', 'alllowercaseonly', 'alllowercaseonly').next).toContain('Mix');
    expect(validatePasswordChange('old-pass-1', 'Pharmacy#2026', 'Pharmacy#2025').confirm).toBe('The two new passwords do not match.');
    expect(validatePasswordChange('Pharmacy#2026', 'Pharmacy#2026', 'Pharmacy#2026').next).toContain('different');
    expect(validatePasswordChange('old-pass-1', 'Pharmacy#2026', 'Pharmacy#2026')).toEqual({});
    const messages = Object.values(validatePasswordChange('secret-old', 'Secret-new', 'Secret-nex')).join(' ');
    expect(messages).not.toMatch(/secret/i);
  });

  it('grades strength from the guidance points', () => {
    expect(passwordStrength('abc').label).toBe('Too short');
    expect(passwordStrength('abcdefghij').label).toBe('Weak');
    expect(passwordStrength('Abcdefghij1').label).toBe('Fair');
    expect(passwordStrength('Abcdefghij1!').label).toBe('Strong');
  });
});

describe('receipt printing after a sale', () => {
  it('opens the print dialog automatically by default', () => {
    expect(DEFAULT_SETTINGS.sales.printPreference).toBe('auto');
  });

  it('moves records saved before the new default to automatic printing once', () => {
    expect(restoreSettings({ sales: { defaultPaymentMethod: 'Cash', confirmBeforeComplete: true, printPreference: 'preview' } }).sales.printPreference).toBe('auto');
  });

  it('keeps an owner’s later choice of preview-only printing', () => {
    expect(restoreSettings({ revision: 2, sales: { defaultPaymentMethod: 'Cash', confirmBeforeComplete: true, printPreference: 'preview' } }).sales.printPreference).toBe('preview');
  });

  it('opens the print dialog from the sale-complete screen when set to automatic', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const source = readFileSync(join(__dirname, '../pages/Pos/components/SaleComplete.tsx'), 'utf8');
    expect(source).toMatch(/printPreference !== 'auto'\) return undefined;\s*const timer = window\.setTimeout\(printReceipt/);
  });
});
