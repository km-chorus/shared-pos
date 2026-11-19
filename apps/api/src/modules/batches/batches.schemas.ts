import { z } from 'zod';
import { ADJUSTMENT_CATEGORIES, BATCH_STATUSES, EXPIRY_STATES } from '@pos/shared-types';
import { isoDate, money } from '../../validation/common.js';
import { DECREASE_ONLY } from '../inventory/inventory.schemas.js';

/**
 * Batch request rules. Bodies are strict, so a client can't set quantities, costs of past deliveries,
 * versions or ids it shouldn't (no mass assignment): quantities only change through receiving, adjustments
 * and the FEFO allocator, each of which writes a stock movement.
 */

const uuid = (label: string) => z.string({ required_error: `Choose the ${label}.` }).uuid(`Not a valid ${label} id.`);
const text = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters.`).nullish().transform((value) => (value ? value : null));
const optionalDate = (label: string) => z.union([isoDate(label), z.literal('')]).nullish().transform((value) => (value ? value : null));
const quantity = z.coerce.number({ invalid_type_error: 'Enter a whole number.' }).int('Enter a whole number.').min(1, 'Must be at least 1.').max(1_000_000, 'That is more than one entry can hold.');
const batchNumber = z.string().trim().min(1, 'Enter the batch number.').max(30, 'Keep the batch number under 30 characters.')
  .regex(/^[A-Za-z0-9][A-Za-z0-9 ./_-]*$/, 'Use letters, numbers, spaces and . / _ - only.').transform((value) => value.toUpperCase());
const sellingPrice = z.union([money('Selling price').refine((value) => Number(value) > 0, 'Selling price must be more than GH₵0.00.'), z.literal('')])
  .nullish().transform((value) => (value ? value : null));
const flag = z.enum(['true', 'false', '1', '0']).transform((value) => value === 'true' || value === '1');

export const batchListQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    productId: z.string().uuid('Not a valid product id.').optional(),
    state: z.enum(EXPIRY_STATES as [string, ...string[]]).optional(),
    status: z.enum(BATCH_STATUSES as [string, ...string[]]).optional(),
    /** Expiring between today and this many days ahead (inclusive). */
    expiringWithin: z.coerce.number().int().min(0).max(730).optional(),
    /** Only batches of products at or below their reorder level. */
    lowStock: flag.optional(),
    /** Used-up batches are history; they are left out unless asked for. */
    includeEmpty: flag.default('false'),
    dateField: z.enum(['expiry', 'received']).default('expiry'),
    from: isoDate('From date').optional(),
    to: isoDate('To date').optional(),
    sort: z.enum(['expiryDate', 'receivedAt', 'batchNumber', 'quantity', 'product', 'sku', 'unitCost', 'manufactureDate', 'state']).default('expiryDate'),
    direction: z.enum(['asc', 'desc']).default('asc'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100, 'At most 100 per page.').default(25),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, { path: ['to'], message: 'The end date must be on or after the start date.' });
export type BatchListQuery = z.infer<typeof batchListQuerySchema>;

/** Wrapper lists (expired, expiring) take the same paging and search. */
export const shortListQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    productId: z.string().uuid('Not a valid product id.').optional(),
    withinDays: z.coerce.number().int().min(0).max(730).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100, 'At most 100 per page.').default(25),
  })
  .strict();
export type ShortListQuery = z.infer<typeof shortListQuerySchema>;

/** A new batch: receives its first delivery (stock movement and audit entry included). */
export const createBatchSchema = z
  .object({
    productId: uuid('product'),
    batchNumber,
    quantity,
    unitCost: money('Unit cost'),
    sellingPrice,
    manufactureDate: optionalDate('Manufacture date'),
    expiryDate: optionalDate('Expiry date'),
    receivedDate: isoDate('Date received'),
    supplierName: text(120),
    invoiceReference: text(60),
    notes: text(300),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.manufactureDate && value.expiryDate && value.expiryDate <= value.manufactureDate) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['expiryDate'], message: 'The expiry date must be after the manufacture date.' });
    }
  });
export type CreateBatchInput = z.infer<typeof createBatchSchema>;

/**
 * Corrections to a batch's details. Quantities and cost are not editable here (they change only through
 * stock movements). Every change needs a reason and the version the screen showed.
 */
export const updateBatchSchema = z
  .object({
    version: z.coerce.number().int().min(0),
    reason: z.string({ required_error: 'Give a reason for the change.' }).trim().min(3, 'Give a reason for the change.').max(300, 'Keep the reason under 300 characters.'),
    batchNumber: batchNumber.optional(),
    manufactureDate: optionalDate('Manufacture date').optional(),
    expiryDate: optionalDate('Expiry date').optional(),
    sellingPrice: sellingPrice.optional(),
    supplierName: text(120).optional(),
    status: z.enum(BATCH_STATUSES as [string, ...string[]], { errorMap: () => ({ message: 'Choose active, quarantined or recalled.' }) }).optional(),
  })
  .strict()
  .refine((value) => ['batchNumber', 'manufactureDate', 'expiryDate', 'sellingPrice', 'supplierName', 'status'].some((key) => key in value && (value as Record<string, unknown>)[key] !== undefined), { message: 'Nothing to change.' });
export type UpdateBatchInput = z.infer<typeof updateBatchSchema>;

/** An adjustment of one batch: same rules as Stock management's adjustments. */
export const batchAdjustSchema = z
  .object({
    adjustmentType: z.enum(ADJUSTMENT_CATEGORIES, { errorMap: () => ({ message: 'Choose the kind of adjustment.' }) }),
    direction: z.enum(['increase', 'decrease'], { errorMap: () => ({ message: 'Choose whether stock goes up or down.' }) }),
    quantity,
    reason: z.string({ required_error: 'Give a reason for the adjustment.' }).trim().min(3, 'Give a reason for the adjustment.').max(300, 'Keep the reason under 300 characters.'),
    date: isoDate('Adjustment date'),
  })
  .strict()
  .superRefine((value, context) => {
    if (value.direction === 'increase' && DECREASE_ONLY.has(value.adjustmentType)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['direction'], message: 'This kind of adjustment can only reduce stock.' });
    }
  });
export type BatchAdjustInput = z.infer<typeof batchAdjustSchema>;

/** FEFO allocation preview: which batches would supply this quantity. */
export const allocateSchema = z.object({ productId: uuid('product'), quantity }).strict();
export type AllocateInput = z.infer<typeof allocateSchema>;

export const batchSettingsSchema = z
  .object({
    warningDays: z.array(z.coerce.number().int('Use whole days.').min(1, 'At least 1 day.').max(730, 'At most 730 days.'), { required_error: 'Give the warning periods.' })
      .min(1, 'Give at least one warning period.').max(4, 'At most four warning periods.')
      .refine((days) => new Set(days).size === days.length, 'Each warning period must be different.')
      .transform((days) => [...days].sort((a, b) => a - b)),
  })
  .strict();
export type BatchSettingsInput = z.infer<typeof batchSettingsSchema>;

export const batchMovementsQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

export const batchIdParams = z.object({ id: z.string().uuid('Not a valid batch id.') }).strict();
export const productIdParams = z.object({ productId: z.string().uuid('Not a valid product id.') }).strict();
