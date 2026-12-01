import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { rateLimit } from './middleware/rate-limit.js';
import { createErrorHandler } from './http/error-handler.js';
import { hashPassword, needsRehash, SCRYPT_PARAMS, verifyPassword } from './modules/auth/password.js';
import { hashSessionToken, newSessionToken } from './modules/auth/session-token.js';
import { loginSchema, setupOwnerSchema } from './modules/auth/auth.schemas.js';
import { bearerToken } from './middleware/authenticate.js';
import { loadConfig } from './config/environment.js';
import { memoryLogger, silentLogger, testConfig } from './test/helpers.js';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
// Fast parameters for most tests; one test uses the real ones.
const FAST = { N: 2 ** 12, r: 8, p: 1 };

describe('password hashing', () => {
  it('hashes with a random salt and verifies only the right password', async () => {
    const first = await hashPassword('Correct-horse-9', FAST);
    const second = await hashPassword('Correct-horse-9', FAST);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^scrypt\$4096\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(first).not.toContain('Correct-horse-9');
    expect(await verifyPassword('Correct-horse-9', first)).toBe(true);
    expect(await verifyPassword('correct-horse-9', first)).toBe(false);
    expect(await verifyPassword('', first)).toBe(false);
  });

  it('never matches a malformed stored hash', async () => {
    for (const stored of ['', 'plain-text', 'bcrypt$x$y', 'scrypt$4096$8$1$$']) expect(await verifyPassword('anything', stored)).toBe(false);
  });

  it('flags weaker hashes for an upgrade, and accepts the current parameters', async () => {
    expect(needsRehash(await hashPassword('Correct-horse-9', FAST))).toBe(true);
    const strong = await hashPassword('Correct-horse-9');
    expect(strong.startsWith(`scrypt$${SCRYPT_PARAMS.N}$${SCRYPT_PARAMS.r}$${SCRYPT_PARAMS.p}$`)).toBe(true);
    expect(needsRehash(strong)).toBe(false);
    expect(await verifyPassword('Correct-horse-9', strong)).toBe(true);
  });

  it('treats composed and decomposed accents as the same password', async () => {
    const stored = await hashPassword('Café-Owner-12', FAST);
    expect(await verifyPassword('Café-Owner-12', stored)).toBe(true);
  });
});

describe('session tokens', () => {
  it('are 256-bit, URL-safe and unique', () => {
    const tokens = new Set(Array.from({ length: 200 }, () => newSessionToken()));
    expect(tokens.size).toBe(200);
    for (const token of tokens) expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it('are stored only as a SHA-256 hex digest', () => {
    const token = newSessionToken();
    const hash = hashSessionToken(token);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toContain(token);
    expect(hashSessionToken(token)).toBe(hash);
  });

  it('are accepted only as a well-formed bearer header', () => {
    const token = newSessionToken();
    expect(bearerToken(`Bearer ${token}`)).toBe(token);
    for (const header of [undefined, '', token, `bearer ${token}`, `Bearer ${token} extra`, 'Bearer short', `Bearer ${token}'--`]) expect(bearerToken(header)).toBeNull();
  });
});

describe('auth input schemas', () => {
  const valid = { username: 'Owner.Main', displayName: 'Ama Mensah', password: 'Strong-pass-42' };

  it('normalises the username to lower case and accepts a strong password', () => {
    expect(setupOwnerSchema.parse(valid).username).toBe('owner.main');
  });

  it.each([
    ['too short', 'Ab1!'],
    ['one character class', 'alllowercaseletters'],
    ['same as username', 'owner.main'],
    ['too long', `Aa1-${'x'.repeat(130)}`],
  ])('rejects a password that is %s', (_label, password) => {
    expect(setupOwnerSchema.safeParse({ ...valid, password }).success).toBe(false);
  });

  it('rejects unknown fields, so no one can set a role or id', () => {
    expect(setupOwnerSchema.safeParse({ ...valid, role: 'admin' }).success).toBe(false);
    expect(loginSchema.safeParse({ username: 'owner', password: 'x', isOwner: true }).success).toBe(false);
  });
});

describe('rate limiter', () => {
  function limited(max: number, clock: { now: number }) {
    const app = express();
    app.post('/attempt', rateLimit({ windowMs: 60_000, max, now: () => clock.now }), (_request, response) => { response.json({ ok: true }); });
    app.use(createErrorHandler(silentLogger));
    return app;
  }

  it('allows the limit, then answers 429 with Retry-After until the window resets', async () => {
    const clock = { now: 1_000_000 };
    const app = limited(3, clock);
    for (let index = 0; index < 3; index += 1) expect((await request(app).post('/attempt')).status).toBe(200);
    const refused = await request(app).post('/attempt');
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe('TOO_MANY_ATTEMPTS');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    clock.now += 60_000;
    expect((await request(app).post('/attempt')).status).toBe(200);
  });
});

describe('logging', () => {
  it('redacts secrets from logged objects and headers', () => {
    const config = testConfig();
    const { logger, text } = memoryLogger(config);
    logger.info({ password: 'Hunter-22-secret', token: 'tok-abc-123', nested: { passwordHash: 'scrypt$x', sessionToken: 's3cr3t' }, databaseUrl: 'mysql://u:p@h/db' }, 'test');
    logger.info({ req: { headers: { authorization: 'Bearer abcdefghijklmnopqrstuvwxyz', 'x-pos-client': 'client-secret-value' } } }, 'request');
    const output = text();
    for (const secret of ['Hunter-22-secret', 'tok-abc-123', 'scrypt$x', 's3cr3t', 'mysql://', 'abcdefghijklmnopqrstuvwxyz', 'client-secret-value']) expect(output).not.toContain(secret);
    expect(output).toContain('[REDACTED]');
  });

  it('hides unexpected error details from the client', async () => {
    const app = express();
    app.get('/boom', () => { throw new Error('SELECT * FROM users -- secret detail'); });
    app.use(createErrorHandler(silentLogger));
    const response = await request(app).get('/boom');
    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ success: false, code: 'INTERNAL_ERROR' });
    expect(JSON.stringify(response.body)).not.toContain('SELECT');
  });
});

