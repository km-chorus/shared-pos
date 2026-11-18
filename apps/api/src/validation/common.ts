import { z } from 'zod';

/**
 * Reusable Zod building blocks for request validation. Money travels as a string ("12.50") or a number
 * and is checked to have at most two decimals before it reaches the database's DECIMAL(12,2) columns,
 * so no floating-point rounding can creep into stored amounts.
 */

const MONEY_PATTERN = /^\d{1,10}(\.\d{1,2})?$/;
export const MAX_MONEY = 9_999_999_999.99;

/** A non-negative amount in cedis with at most two decimals, returned as a normalised string ("12.50"). */
export const money = (label = 'Amount') =>
  z
    .union([z.string(), z.number()], { invalid_type_error: `${label} must be an amount, for example 12.50.` })
    .transform((value) => (typeof value === 'number' ? String(value) : value.trim().replace(/,/g, '')))
    .refine((value) => !value.startsWith('-'), `${label} cannot be negative.`)
    .refine((value) => MONEY_PATTERN.test(value), `${label} must be an amount with at most two decimals, for example 12.50.`)
    .transform((value) => Number(value).toFixed(2));

/** Money that must be above zero. */
export const positiveMoney = (label = 'Amount') => money(label).refine((value) => Number(value) > 0, `${label} must be more than GH₵0.00.`);

/** A whole number of units, 1 or more. */
export const quantity = (label = 'Quantity', max = 100_000) =>
  z.coerce
    .number({ invalid_type_error: `${label} must be a whole number.` })
    .int(`${label} must be a whole number.`)
    .min(1, `${label} must be at least 1.`)
    .max(max, `${label} must be ${max.toLocaleString('en-GH')} or less.`);

/** A whole number 0 or more (reorder levels, stock levels). */
export const wholeNumber = (label: string, max = 100_000) =>
  z.coerce.number({ invalid_type_error: `${label} must be a whole number.` }).int(`${label} must be a whole number.`).min(0, `${label} cannot be negative.`).max(max);

/** A calendar date as YYYY-MM-DD that exists (no 2026-02-30). */
export const isoDate = (label = 'Date') =>
  z.string().regex(/^\d{4}-\d{2}-\d{2}$/, `${label} must be a date (YYYY-MM-DD).`).refine((value) => {
    const [year, month, day] = value.split('-').map(Number);
    const date = new Date(Date.UTC(year!, month! - 1, day!));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
  }, `${label} is not a real date.`);

/** Optional text: trimmed, blank becomes null. */
export const optionalText = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Use ${max} characters or fewer.`)
    .nullish()
    .transform((value) => (value ? value : null));

/** A record id in a URL. */
export const idParams = z.object({ id: z.string().uuid('Not a valid id.') }).strict();
