import { Router, type Request, type Response } from 'express';
import { authenticatedOwner, bearerToken, requireUser } from '../../middleware/authenticate.js';
import { rateLimit } from '../../middleware/rate-limit.js';
import { sendSuccess } from '../../http/responses.js';
import { validate, validated } from '../../http/request-validation.js';
import { emptyQuerySchema } from '@pos/shared-validation';
import { changePasswordSchema, loginSchema, setupOwnerSchema, type ChangePasswordInput, type LoginInput, type SetupOwnerInput } from './auth.schemas.js';
import type { AuthService } from './auth.service.js';

const requestId = (request: Request) => (typeof request.id === 'string' ? request.id : undefined);

/** Thin HTTP layer: validated input in, service call, standard envelope out. Rules live in AuthService. */
function createAuthController(auth: AuthService) {
  return {
    async state(request: Request, response: Response) {
      sendSuccess(response, await auth.getState(bearerToken(request.headers.authorization)), 'Authentication state');
    },
    async setup(request: Request, response: Response) {
      const result = await auth.setupOwner(validated<SetupOwnerInput>(response, 'body'), requestId(request));
      sendSuccess(response, result, 'Owner account created', 201);
    },
    async login(request: Request, response: Response) {
      sendSuccess(response, await auth.login(validated<LoginInput>(response, 'body'), requestId(request)), 'Signed in');
    },
    async logout(request: Request, response: Response) {
      await auth.logout(authenticatedOwner(response), requestId(request));
      sendSuccess(response, null, 'Signed out');
    },
    me(_request: Request, response: Response) {
      sendSuccess(response, authenticatedOwner(response).owner, 'Signed-in account');
    },
    async changePassword(request: Request, response: Response) {
      sendSuccess(response, await auth.changePassword(authenticatedOwner(response), validated<ChangePasswordInput>(response, 'body'), requestId(request)), 'Password changed');
    },
  };
}

export function createAuthRouter(auth: AuthService, limits: { windowMs: number; max: number }): Router {
  const controller = createAuthController(auth);
  const router = Router();
  // One limiter shared by sign-in and setup: together they are the routes that accept passwords.
  const passwordAttempts = rateLimit(limits);

  router.get('/state', validate({ query: emptyQuerySchema }), controller.state);
  router.post('/setup', passwordAttempts, validate({ body: setupOwnerSchema }), controller.setup);
  router.post('/login', passwordAttempts, validate({ body: loginSchema }), controller.login);
  // Signing out, who am I, and changing one's own password work for every account, also before a required change.
  router.post('/logout', requireUser(auth, { allowPasswordChange: true }), controller.logout);
  router.get('/me', requireUser(auth, { allowPasswordChange: true }), controller.me);
  router.post('/password', passwordAttempts, requireUser(auth, { allowPasswordChange: true }), validate({ body: changePasswordSchema }), controller.changePassword);
  return router;
}
