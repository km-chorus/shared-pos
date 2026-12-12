import { Router, type Request, type Response } from 'express';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { authenticatedOwner, isOwner, ownerOnly, requireUser } from '../../middleware/authenticate.js';
import { forAttendant } from '../auth/visibility.js';
import type { AuthService } from '../auth/auth.service.js';
import {
  adjustSchema,
  batchQuerySchema,
  movementIdParams,
  movementQuerySchema,
  overviewQuerySchema,
  productIdParams,
  receiveSchema,
  stockListQuerySchema,
  type AdjustInput,
  type MovementQuery,
  type OverviewQuery,
  type ReceiveInput,
} from './inventory.schemas.js';
import type { InventoryService } from './inventory.service.js';

const actor = (request: Request, response: Response) => ({ actorId: authenticatedOwner(response).owner.id, requestId: typeof request.id === 'string' ? request.id : undefined });

/**
 * /api/v1/inventory. Stock levels for every signed-in account (attendants without values or costs); the
 * movement history, receiving and adjusting are the owner's. Receiving and adjusting are the only writes;
 * movements have no update or delete route: a correction is a new movement.
 */
export function createInventoryRouter(inventory: InventoryService, auth: AuthService): Router {
  const router = Router();
  router.use(requireUser(auth));

  router.post('/receive', ownerOnly, validate({ body: receiveSchema }), async (request, response) => {
    const result = await inventory.receive(validated<ReceiveInput>(response, 'body'), actor(request, response));
    sendSuccess(response, result, `Stock received (${result.reference})`, 201);
  });

  router.post('/adjustments', ownerOnly, validate({ body: adjustSchema }), async (request, response) => {
    const result = await inventory.adjust(validated<AdjustInput>(response, 'body'), actor(request, response));
    sendSuccess(response, result, `Stock adjusted (${result.reference})`, 201);
  });

  router.get('/', validate({ query: overviewQuerySchema }), async (_request, response) => {
    const overview = await inventory.overview(validated<OverviewQuery>(response, 'query'));
    sendSuccess(response, isOwner(response) ? overview : forAttendant.overview(overview), 'Inventory');
  });

  router.get('/low-stock', validate({ query: stockListQuerySchema }), async (_request, response) => {
    const query = validated<{ search?: string; page: number; pageSize: number }>(response, 'query');
    const overview = await inventory.overview({ ...query, stock: 'low', status: 'active', sort: 'available', direction: 'asc' });
    sendSuccess(response, isOwner(response) ? overview : forAttendant.overview(overview), 'Low-stock products');
  });

  router.get('/out-of-stock', validate({ query: stockListQuerySchema }), async (_request, response) => {
    const query = validated<{ search?: string; page: number; pageSize: number }>(response, 'query');
    const overview = await inventory.overview({ ...query, stock: 'out', status: 'active', sort: 'name', direction: 'asc' });
    sendSuccess(response, isOwner(response) ? overview : forAttendant.overview(overview), 'Out-of-stock products');
  });

  router.get('/products/:productId', validate({ params: productIdParams }), async (_request, response) => {
    const stock = await inventory.productStock(validated<{ productId: string }>(response, 'params').productId);
    sendSuccess(response, isOwner(response) ? stock : forAttendant.productStock(stock), 'Product stock');
  });

  router.get('/movements', ownerOnly, validate({ query: movementQuerySchema }), async (_request, response) => {
    sendSuccess(response, await inventory.movements(validated<MovementQuery>(response, 'query')), 'Stock movements');
  });

  router.get('/movements/:id', ownerOnly, validate({ params: movementIdParams }), async (_request, response) => {
    sendSuccess(response, await inventory.movement(validated<{ id: string }>(response, 'params').id), 'Stock movement');
  });

  router.get('/batches', validate({ query: batchQuerySchema }), async (_request, response) => {
    const records = await inventory.batches(validated<{ productId?: string; stock?: 'in-stock' | 'used-up'; page: number; pageSize: number }>(response, 'query'));
    sendSuccess(response, isOwner(response) ? records : { ...records, items: records.items.map(forAttendant.batch) }, 'Stock records');
  });

  router.get('/reconciliation', ownerOnly, async (_request, response) => {
    const mismatches = await inventory.reconciliation();
    sendSuccess(response, { consistent: mismatches.length === 0, mismatches }, mismatches.length === 0 ? 'Stock records and movement history agree' : 'Stock records and movement history disagree');
  });

  return router;
}
