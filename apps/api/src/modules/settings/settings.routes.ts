import { Router } from 'express';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { authenticatedOwner, ownerOnly, requireUser } from '../../middleware/authenticate.js';
import type { AuthService } from '../auth/auth.service.js';
import { saveSettingsSchema, type SaveSettingsInput } from './settings.schemas.js';
import type { SettingsService } from './settings.service.js';

/** /api/v1/settings: the shop's settings. Every signed-in account reads them (receipts need them); the owner saves. */
export function createSettingsRouter(settings: SettingsService, auth: AuthService): Router {
  const router = Router();
  router.use(requireUser(auth));
  router.get('/', async (_request, response) => sendSuccess(response, await settings.get(), 'Settings'));
  router.put('/', ownerOnly, validate({ body: saveSettingsSchema }), async (request, response) => {
    const actor = { actorId: authenticatedOwner(response).owner.id, requestId: typeof request.id === 'string' ? request.id : undefined };
    sendSuccess(response, await settings.save(validated<SaveSettingsInput>(response, 'body'), actor), 'Settings saved');
  });
  return router;
}
