import { Router } from 'express';
import { emptyQuerySchema } from '@pos/shared-validation';
import { sendSuccess } from '../../http/responses.js';
import { validate } from '../../http/request-validation.js';
import type { NetworkMonitor } from './network.monitor.js';

/**
 * GET /api/v1/network/status: whether the internet is reachable, as the network monitor last found it.
 * Needs the app's client secret like every route but health; no session, because the sign-in screen and
 * every signed-in screen show it. It reveals a state and two times, nothing about the network itself.
 */
export function createNetworkRouter(network: NetworkMonitor): Router {
  const router = Router();
  router.get('/status', validate({ query: emptyQuerySchema }), (_request, response) => sendSuccess(response, network.status(), 'Internet connection'));
  return router;
}
