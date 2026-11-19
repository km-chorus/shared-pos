import { createHash } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Protector } from './backup-key';
import { authorize, authorizationUrl, deleteRefreshToken, DRIVE_SCOPE, loadRefreshToken, OAuthCancelled, OAuthFailed, oauthConfig, pkcePair, revoke, saveRefreshToken, type OAuthConfig } from './google-oauth';

/** A stand-in for Electron safeStorage: reversible, but visibly not the plain token. */
const protector: Protector = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`protected:${Buffer.from(text).toString('base64')}`),
  decryptString: (data) => Buffer.from(data.toString().replace('protected:', ''), 'base64').toString(),
};

/** A fake Google token and revoke endpoint that checks PKCE the way Google does. */
class FakeTokenServer {
  server!: Server;
  base = '';
  /** code -> PKCE challenge it was issued for. */
  codes = new Map<string, string>();
  revoked: string[] = [];
  omitRefreshToken = false;
  lastRedirectUri = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      let raw = '';
      request.on('data', (chunk) => { raw += chunk; });
      request.on('end', () => {
        const body = new URLSearchParams(raw);
        response.setHeader('content-type', 'application/json');
        if (request.url === '/revoke') {
          this.revoked.push(body.get('token') ?? '');
          response.end('{}');
          return;
        }
        if (request.url !== '/token') {
          response.writeHead(404).end('{}');
          return;
        }
        const code = body.get('code') ?? '';
        const challenge = this.codes.get(code);
        const verifier = body.get('code_verifier') ?? '';
        this.lastRedirectUri = body.get('redirect_uri') ?? '';
        if (!challenge || createHash('sha256').update(verifier).digest('base64url') !== challenge || body.get('grant_type') !== 'authorization_code') {
          response.writeHead(400).end(JSON.stringify({ error: 'invalid_grant' }));
          return;
        }
        this.codes.delete(code);
        response.end(JSON.stringify({ access_token: 'access-1', expires_in: 3600, ...(this.omitRefreshToken ? {} : { refresh_token: 'refresh-abc' }) }));
      });
    });
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const fake = new FakeTokenServer();
let config: OAuthConfig;

beforeAll(async () => {
  await fake.start();
  config = oauthConfig('123-test.apps.googleusercontent.com', undefined, fake.base);
});
afterAll(() => fake.stop());

/** Plays the owner's browser: reads the sign-in URL and calls the app's loopback address back. */
function browser(answer: (url: URL) => Record<string, string>) {
  const opened: string[] = [];
  const pages: string[] = [];
  const openBrowser = async (address: string) => {
    opened.push(address);
    const url = new URL(address);
    const redirect = new URL(url.searchParams.get('redirect_uri')!);
    for (const [key, value] of Object.entries(answer(url))) redirect.searchParams.set(key, value);
    // Like a real browser, the callback happens after the app has gone on waiting.
    setTimeout(() => { void fetch(redirect).then((response) => response.text()).then((text) => pages.push(text)); }, 10);
  };
  return { openBrowser, opened, pages };
}

const grant = (url: URL) => {
  fake.codes.set('code-1', url.searchParams.get('code_challenge')!);
  return { code: 'code-1', state: url.searchParams.get('state')! };
};

