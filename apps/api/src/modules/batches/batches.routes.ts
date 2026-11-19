import { Router, type Request, type Response } from 'express';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { authenticatedOwner, requireOwner } from '../../middleware/authenticate.js';
import type { AuthService } from '../auth/auth.service.js';
import {
  allocateSchema, batchAdjustSchema, batchIdParams, batchListQuerySchema, batchMovementsQuerySchema, batchSettingsSchema, createBatchSchema, productIdParams,
  shortListQuerySchema, updateBatchSchema,
  type AllocateInput, type BatchAdjustInput, type BatchListQuery, type BatchSettingsInput, type CreateBatchInput, type ShortListQuery, type UpdateBatchInput,
} from './batches.schemas.js';
import type { BatchService } from './batches.service.js';

const actor = (request: Request, response: Response) => ({ actorId: authenticatedOwner(response).owner.id, requestId: typeof request.id === 'string' ? request.id : undefined });
const id = (response: Response) => validated<{ id: string }>(response, 'params').id;

/**
 * /api/v1/batches. Every route needs a signed-in owner and validated input. There is no delete route:
 * batches with history are part of the stock record (the database refuses it too). Fixed paths come
 * before /:id.
 */
export function createBatchRouter(batches: BatchService, auth: AuthService): Router {
  const router = Router();
  router.use(requireOwner(auth));

  router.get('/', validate({ query: batchListQuerySchema }), async (_request, response) => {
    sendSuccess(response, await batches.list(validated<BatchListQuery>(response, 'query')), 'Batches');
  });
  router.post('/', validate({ body: createBatchSchema }), async (request, response) => {
    const result = await batches.create(validated<CreateBatchInput>(response, 'body'), actor(request, response));
    sendSuccess(response, result, `Batch ${result.batch.batchNumber ?? ''} received`.trim(), 201);
  });

  router.get('/summary', async (_request, response) => sendSuccess(response, await batches.summary(), 'Batch summary'));
  router.get('/expiry', async (_request, response) => sendSuccess(response, await batches.expiryReport(), 'Expiry report'));
  router.get('/expired', validate({ query: shortListQuerySchema }), async (_request, response) => {
    sendSuccess(response, await batches.expired(validated<ShortListQuery>(response, 'query')), 'Expired batches');
  });
  router.get('/expiring', validate({ query: shortListQuerySchema }), async (_request, response) => {
    sendSuccess(response, await batches.expiring(validated<ShortListQuery>(response, 'query')), 'Expiring batches');
  });
  router.get('/settings', async (_request, response) => sendSuccess(response, await batches.settings(), 'Expiry warning settings'));
  router.put('/settings', validate({ body: batchSettingsSchema }), async (request, response) => {
    sendSuccess(response, await batches.saveSettings(validated<BatchSettingsInput>(response, 'body'), actor(request, response)), 'Expiry warning periods saved');
  });
  /** FEFO preview for the point of sale: which batches would supply the quantity. Changes nothing. */
  router.post('/allocate', validate({ body: allocateSchema }), async (_request, response) => {
    sendSuccess(response, await batches.previewAllocation(validated<AllocateInput>(response, 'body')), 'FEFO allocation');
  });
  router.get('/products/:productId', validate({ params: productIdParams }), async (_request, response) => {
    sendSuccess(response, await batches.forProduct(validated<{ productId: string }>(response, 'params').productId), 'Product batches');
  });

  router.get('/:id', validate({ params: batchIdParams }), async (_request, response) => sendSuccess(response, await batches.get(id(response)), 'Batch'));
  router.put('/:id', validate({ params: batchIdParams, body: updateBatchSchema }), async (request, response) => {
    sendSuccess(response, await batches.update(id(response), validated<UpdateBatchInput>(response, 'body'), actor(request, response)), 'Batch updated');
  });
  router.get('/:id/movements', validate({ params: batchIdParams, query: batchMovementsQuerySchema }), async (_request, response) => {
    sendSuccess(response, await batches.movements(id(response), validated<{ page: number; pageSize: number }>(response, 'query')), 'Batch history');
  });
  router.post('/:id/adjustments', validate({ params: batchIdParams, body: batchAdjustSchema }), async (request, response) => {
    const result = await batches.adjust(id(response), validated<BatchAdjustInput>(response, 'body'), actor(request, response));
    sendSuccess(response, result, `Stock adjusted (${result.reference})`, 201);
  });

  return router;
}