describe('configuration', () => {
  it('keeps .env out of Git and ships placeholders only', () => {
    const gitignore = readFileSync(`${repoRoot}.gitignore`, 'utf8');
    expect(gitignore.split(/\r?\n/)).toContain('.env');
    try {
      execFileSync('git', ['check-ignore', '-q', '--no-index', '.env'], { cwd: repoRoot, stdio: 'ignore' });
    } catch (error) {
      // Exit status 1 means "not ignored"; anything else (no git) leaves the .gitignore check above.
      if ((error as { status?: number }).status === 1) throw new Error('.env is not ignored by Git');
    }
    const example = readFileSync(`${repoRoot}.env.example`, 'utf8');
    expect(example).toMatch(/^DATABASE_URL="file:\.\/data\/drug-store\.db"$/m);
    // The MySQL source for the migration tool is a placeholder, and commented out.
    expect(example).toMatch(/^# MYSQL_SOURCE_URL="mysql:\/\/<user>:<password>@127\.0\.0\.1:3306\/drug_store_db"$/m);
    expect(example).not.toMatch(/^TEST_(AGRO_)?DATABASE_URL=/m);
    expect(example).not.toMatch(/postgres/i);
    expect(example).toMatch(/^BUSINESS_EDITION=drug_store$/m);
  });

  it('refuses a DATABASE_URL that is not a SQLite file (a server address, MySQL included) and never echoes it', () => {
    for (const url of ['postgresql://user:SuperSecret1@localhost/db', 'mysql://user:SuperSecret1@127.0.0.1:3306/drug_store_db', 'file:']) {
      let message = '';
      try {
        testConfig({ DATABASE_URL: url });
      } catch (error) {
        message = (error as Error).message;
      }
      expect(message, url).not.toBe('');
      expect(message).not.toContain('SuperSecret1');
    }
    // A MySQL address gets the way forward.
    expect(() => testConfig({ DATABASE_URL: 'mysql://u:p@127.0.0.1/drug_store_db' })).toThrow(/SQLite file/);
  });

  it('takes a relative database file from the API folder and keeps an absolute one', () => {
    const relative = loadConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: 'file:./data/drug-store.db' }, 'C:\\pos\\apps\\api');
    expect(relative.DATABASE_URL).toBe('file:C:/pos/apps/api/data/drug-store.db');
    const absolute = loadConfig({ BUSINESS_EDITION: 'drug_store', DATABASE_URL: 'file:D:/Shop Data/drug-store.db' }, 'C:\\elsewhere');
    expect(absolute.DATABASE_URL).toBe('file:D:/Shop Data/drug-store.db');
  });

  it('refuses a short client secret and unknown editions', () => {
    expect(() => testConfig({ API_CLIENT_SECRET: 'short' })).toThrow();
    expect(() => testConfig({ BUSINESS_EDITION: 'hardware' })).toThrow();
  });
});

describe('stock history is append-only', () => {
  it('no application code edits or deletes stock movements, or deletes batches', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'apps/api/src'], { cwd: repoRoot, encoding: 'utf8' })
      .split(/\r?\n/).filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts') && !file.includes('/test/') && existsSync(`${repoRoot}${file}`));
    expect(files.length).toBeGreaterThan(10);
    for (const file of files) {
      const source = readFileSync(`${repoRoot}${file}`, 'utf8');
      expect(source, file).not.toMatch(/inventoryMovement\.(update|updateMany|delete|deleteMany|upsert)\b/);
      expect(source, file).not.toMatch(/productBatch\.(delete|deleteMany)\b/);
      expect(source, file).not.toMatch(/(UPDATE|DELETE FROM)\s+[`"]?inventory_movements/i);
    }
  });
});
