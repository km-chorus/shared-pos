import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import type { Protector } from './backup-key.js';

/**
 * Connecting Google Drive: Google's flow for desktop apps (OAuth 2.0 for installed applications).
 *
 * 1. A one-time local listener starts on 127.0.0.1 at a random port (the redirect address).
 * 2. The owner's normal browser opens Google's sign-in page, never an embedded window, which Google forbids
 *    and which would let the app see the Google password.
 * 3. Google sends the browser back to the listener with a code. The `state` value must match (protects against
 *    a forged callback), and PKCE (S256) proves the code is exchanged by the same app that asked for it.
 * 4. The code is exchanged for a refresh token, which is kept only protected by Windows (safeStorage/DPAPI)
 *    and handed to the API process over the private parent-child channel.
 *
 * Only the drive.file permission is requested: the app can see only files it created itself.
 */

export const DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export interface OAuthConfig {
  clientId: string;
  clientSecret?: string | undefined;
  authUrl: string;
  tokenUrl: string;
  revokeUrl: string;
}

/** Google's endpoints, or a local fake in tests (same base as the API's GOOGLE_API_BASE_URL). */
export function oauthConfig(clientId: string, clientSecret?: string, baseUrl?: string): OAuthConfig {
  if (baseUrl) {
    const base = baseUrl.replace(/\/$/, '');
    return { clientId, clientSecret, authUrl: `${base}/o/oauth2/v2/auth`, tokenUrl: `${base}/token`, revokeUrl: `${base}/revoke` };
  }
  return { clientId, clientSecret, authUrl: 'https://accounts.google.com/o/oauth2/v2/auth', tokenUrl: 'https://oauth2.googleapis.com/token', revokeUrl: 'https://oauth2.googleapis.com/revoke' };
}

export class OAuthCancelled extends Error {}
export class OAuthFailed extends Error {}

export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function authorizationUrl(config: OAuthConfig, redirectUri: string, state: string, challenge: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId, redirect_uri: redirectUri, response_type: 'code', scope: DRIVE_SCOPE,
    code_challenge: challenge, code_challenge_method: 'S256', state,
    // A refresh token is needed so backups can upload when the owner is not there.
    access_type: 'offline', prompt: 'consent',
  });
  return `${config.authUrl}?${params}`;
}

const sameText = (a: string, b: string) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

const PAGE = (title: string, text: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:Segoe UI,sans-serif;max-width:32rem;margin:4rem auto;line-height:1.5"><h1 style="font-size:1.3rem">${title}</h1><p>${text}</p><p>You can close this tab and return to the app.</p>`;

/**
 * Runs the whole sign-in. Resolves with the refresh token; rejects with OAuthCancelled (the owner said no,
 * closed the browser and the wait timed out, or cancelled in the app) or OAuthFailed.
 */
export async function authorize(options: { config: OAuthConfig; openBrowser: (url: string) => Promise<void>; timeoutMs?: number; signal?: AbortSignal }): Promise<{ refreshToken: string }> {
  const { verifier, challenge } = pkcePair();
  const state = randomBytes(32).toString('base64url');
  let finish!: (value: { code: string } | Error) => void;
  const result = new Promise<{ code: string } | Error>((resolve) => { finish = resolve; });

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (url.pathname !== '/oauth2/callback') {
      response.writeHead(404).end();
      return;
    }
    const error = url.searchParams.get('error');
    const code = url.searchParams.get('code');
    const returned = url.searchParams.get('state') ?? '';
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    if (!sameText(returned, state)) {
      response.end(PAGE('Sign-in not accepted', 'This sign-in response did not come from the app\'s own request, so it was ignored.'));
      finish(new OAuthFailed('The sign-in response did not match the request (state check failed).'));
      return;
    }
    if (error) {
      response.end(PAGE('Google Drive not connected', 'Access was not granted. Nothing was changed.'));
      finish(error === 'access_denied' ? new OAuthCancelled('Google Drive access was not granted.') : new OAuthFailed(`Google refused the sign-in (${error.slice(0, 60)}).`));
      return;
    }
    if (!code) {
      response.end(PAGE('Sign-in incomplete', 'Google did not return a code.'));
      finish(new OAuthFailed('Google did not return a sign-in code.'));
      return;
    }
    response.end(PAGE('Google Drive connected', 'The app can now store encrypted backups in its own folder in your Google Drive.'));
    finish({ code });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/oauth2/callback`;
  const timer = setTimeout(() => finish(new OAuthCancelled('The sign-in took too long and was stopped. Try again.')), options.timeoutMs ?? 5 * 60_000);
  const onAbort = () => finish(new OAuthCancelled('Connecting Google Drive was cancelled.'));
  options.signal?.addEventListener('abort', onAbort);

  try {
    await options.openBrowser(authorizationUrl(options.config, redirectUri, state, challenge));
    const outcome = await result;
    if (outcome instanceof Error) throw outcome;
    const body = new URLSearchParams({ code: outcome.code, client_id: options.config.clientId, code_verifier: verifier, grant_type: 'authorization_code', redirect_uri: redirectUri });
    if (options.config.clientSecret) body.set('client_secret', options.config.clientSecret);
    let response: Response;
    try {
      response = await fetch(options.config.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body, signal: AbortSignal.timeout(30_000) });
    } catch {
      throw new OAuthFailed('No connection to Google. Check the internet connection and try again.');
    }
    const data = (await response.json().catch(() => ({}))) as { refresh_token?: string; error?: string };
    if (!response.ok) throw new OAuthFailed(`Google did not accept the sign-in (${(data.error ?? String(response.status)).slice(0, 60)}).`);
    if (!data.refresh_token) throw new OAuthFailed('Google did not grant lasting access. Remove the app from your Google account\'s connected apps and connect again.');
    return { refreshToken: data.refresh_token };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onAbort);
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** Tells Google to cancel the app's access (best effort: the local token is removed either way). */
export async function revoke(config: OAuthConfig, token: string): Promise<boolean> {
  try {
    const response = await fetch(config.revokeUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token }), signal: AbortSignal.timeout(15_000) });
    return response.ok;
  } catch {
    return false;
  }
}

/* ---------- Refresh token storage (protected by Windows) ---------- */

const FILE = 'google-drive-token.json';

export async function saveRefreshToken(folder: string, token: string, protector: Protector): Promise<'windows' | 'session-only'> {
  if (!protector.isEncryptionAvailable()) return 'session-only';
  await fs.mkdir(folder, { recursive: true });
  const temp = join(folder, `.${FILE}.tmp`);
  await fs.writeFile(temp, JSON.stringify({ protectedToken: protector.encryptString(token).toString('base64') }), { mode: 0o600 });
  await fs.rename(temp, join(folder, FILE));
  return 'windows';
}

export async function loadRefreshToken(folder: string, protector: Protector): Promise<string | null> {
  try {
    if (!protector.isEncryptionAvailable()) return null;
    const stored = JSON.parse(await fs.readFile(join(folder, FILE), 'utf8')) as { protectedToken: string };
    return protector.decryptString(Buffer.from(stored.protectedToken, 'base64')) || null;
  } catch {
    return null;
  }
}

export async function deleteRefreshToken(folder: string): Promise<void> {
  await fs.rm(join(folder, FILE), { force: true });
}
