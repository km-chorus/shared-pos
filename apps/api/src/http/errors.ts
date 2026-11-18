import type { ApiFieldError } from '@pos/shared-types';

/**
 * An error the API reports to the client as-is: an HTTP status, a stable code and a message written for
 * the owner. Anything that is not an AppError is reported as a generic internal error, so database
 * messages, stack traces and internal details never reach the client.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly errors?: ApiFieldError[],
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const validationError = (errors: ApiFieldError[]) => new AppError(400, 'VALIDATION_ERROR', 'Some of the information sent is not valid.', errors);
export const unauthenticated = (message = 'Sign in to continue.') => new AppError(401, 'UNAUTHENTICATED', message);
export const forbidden = (code: string, message: string) => new AppError(403, code, message);
export const conflict = (code: string, message: string) => new AppError(409, code, message);
export const tooManyRequests = (message: string) => new AppError(429, 'TOO_MANY_ATTEMPTS', message);
export const databaseUnavailable = () => new AppError(503, 'DATABASE_UNAVAILABLE', 'The database is not available. Check that MySQL is running, then try again.');
export const editionMismatch = () =>
  new AppError(503, 'DATABASE_EDITION_MISMATCH', 'This database belongs to the other business edition. Check the installation’s database settings.');
