import type { RequestHandler, Response } from 'express';
import { forbidden, unauthenticated } from '../http/errors.js';
import type { AuthenticatedOwner, AuthService } from '../modules/auth/auth.service.js';

/** The bearer token from the Authorization header, or null. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header ?? '');
  return match ? match[1]! : null;
}

/**
 * Requires a live session of an active account (the owner or an attendant); the account and session are then on
 * response.locals.auth. An account whose password the owner chose must change it first: until then only the
 * routes that let it do so (allowPasswordChange) answer.
 */
export function requireUser(auth: AuthService, options: { allowPasswordChange?: boolean } = {}): RequestHandler {
  return async (request, response, next) => {
    const token = bearerToken(request.headers.authorization);
    if (!token) return next(unauthenticated());
    try {
      const session = await auth.verifySession(token);
      if (session.owner.mustChangePassword && !options.allowPasswordChange) {
        return next(forbidden('PASSWORD_CHANGE_REQUIRED', 'Choose a new password before you continue.'));
      }
      response.locals.auth = session;
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

/** Requires the owner's live session. Attendants are refused with 403 OWNER_ONLY. */
export function requireOwner(auth: AuthService, options: { allowPasswordChange?: boolean } = {}): RequestHandler {
  const user = requireUser(auth, options);
  return (request, response, next) => {
    void user(request, response, (error?: unknown) => {
      if (error) return next(error);
      if (authenticatedOwner(response).owner.role !== 'owner') return next(forbidden('OWNER_ONLY', 'Only the owner can do this.'));
      return next();
    });
  };
}

/** After requireUser: lets only the owner through this route (attendants get 403 OWNER_ONLY). */
export const ownerOnly: RequestHandler = (_request, response, next) =>
  next(authenticatedOwner(response).owner.role === 'owner' ? undefined : forbidden('OWNER_ONLY', 'Only the owner can do this.'));

/** The signed-in account (owner or attendant), after requireUser or requireOwner. */
export function authenticatedOwner(response: Response): AuthenticatedOwner {
  return response.locals.auth as AuthenticatedOwner;
}

/** True when the signed-in account is the owner (cost prices, profit and every sale are the owner's to see). */
export const isOwner = (response: Response): boolean => authenticatedOwner(response).owner.role === 'owner';
