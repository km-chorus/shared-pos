import { z } from 'zod';

/**
 * The shop's settings as the Settings page edits them. Business details go to their own columns of
 * business_settings; the other sections are kept in its preferences. Every field is checked here; the page
 * checks them too, but the API never trusts it.
 */

const text = (max: number) => z.string().trim().max(max, `Use ${max} characters or fewer.`);

/** A small PNG, JPEG or WebP picture as a data URL; 300 KB of image is about 410,000 characters. */
export const MAX_LOGO_CHARS = 410_000;
const logo = z.string().max(MAX_LOGO_CHARS, 'The logo is too large. Use a picture under 300 KB.')
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, 'The logo must be a PNG, JPEG or WebP picture.');

export const businessSchema = z.object({
  name: text(80).min(1, 'Enter the business name.'),
  address: text(160),
  phone: text(20).regex(/^[0-9+()\s-]*$/, 'Enter a phone number.'),
  email: text(120).refine((value) => value === '' || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'Enter an email address.'),
  gpsAddress: text(12),
  logoDataUrl: logo.nullable(),
}).strict();

const warningDays = z.number().int().min(1).max(730);

export const appPreferencesSchema = z.object({
  display: z.object({ dateFormat: z.enum(['d MMM yyyy', 'dd/MM/yyyy', 'yyyy-MM-dd']), timeFormat: z.enum(['24h', '12h']) }).strict(),
  receipt: z.object({
    header: text(60), address: text(160), phone: text(20), showLogo: z.boolean(), footer: text(160), paperWidth: z.enum(['58mm', '80mm']),
    showReference: z.boolean(), showPaymentMethod: z.boolean(), showAmountReceived: z.boolean(), showChange: z.boolean(),
  }).strict(),
  sales: z.object({ defaultPaymentMethod: z.enum(['Cash', 'Mobile Money']), confirmBeforeComplete: z.boolean(), printPreference: z.enum(['preview', 'auto']) }).strict(),
  inventory: z.object({
    defaultReorderLevel: z.number().int().min(0).max(100_000),
    lowStockAlerts: z.boolean(),
    expiryWarningDays: z.object({ critical: warningDays, first: warningDays, second: warningDays, third: warningDays }).strict()
      .refine((days) => days.critical < days.first && days.first < days.second && days.second < days.third, 'Each warning must be longer than the one before.'),
    defaultTrackBatches: z.boolean(),
    defaultUnit: text(30).min(1),
  }).strict(),
  backup: z.object({ frequency: z.enum(['daily', 'weekly']) }).strict(),
}).strict();

export const saveSettingsSchema = z.object({ business: businessSchema, app: appPreferencesSchema }).strict();

export type SaveSettingsInput = z.infer<typeof saveSettingsSchema>;
export type AppPreferences = z.infer<typeof appPreferencesSchema>;
