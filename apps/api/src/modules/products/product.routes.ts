import { Router, type Request, type Response } from 'express';
import type { BusinessEdition } from '@pos/shared-types';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { authenticatedOwner, isOwner, ownerOnly, requireUser } from '../../middleware/authenticate.js';
import { forAttendant } from '../auth/visibility.js';
import type { AuthService } from '../auth/auth.service.js';
import type { ProductInput, ProductListQuery } from './product.schemas.js';
import { productIdParams, productImageSchema, productInputSchema, productListQuerySchema, productPatchSchema, productStatusSchema, sellableQuerySchema, type ProductImageBody } from './product.schemas.js';
import type { ProductService } from './product.service.js';

const requestId = (request: Request) => (typeof request.id === 'string' ? request.id : undefined);
const actor = (request: Request, response: Response) => ({ actorId: authenticatedOwner(response).owner.id, requestId: requestId(request) });

/**
 * /api/v1/products. Reading needs a signed-in account (attendants get no cost prices); every change is the
 * owner's. There is deliberately no DELETE: products are
 * deactivated, never removed, so sales and stock history always point at a real product.
 */
export function createProductRouter(products: ProductService, auth: AuthService, edition: BusinessEdition): Router {
  const router = Router();
  router.use(requireUser(auth));

  router.get('/', validate({ query: productListQuerySchema(edition) }), async (_request, response) => {
    const result = await products.list(validated<ProductListQuery>(response, 'query'));
    sendSuccess(response, isOwner(response) ? result : { ...result, items: result.items.map(forAttendant.product) }, 'Products');
  });

  // Before /:id so "sellable" is never read as an id.
  router.get('/sellable', validate({ query: sellableQuerySchema }), async (_request, response) => {
    const query = validated<{ search: string; limit: number }>(response, 'query');
    const found = await products.sellable(query.search, query.limit);
    sendSuccess(response, isOwner(response) ? found : found.map(forAttendant.product), 'Products available for sale');
  });

  // Photo files in use (Electron main removes the others). Before /:id so "image-files" is never read as an id.
  router.get('/image-files', async (_request, response) => sendSuccess(response, await products.imageFilesInUse(), 'Photo files in use'));

  router.post('/', ownerOnly, validate({ body: productInputSchema(edition) }), async (request, response) => {
    const created = await products.create(validated<ProductInput & { status: 'active' | 'inactive' }>(response, 'body'), actor(request, response));
    sendSuccess(response, created, 'Product added', 201);
  });

  router.get('/:id', validate({ params: productIdParams }), async (_request, response) => {
    const product = await products.get(validated<{ id: string }>(response, 'params').id);
    sendSuccess(response, isOwner(response) ? product : forAttendant.product(product), 'Product');
  });

  router.patch('/:id', ownerOnly, validate({ params: productIdParams, body: productPatchSchema(edition) }), async (request, response) => {
    const { id } = validated<{ id: string }>(response, 'params');
    const body = validated<{ changes: Record<string, unknown>; expectedUpdatedAt?: string }>(response, 'body');
    sendSuccess(response, await products.update(id, body.changes, body.expectedUpdatedAt, actor(request, response)), 'Product saved');
  });

  router.patch('/:id/status', ownerOnly, validate({ params: productIdParams, body: productStatusSchema }), async (request, response) => {
    const { id } = validated<{ id: string }>(response, 'params');
    const { status } = validated<{ status: 'active' | 'inactive' }>(response, 'body');
    const updated = await products.setStatus(id, status, actor(request, response));
    sendSuccess(response, updated, status === 'active' ? 'Product activated' : 'Product deactivated');
  });

  // The photo. Electron main stores the files and then reports them here; the page never sends a path.
  router.put('/:id/image', ownerOnly, validate({ params: productIdParams, body: productImageSchema }), async (request, response) => {
    const { id } = validated<{ id: string }>(response, 'params');
    sendSuccess(response, await products.setImage(id, validated<ProductImageBody>(response, 'body'), actor(request, response)), 'Photo saved');
  });
  router.delete('/:id/image', ownerOnly, validate({ params: productIdParams }), async (request, response) => {
    const { id } = validated<{ id: string }>(response, 'params');
    sendSuccess(response, await products.removeImage(id, actor(request, response)), 'Photo removed');
  });

  return router;
}