describe('Google sign-in (installed-app flow)', () => {
  it('builds a sign-in address with PKCE S256, state, offline access and only the drive.file scope', () => {
    const { verifier, challenge } = pkcePair();
    expect(verifier.length).toBeGreaterThanOrEqual(43);
    expect(challenge).toBe(createHash('sha256').update(verifier).digest('base64url'));
    const url = new URL(authorizationUrl(config, 'http://127.0.0.1:5555/oauth2/callback', 'st', challenge));
    expect(url.searchParams.get('scope')).toBe(DRIVE_SCOPE);
    expect(DRIVE_SCOPE).toBe('https://www.googleapis.com/auth/drive.file');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.has('client_secret')).toBe(false);
  });

  it('uses Google\'s real endpoints when no test address is set', () => {
    const real = oauthConfig('x.apps.googleusercontent.com');
    expect(real.authUrl).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(real.tokenUrl).toBe('https://oauth2.googleapis.com/token');
  });

  it('completes the sign-in: loopback callback on 127.0.0.1, state checked, code exchanged with the PKCE verifier', async () => {
    const owner = browser(grant);
    const result = await authorize({ config, openBrowser: owner.openBrowser });
    expect(result).toEqual({ refreshToken: 'refresh-abc' });
    const redirect = new URL(new URL(owner.opened[0]!).searchParams.get('redirect_uri')!);
    expect(redirect.hostname).toBe('127.0.0.1');
    expect(redirect.pathname).toBe('/oauth2/callback');
    expect(fake.lastRedirectUri).toBe(redirect.toString());
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(owner.pages[0]).toContain('Google Drive connected');
    expect(owner.pages[0]).not.toContain('refresh-abc');
    // The one-time listener is gone afterwards.
    await expect(fetch(redirect)).rejects.toThrow();
  });

  it('rejects a callback whose state does not match (forged response)', async () => {
    const owner = browser((url) => ({ ...grant(url), state: 'forged-state' }));
    await expect(authorize({ config, openBrowser: owner.openBrowser })).rejects.toBeInstanceOf(OAuthFailed);
  });

  it('treats "access denied" as a cancellation, not an error', async () => {
    const owner = browser((url) => ({ error: 'access_denied', state: url.searchParams.get('state')! }));
    await expect(authorize({ config, openBrowser: owner.openBrowser })).rejects.toBeInstanceOf(OAuthCancelled);
  });

  it('fails when the code was not issued for this PKCE challenge', async () => {
    const owner = browser((url) => {
      fake.codes.set('code-2', 'some-other-challenge');
      return { code: 'code-2', state: url.searchParams.get('state')! };
    });
    await expect(authorize({ config, openBrowser: owner.openBrowser })).rejects.toThrow(/did not accept/);
  });

  it('fails clearly when Google grants no refresh token', async () => {
    fake.omitRefreshToken = true;
    try {
      await expect(authorize({ config, openBrowser: browser(grant).openBrowser })).rejects.toThrow(/lasting access/);
    } finally {
      fake.omitRefreshToken = false;
    }
  });

  it('stops waiting after the timeout, and when cancelled in the app', async () => {
    await expect(authorize({ config, openBrowser: async () => undefined, timeoutMs: 50 })).rejects.toBeInstanceOf(OAuthCancelled);
    const controller = new AbortController();
    const waiting = authorize({ config, openBrowser: async () => undefined, signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await expect(waiting).rejects.toThrow(/cancelled/);
  });

  it('revokes the token at Google, and reports false (not an exception) when Google cannot be reached', async () => {
    expect(await revoke(config, 'refresh-abc')).toBe(true);
    expect(fake.revoked).toContain('refresh-abc');
    expect(await revoke(oauthConfig('x.apps.googleusercontent.com', undefined, 'http://127.0.0.1:1'), 'refresh-abc')).toBe(false);
  });
});

describe('refresh token storage', () => {
  it('stores the token only protected by Windows, loads it back, and deletes it', async () => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-drive-'));
    expect(await saveRefreshToken(folder, 'refresh-abc', protector)).toBe('windows');
    const onDisk = await fs.readFile(join(folder, 'google-drive-token.json'), 'utf8');
    expect(onDisk).not.toContain('refresh-abc');
    expect(await loadRefreshToken(folder, protector)).toBe('refresh-abc');
    await deleteRefreshToken(folder);
    expect(await loadRefreshToken(folder, protector)).toBeNull();
  });

  it('keeps the token for this session only (writes nothing) when Windows protection is unavailable', async () => {
    const folder = await fs.mkdtemp(join(tmpdir(), 'pos-drive-'));
    const unavailable: Protector = { ...protector, isEncryptionAvailable: () => false };
    expect(await saveRefreshToken(folder, 'refresh-abc', unavailable)).toBe('session-only');
    expect(await fs.readdir(folder)).toEqual([]);
    expect(await loadRefreshToken(folder, unavailable)).toBeNull();
  });

  it('never logs tokens or secrets', () => {
    for (const file of ['google-oauth.ts', 'cloud-ipc.ts']) {
      expect(readFileSync(join(__dirname, file), 'utf8')).not.toMatch(/console\.(log|info|warn|error|debug)/);
    }
  });
});
