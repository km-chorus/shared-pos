import { z } from 'zod';
import { isoDate, money } from '../../validation/common.js';

/**
 * Sale request rules. The client says what is being sold and how it was paid. It never sends prices,
 * costs, batches, totals it wants recorded, a receipt number or a cashier: the service works all of those
 * out inside the transaction. `expectedTotal` is only checked against the service's own total, so a price
 * change between showing the cart and paying is caught instead of silently charged.
 */

const line = z
  .object({
    productId: z.string({ required_error: 'Choose the product.' }).uuid('Not a valid product id.'),
    quantity: z.coerce.number({ invalid_type_error: 'Enter a whole number.' }).int('Enter a whole number.').min(1, 'Must be at least 1.').max(100_000, 'That is more than one sale can hold.'),
  })
  .strict();

const payment = z.discriminatedUnion('method', [
  z.object({
    method: z.literal('cash'),
    amountReceived: money('Cash received'),
  }).strict(),
  z.object({
    method: z.literal('momo'),
    /** The owner confirms the Mobile Money payment has arrived; the app can't check it. */
    confirmed: z.literal(true, { errorMap: () => ({ message: 'Confirm that the Mobile Money payment has been received.' }) }),
    reference: z.string().trim().max(64, 'Keep the reference under 64 characters.').nullish().transform((value) => (value ? value : null)),
  }).strict(),
], { errorMap: () => ({ message: 'Only Cash and Mobile Money payments are accepted.' }) });

export const completeSaleSchema = z
  .object({
    /** Chosen once per checkout by the till; repeating it returns the original sale instead of a second one. */
    clientRequestId: z.string({ required_error: 'Missing sale id.' }).uuid('Not a valid sale id.'),
    lines: z.array(line, { required_error: 'The cart is empty.' }).min(1, 'The cart is empty.').max(100, 'At most 100 lines per sale.'),
    payment,
    expectedTotal: money('Total'),
  })
  .strict();
export type CompleteSaleInput = z.infer<typeof completeSaleSchema>;

export const saleListQuerySchema = z
  .object({
    /** Business dates (YYYY-MM-DD), inclusive. */
    from: isoDate('From date').optional(),
    to: isoDate('To date').optional(),
    method: z.enum(['cash', 'momo']).optional(),
    status: z.enum(['completed', 'pending', 'cancelled', 'refunded']).optional(),
    /** Receipt number or product name. */
    search: z.string().trim().max(100).optional(),
    direction: z.enum(['asc', 'desc']).default('desc'),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100, 'At most 100 per page.').default(25),
  })
  .strict()
  .refine((value) => !value.from || !value.to || value.from <= value.to, { path: ['to'], message: 'The end date must be on or after the start date.' });
export type SaleListQuery = z.infer<typeof saleListQuerySchema>;

export const saleIdParams = z.object({ id: z.string().uuid('Not a valid sale id.') }).strict();
