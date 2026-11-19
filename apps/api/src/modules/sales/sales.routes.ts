import { Router, type Request, type Response } from 'express';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { authenticatedOwner, requireOwner } from '../../middleware/authenticate.js';
import type { AuthService } from '../auth/auth.service.js';
import { completeSaleSchema, saleIdParams, saleListQuerySchema, type CompleteSaleInput, type SaleListQuery } from './sales.schemas.js';
import type { SalesService } from './sales.service.js';

const actor = (request: Request, response: Response) => ({ actorId: authenticatedOwner(response).owner.id, requestId: typeof request.id === 'string' ? request.id : undefined });

/**
 * /api/v1/sales. Every route needs the signed-in owner. Sales are never edited or deleted: there is no
 * update or delete route (refunds and cancellations will be recorded as their own operations).
 */
export function createSalesRouter(sales: SalesService, auth: AuthService): Router {
  const router = Router();
  router.use(requireOwner(auth));

  router.post('/', validate({ body: completeSaleSchema }), async (request, response) => {
    const result = await sales.complete(validated<CompleteSaleInput>(response, 'body'), actor(request, response));
    sendSuccess(response, result, result.replayed ? `Sale ${result.sale.receiptNumber} was already completed` : `Sale ${result.sale.receiptNumber} completed`, result.replayed ? 200 : 201);
  });
  router.get('/', validate({ query: saleListQuerySchema }), async (_request, response) => {
    sendSuccess(response, await sales.list(validated<SaleListQuery>(response, 'query')), 'Sales');
  });
  router.get('/:id', validate({ params: saleIdParams }), async (_request, response) => {
    sendSuccess(response, await sales.get(validated<{ id: string }>(response, 'params').id), 'Sale');
  });
  return router;
}
