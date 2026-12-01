import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Logger } from 'pino';
import type { ApiFailure } from '@pos/shared-types';
import { isDiskFull } from '../database/disk-space.js';
import { AppError } from './errors.js';

function failure(code: string, message: string, requestId: unknown, errors?: ApiFailure['errors']): ApiFailure {
  return { success: false, message, code, ...(errors ? { errors } : {}), ...(typeof requestId === 'string' ? { requestId } : {}) };
}

export const notFoundHandler: RequestHandler = (request, response) => {
  response.status(404).json(failure('NOT_FOUND', 'The requested endpoint was not found.', request.id));
};

/** Known Prisma request errors, recognised by their code without importing the client into the HTTP layer. */
function prismaCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' && /^P\d{4}$/.test(code) ? code : null;
}

/**
 * The single place errors become responses. Expected problems (AppError) are sent as they are.
 * Everything else is logged with the request id and answered with a generic message, so database errors,
 * SQL and stack traces stay in the log.
 */
export function createErrorHandler(logger: Logger): ErrorRequestHandler {
  return (error: unknown, request, response, _next) => {
    if (error instanceof AppError) {
      if (error.status >= 500) logger.warn({ requestId: request.id, code: error.code }, 'Request refused');
      response.status(error.status).json(failure(error.code, error.message, request.id, error.errors));
      return;
    }

    // Body parser problems: malformed JSON and oversized bodies.
    const type = (error as { type?: unknown } | null)?.type;
    if (type === 'entity.parse.failed') {
      response.status(400).json(failure('INVALID_JSON', 'The request body is not valid JSON.', request.id));
      return;
    }
    if (type === 'entity.too.large') {
      response.status(413).json(failure('PAYLOAD_TOO_LARGE', 'The request is too large.', request.id));
      return;
    }

    // The computer's disk is full: SQLite refused to save, and rolled the whole operation back.
    if (isDiskFull(error)) {
      logger.error({ requestId: request.id }, 'Disk full: the database could not save');
      response.status(507).json(failure('DISK_FULL', 'This computer\'s disk is full, so this could not be saved (nothing was half-saved). Free some space, or call your support person, then try again.', request.id));
      return;
    }

    const code = prismaCode(error);
    if (code === 'P2002') {
      response.status(409).json(failure('CONFLICT', 'This record conflicts with one that already exists.', request.id));
      return;
    }
    if (code === 'P1001' || code === 'P1002' || code === 'P1017') {
      logger.error({ requestId: request.id, prismaCode: code }, 'Database connection lost');
      response.status(503).json(failure('DATABASE_UNAVAILABLE', 'The shop records could not be opened. Close any other copy of the app, then try again.', request.id));
      return;
    }

    logger.error({ err: error, requestId: request.id }, 'Unhandled API error');
    response.status(500).json(failure('INTERNAL_ERROR', 'Something went wrong in the local API. Please try again.', request.id));
  };
}
