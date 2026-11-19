import { Router } from 'express';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { requireOwner } from '../../middleware/authenticate.js';
import type { AuthService } from '../auth/auth.service.js';
import {
  inventoryQuerySchema, movementQuerySchema, overviewQuerySchema, paymentsQuerySchema, performanceQuerySchema, productSalesQuerySchema, rangeQuerySchema,
  salesQuerySchema, topProductsQuerySchema, transactionsQuerySchema,
  type InventoryQuery, type MovementQuery, type PerformanceQuery, type ProductSalesQuery, type RangeQuery, type SalesQuery, type TransactionsQuery,
} from './reports.schemas.js';
import type { ReportsService } from './reports.service.js';

/** /api/v1/reports: read-only, owner only, every filter validated. */
export function createReportsRouter(reports: ReportsService, auth: AuthService): Router {
  const router = Router();
  router.use(requireOwner(auth));
  router.get('/sales', validate({ query: salesQuerySchema }), async (_request, response) => sendSuccess(response, await reports.sales(validated<SalesQuery>(response, 'query')), 'Sales report'));
  router.get('/sales/transactions', validate({ query: transactionsQuerySchema }), async (_request, response) => sendSuccess(response, await reports.transactions(validated<TransactionsQuery>(response, 'query')), 'Sales by transaction'));
  router.get('/sales/products', validate({ query: productSalesQuerySchema }), async (_request, response) => sendSuccess(response, await reports.productSales(validated<ProductSalesQuery>(response, 'query')), 'Sales by product'));
  router.get('/sales/payments', validate({ query: paymentsQuerySchema }), async (_request, response) => sendSuccess(response, await reports.payments(validated<RangeQuery>(response, 'query')), 'Sales by payment method'));
  router.get('/financial', validate({ query: rangeQuerySchema }), async (_request, response) => sendSuccess(response, await reports.financial(validated<RangeQuery>(response, 'query')), 'Financial report'));
  router.get('/inventory', validate({ query: inventoryQuerySchema }), async (_request, response) => sendSuccess(response, await reports.inventory(validated<InventoryQuery>(response, 'query')), 'Inventory report'));
  router.get('/inventory/movements', validate({ query: movementQuerySchema }), async (_request, response) => sendSuccess(response, await reports.movements(validated<MovementQuery>(response, 'query')), 'Stock movements report'));
  router.get('/inventory/expiry', async (_request, response) => sendSuccess(response, await reports.expiry(), 'Expiry report'));
  router.get('/products/performance', validate({ query: performanceQuerySchema }), async (_request, response) => sendSuccess(response, await reports.performance(validated<PerformanceQuery>(response, 'query')), 'Product performance'));
  return router;
}

/** /api/v1/dashboard: the dashboard's figures, owner only. */
export function createDashboardRouter(reports: ReportsService, auth: AuthService): Router {
  const router = Router();
  router.use(requireOwner(auth));
  router.get('/summary', async (_request, response) => sendSuccess(response, await reports.dashboard(), 'Dashboard'));
  router.get('/sales-overview', validate({ query: overviewQuerySchema }), async (_request, response) => sendSuccess(response, await reports.salesOverview(validated<{ days: number }>(response, 'query').days), 'Sales overview'));
  router.get('/top-products', validate({ query: topProductsQuerySchema }), async (_request, response) => sendSuccess(response, await reports.topProducts(validated<{ days: number; limit: number; sort: 'quantity' | 'revenue' | 'profit' }>(response, 'query')), 'Top products'));
  return router;
}
