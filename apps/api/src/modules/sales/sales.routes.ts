import { Router, type Request, type Response } from 'express';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { authenticatedOwner, isOwner, requireUser } from '../../middleware/authenticate.js';
import { forAttendant } from '../auth/visibility.js';
import type { AuthService } from '../auth/auth.service.js';
import { completeSaleSchema, saleIdParams, saleListQuerySchema, type CompleteSaleInput, type SaleListQuery } from './sales.schemas.js';
import { saleNotFound, type SalesService } from './sales.service.js';

const actor = (request: Request, response: Response) => ({ actorId: authenticatedOwner(response).owner.id, requestId: typeof request.id === 'string' ? request.id : undefined });

/**
 * /api/v1/sales. Every signed-in account sells. The owner reads every sale; an attendant only their own,
 * without what the goods cost. Sales are never edited or deleted: there is no
 * update or delete route (refunds and cancellations will be recorded as their own operations).
 */
export function createSalesRouter(sales: SalesService, auth: AuthService): Router {
  const router = Router();
  router.use(requireUser(auth));

  router.post('/', validate({ body: completeSaleSchema }), async (request, response) => {
    const completed = await sales.complete(validated<CompleteSaleInput>(response, 'body'), actor(request, response));
    const result = isOwner(response) ? completed : forAttendant.completed(completed);
    sendSuccess(response, result, result.replayed ? `Sale ${result.sale.receiptNumber} was already completed` : `Sale ${result.sale.receiptNumber} completed`, result.replayed ? 200 : 201);
  });
  router.get('/', validate({ query: saleListQuerySchema }), async (_request, response) => {
    const query = validated<SaleListQuery>(response, 'query');
    if (isOwner(response)) return sendSuccess(response, await sales.list(query), 'Sales');
    const own = await sales.list(query, authenticatedOwner(response).owner.id);
    return sendSuccess(response, { ...own, items: own.items.map(forAttendant.sale) }, 'Your sales');
  });
  router.get('/:id', validate({ params: saleIdParams }), async (_request, response) => {
    const sale = await sales.get(validated<{ id: string }>(response, 'params').id);
    if (isOwner(response)) return sendSuccess(response, sale, 'Sale');
    // Someone else's sale is answered as if it did not exist.
    if (sale.cashier?.id !== authenticatedOwner(response).owner.id) throw saleNotFound();
    return sendSuccess(response, forAttendant.sale(sale), 'Sale');
  });
  return router;
}
