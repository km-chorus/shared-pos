import type { RequestHandler, Response } from 'express';
import type { z } from 'zod';
import { validationError } from './errors.js';

/**
 * Validates request parts against Zod schemas before the controller runs. The parsed (and so trimmed,
 * coerced and stripped) values are stored on response.locals.valid; controllers read only those, never
 * the raw request. Unknown body fields are rejected by the schemas (.strict()).
 */
export interface RequestSchemas {
  body?: z.ZodType;
  query?: z.ZodType;
  params?: z.ZodType;
}

export function validate(schemas: RequestSchemas): RequestHandler {
  return (request, response, next) => {
    const valid: Record<string, unknown> = {};
    const errors: Array<{ path: string; message: string }> = [];
    for (const part of ['params', 'query', 'body'] as const) {
      const schema = schemas[part];
      if (!schema) continue;
      const result = schema.safeParse(request[part] ?? {});
      if (result.success) valid[part] = result.data;
      else errors.push(...result.error.issues.map((issue) => ({ path: [part, ...issue.path].join('.'), message: issue.message })));
    }
    if (errors.length > 0) return next(validationError(errors));
    response.locals.valid = valid;
    return next();
  };
}

/** The validated request parts, typed by the caller. */
export function validated<T>(response: Response, part: 'body' | 'query' | 'params'): T {
  return (response.locals.valid as Record<string, unknown>)[part] as T;
}
