import { createHash, timingSafeEqual } from 'node:crypto';
import type { RequestHandler } from 'express';
import { forbidden, unauthenticated } from '../http/errors.js';

/**
 * Protects a localhost API from everything except the app's own Electron main process.
 *
 * Binding to 127.0.0.1 keeps the network out, but any program on the computer, and any web page open in
 * a browser, can still send requests to localhost. CORS does not stop that: a browser still sends the
 * request, CORS only hides the response. So three checks run on every request:
 *
 * 1. No browser origins. Browsers attach an Origin header to cross-site requests; the app's own calls
 *    come from Electron main (Node), which sends none. Any request with an Origin is refused, and no
 *    CORS headers are ever sent, so browsers cannot read responses either.
 * 2. Host must be 127.0.0.1 or localhost on the API port. This defeats DNS-rebinding, where a hostile
 *    site points its own domain at 127.0.0.1.
 * 3. A per-launch client secret. Electron main generates it at start-up and hands it only to the API
 *    process; every request except the health check must present it in the x-pos-client header.
 */
export function localClientGuard(options: { port: number; clientSecret: string; openPaths: string[] }): RequestHandler {
  const allowedHosts = new Set([`127.0.0.1:${options.port}`, `localhost:${options.port}`]);
  // Compare fixed-length digests so neither timing nor length reveals the secret.
  const expected = createHash('sha256').update(options.clientSecret).digest();

  return (request, _response, next) => {
    if (request.headers.origin !== undefined) {
      return next(forbidden('FORBIDDEN_ORIGIN', 'Requests from web pages are not accepted.'));
    }
    if (!allowedHosts.has(request.headers.host ?? '')) {
      return next(forbidden('FORBIDDEN_HOST', 'Requests must be made to the local API address.'));
    }
    if (options.openPaths.includes(request.path)) return next();

    const presented = request.headers['x-pos-client'];
    const digest = createHash('sha256').update(typeof presented === 'string' ? presented : '').digest();
    if (typeof presented !== 'string' || !timingSafeEqual(digest, expected)) {
      return next(unauthenticated('This client is not allowed to use the local API.'));
    }
    return next();
  };
}

/** Responses are never cached and never sniffed. */
export const noStore: RequestHandler = (_request, response, next) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  next();
};
