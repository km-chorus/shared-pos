import type { RequestHandler, Response } from 'express';
import { unauthenticated } from '../http/errors.js';
import type { AuthenticatedOwner, AuthService } from '../modules/auth/auth.service.js';

/** The bearer token from the Authorization header, or null. */
export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer ([A-Za-z0-9_-]{20,200})$/.exec(header ?? '');
  return match ? match[1]! : null;
}

/** Requires a live owner session; the owner and session are then on response.locals.auth. */
export function requireOwner(auth: AuthService): RequestHandler {
  return async (request, response, next) => {
    const token = bearerToken(request.headers.authorization);
    if (!token) return next(unauthenticated());
    try {
      response.locals.auth = await auth.verifySession(token);
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function authenticatedOwner(response: Response): AuthenticatedOwner {
  return response.locals.auth as AuthenticatedOwner;
}
