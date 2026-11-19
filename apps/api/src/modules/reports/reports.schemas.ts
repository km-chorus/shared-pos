import { z } from 'zod';
import { REPORT_PRESETS } from '@pos/shared-types';
import { isoDate } from '../../validation/common.js';

/**
 * Report filters. Every query is strict and bounded: ranges are presets or a custom range of at most
 * 1,100 days (checked when resolved), and every list is paged with a maximum page size.
 */

const range = {
  range: z.enum(REPORT_PRESETS as unknown as [string, ...string[]], { errorMap: () => ({ message: 'Choose a date range.' }) }).default('last30') as unknown as z.ZodDefault<z.ZodType<(typeof REPORT_PRESETS)[number]>>,
  from: isoDate('From date').optional(),
  to: isoDate('To date').optional(),
};
const method = z.enum(['cash', 'momo']).optional();
const productId = z.string().uuid('Not a valid product id.').optional();
const page = (max: number, fallback: number) => ({
  page: z.coerce.number().int().min(1).max(100_000).default(1),
  pageSize: z.coerce.number().int().min(1).max(max, `At most ${max} per page.`).default(fallback),
});

export const rangeQuerySchema = z.object({ ...range, method, productId }).strict();
export type RangeQuery = z.infer<typeof rangeQuerySchema>;

export const salesQuerySchema = z.object({ ...range, method, productId, groupBy: z.enum(['day', 'week', 'month']).optional() }).strict();
export type SalesQuery = z.infer<typeof salesQuerySchema>;

export const transactionsQuerySchema = z.object({ ...range, method, productId, ...page(100, 25) }).strict();
export type TransactionsQuery = z.infer<typeof transactionsQuerySchema>;

export const productSalesQuerySchema = z.object({ ...range, method, sort: z.enum(['quantity', 'revenue', 'profit']).default('revenue'), ...page(100, 25) }).strict();
export type ProductSalesQuery = z.infer<typeof productSalesQuerySchema>;

export const paymentsQuerySchema = z.object({ ...range }).strict();

export const inventoryQuerySchema = z.object({ productId, stock: z.enum(['in-stock', 'low-stock', 'out-of-stock']).optional(), ...page(100, 25) }).strict();
export type InventoryQuery = z.infer<typeof inventoryQuerySchema>;

export const movementQuerySchema = z.object({ ...range, productId, ...page(100, 25) }).strict();
export type MovementQuery = z.infer<typeof movementQuerySchema>;

export const performanceQuerySchema = z.object({ ...range, method, productId, limit: z.coerce.number().int().min(1).max(50).default(10) }).strict();
export type PerformanceQuery = z.infer<typeof performanceQuerySchema>;

export const overviewQuerySchema = z.object({ days: z.coerce.number().int().min(7).max(92).default(30) }).strict();
export const topProductsQuerySchema = z.object({
  days: z.coerce.number().int().min(1).max(366).default(30),
  limit: z.coerce.number().int().min(1).max(20).default(5),
  sort: z.enum(['quantity', 'revenue', 'profit']).default('revenue'),
}).strict();
