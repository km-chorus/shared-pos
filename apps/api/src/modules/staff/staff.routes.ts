import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { authenticatedOwner, requireOwner } from '../../middleware/authenticate.js';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { emptyQuerySchema } from '@pos/shared-validation';
import type { AuthService } from '../auth/auth.service.js';
import { createStaffSchema, resetStaffPasswordSchema, updateStaffSchema, type CreateStaffInput, type UpdateStaffInput } from '../auth/auth.schemas.js';
import type { StaffService } from './staff.service.js';

const requestId = (request: Request) => (typeof request.id === 'string' ? request.id : undefined);
const staffIdParams = z.object({ id: z.string().uuid('Not a valid staff account.') }).strict();

/** /api/v1/staff: the owner manages the staff accounts. Owner only. */
export function createStaffRouter(staff: StaffService, auth: AuthService): Router {
  const router = Router();
  router.use(requireOwner(auth));
  router.get('/', validate({ query: emptyQuerySchema }), async (_request, response: Response) => sendSuccess(response, await staff.list(), 'Staff accounts'));
  router.post('/', validate({ body: createStaffSchema }), async (request, response) => {
    sendSuccess(response, await staff.create(validated<CreateStaffInput>(response, 'body'), authenticatedOwner(response), requestId(request)), 'Attendant account created', 201);
  });
  router.patch('/:id', validate({ params: staffIdParams, body: updateStaffSchema }), async (request, response) => {
    sendSuccess(response, await staff.update(validated<{ id: string }>(response, 'params').id, validated<UpdateStaffInput>(response, 'body'), authenticatedOwner(response), requestId(request)), 'Staff account updated');
  });
  router.post('/:id/password', validate({ params: staffIdParams, body: resetStaffPasswordSchema }), async (request, response) => {
    const { password } = validated<{ password: string }>(response, 'body');
    sendSuccess(response, await staff.resetPassword(validated<{ id: string }>(response, 'params').id, password, authenticatedOwner(response), requestId(request)), 'New password set');
  });
  return router;
}
