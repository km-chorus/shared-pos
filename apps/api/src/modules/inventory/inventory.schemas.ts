import { z } from 'zod';
import { ADJUSTMENT_CATEGORIES, MOVEMENT_TYPES } from '@pos/shared-types';
import { isoDate, money } from '../../validation/common.js';

/**
 * Inventory request rules. Bodies are strict: a client can describe what happened (received 12 bottles,
 * removed 3 damaged packs) but can never send a stock balance, a movement type, an id or an actor; the
 * service works those out itself inside the transaction.
 */

const uuid = (label: string) => z.string({ required_error: `Choose the ${label}.` }).uuid(`Not a valid ${label} id.`);
const quantity = z.coerce.number({ invalid_type_error: 'Enter a whole number.' }).int('Enter a whole number.').min(1, 'Must be at least 1.').max(1_000_000, 'That is more than one entry can hold.');
const text = (max: number) => z.string().trim().max(max, `Keep it under ${max} characters.`).nullish().transform((value) => (value ? value : null));
const optionalDate = (label: string) => z.union([isoDate(label), z.literal('')]).nullish().transform((value) => (value ? value : null));

export const MAX_RECEIPT_LINES = 100;

const receiptLine = z
  .object({
    productId: uuid('product'),
    quantity,
    unitCost: money('Unit cost'),
    /** Optional batch-specific selling price (blank: the product's price applies). */
    sellingPrice: z.union([money('Selling price').refine((value) => Number(value) > 0, 'Selling price must be more than GH₵0.00.'), z.literal('')]).nullish().transform((value) => (value ? value : null)),
    batchNumber: z.string().trim().max(30, 'Keep the batch number under 30 characters.').nullish().transform((value) => (value ? value.toUpperCase() : null)),
    manufactureDate: optionalDate('Manufacture date'),
    expiryDate: optionalDate('Expiry date'),
  })
  .strict()
  .superRefine((line, context) => {
    if (line.manufactureDate && line.expiryDate && line.expiryDate <= line.manufactureDate) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['expiryDate'], message: 'The expiry date must be after the manufacture date.' });
    }
  });

export const receiveSchema = z
  .object({
    receivedDate: isoDate('Date received'),
    supplierName: text(120),
    invoiceReference: text(60),
    notes: text(300),
    lines: z.array(receiptLine, { required_error: 'Add at least one product.' }).min(1, 'Add at least one product.').max(MAX_RECEIPT_LINES, `At most ${MAX_RECEIPT_LINES} lines per delivery.`),
  })
  .strict();
export type ReceiveInput = z.infer<typeof receiveSchema>;

/** Categories that can only take stock away: you can't find more damaged stock. Same as the screen. */
export const DECREASE_ONLY = new Set(['damaged', 'expired', 'lost']);

export const adjustSchema = z
  .object({
    productId: uuid('product'),
    /** The stock record to change. Required for products that track batches; null for the untracked record. */
    batchId: z.string().uuid('Not a valid batch id.').nullish().transform((value) => value ?? null),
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
export type AdjustInput = z.infer<typeof adjustSchema>;

const page = { page: z.coerce.number().int().min(1).max(100_000).default(1), pageSize: z.coerce.number().int().min(1).max(100, 'At most 100 per page.').default(20) };

export const overviewQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    stock: z.enum(['all', 'in-stock', 'low', 'out']).default('all'),
    status: z.enum(['active', 'inactive', 'all']).default('active'),
    sort: z.enum(['name', 'available', 'onHand']).default('name'),
    direction: z.enum(['asc', 'desc']).default('asc'),
    ...page,
  })
  .strict();
export type OverviewQuery = z.infer<typeof overviewQuerySchema>;

/** Low-stock and out-of-stock lists: same as the overview with the stock filter fixed. */
export const stockListQuerySchema = z.object({ search: z.string().trim().max(100).optional(), ...page }).strict();

export const movementQuerySchema = z
  .object({
    search: z.string().trim().max(100).optional(),
    productId: z.string().uuid('Not a valid product id.').optional(),
    type: z.enum(MOVEMENT_TYPES).optional(),
    /** Adjustment categories, comma-separated (damaged,expired). */
    adjustmentType: z.string().max(80).transform((value) => value.split(',').map((part) => part.trim()).filter(Boolean)).pipe(z.array(z.enum(ADJUSTMENT_CATEGORIES)).min(1).max(6)).optional(),
    from: isoDate('From date').optional(),
    to: isoDate('To date').optional(),
    sort: z.enum(['occurredAt', 'recordedAt']).default('occurredAt'),
    direction: z.enum(['asc', 'desc']).default('desc'),
    ...page,
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, { path: ['to'], message: 'The end date must be on or after the start date.' });
export type MovementQuery = z.infer<typeof movementQuerySchema>;

export const batchQuerySchema = z
  .object({
    productId: z.string().uuid('Not a valid product id.').optional(),
    /** in-stock: batches with units left; used-up: empty ones, newest first. Leave out for every batch. */
    stock: z.enum(['in-stock', 'used-up']).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(500, 'At most 500 per page.').default(200),
  })
  .strict();

export const productIdParams = z.object({ productId: z.string().uuid('Not a valid product id.') }).strict();
export const movementIdParams = z.object({ id: z.string().uuid('Not a valid movement id.') }).strict();
