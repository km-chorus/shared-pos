import type { RequestHandler } from 'express';
import { tooManyRequests } from '../http/errors.js';

/**
 * A fixed-window request limit for sensitive routes (sign-in, owner setup). Every request reaches the
 * API from 127.0.0.1, so the limit is per route rather than per address. It complements the per-account
 * lock-out in the auth service: the lock-out survives a restart, this limit also covers unknown usernames.
 */
export function rateLimit(options: { windowMs: number; max: number; now?: () => number }): RequestHandler {
  const now = options.now ?? Date.now;
  let windowStart = now();
  let count = 0;

  return (_request, response, next) => {
    const current = now();
    if (current - windowStart >= options.windowMs) {
      windowStart = current;
      count = 0;
    }
    count += 1;
    if (count > options.max) {
      const retryAfter = Math.ceil((windowStart + options.windowMs - current) / 1000);
      response.setHeader('Retry-After', String(retryAfter));
      return next(tooManyRequests(`Too many attempts. Try again in ${Math.max(1, Math.ceil(retryAfter / 60))} minute${retryAfter > 60 ? 's' : ''}.`));
    }
    return next();
  };
}
