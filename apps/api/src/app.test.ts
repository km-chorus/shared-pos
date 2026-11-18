import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from './app.js';
import { clientHeaders, fakeDatabase, HOST, silentLogger, TEST_PORT, testConfig } from './test/helpers.js';

const config = testConfig();
const app = (state: Parameters<typeof fakeDatabase>[0] = 'connected') => createApp({ config, logger: silentLogger, database: fakeDatabase(state) });

describe('GET /api/v1/health', () => {
  it('reports a healthy API and connected database in the standard envelope', async () => {
    const response = await request(app()).get('/api/v1/health').set('Host', HOST);
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ success: true, data: { status: 'ok', edition: 'drug-store', database: 'connected' } });
    expect(typeof response.body.message).toBe('string');
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-powered-by']).toBeUndefined();
  });

  it.each(['not-configured', 'unavailable', 'edition-mismatch'] as const)('answers 503 when the database is %s, without connection details', async (state) => {
    const response = await request(app(state)).get('/api/v1/health').set('Host', HOST);
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ success: false, code: 'DEGRADED', data: { status: 'degraded', database: state } });
    expect(JSON.stringify(response.body)).not.toMatch(/mysql:|password|DATABASE_URL/i);
  });

  it('is the only route open without the client secret', async () => {
    expect((await request(app()).get('/api/v1/health').set('Host', HOST)).status).toBe(200);
    expect((await request(app()).get('/api/v1/auth/state').set('Host', HOST)).status).toBe(401);
  });

  it('rejects unexpected query parameters with field errors', async () => {
    const response = await request(app()).get('/api/v1/health?unexpected=true').set('Host', HOST);
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ success: false, code: 'VALIDATION_ERROR' });
    expect(Array.isArray(response.body.errors)).toBe(true);
  });
});

describe('local client guard', () => {
  it('refuses requests that carry a browser Origin, even with the secret', async () => {
    const response = await request(app()).get('/api/v1/health').set({ ...clientHeaders, Origin: 'https://evil.example' });
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('FORBIDDEN_ORIGIN');
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('refuses a "null" origin from sandboxed pages and file URLs', async () => {
    const response = await request(app()).get('/api/v1/health').set({ ...clientHeaders, Origin: 'null' });
    expect(response.status).toBe(403);
  });

  it('refuses foreign Host headers (DNS rebinding)', async () => {
    for (const host of ['evil.example', `evil.example:${TEST_PORT}`, '127.0.0.1:9999', `192.168.1.10:${TEST_PORT}`]) {
      const response = await request(app()).get('/api/v1/health').set('Host', host);
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('FORBIDDEN_HOST');
    }
  });

  it('accepts localhost and 127.0.0.1 on the API port', async () => {
    expect((await request(app()).get('/api/v1/health').set('Host', `localhost:${TEST_PORT}`)).status).toBe(200);
    expect((await request(app()).get('/api/v1/health').set('Host', HOST)).status).toBe(200);
  });

  it('requires the exact client secret on every other route', async () => {
    const missing = await request(app()).get('/api/v1/auth/state').set('Host', HOST);
    const wrong = await request(app()).get('/api/v1/auth/state').set({ host: HOST, 'x-pos-client': 'wrong-secret' });
    const prefix = await request(app()).get('/api/v1/auth/state').set({ host: HOST, 'x-pos-client': clientHeaders['x-pos-client'].slice(0, -1) });
    for (const response of [missing, wrong, prefix]) {
      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ success: false, code: 'UNAUTHENTICATED' });
    }
  });

  it('checks the secret before parsing a body', async () => {
    const response = await request(app()).post('/api/v1/auth/login').set('Host', HOST).set('Content-Type', 'application/json').send('{not json');
    expect(response.status).toBe(401);
  });
});

describe('errors and envelopes', () => {
  it('answers unknown routes with 404 NOT_FOUND', async () => {
    const response = await request(app()).get('/api/v1/nothing-here').set(clientHeaders);
    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ success: false, code: 'NOT_FOUND' });
  });

  it('does not expose unversioned routes', async () => {
    expect((await request(app()).get('/health').set(clientHeaders)).status).toBe(404);
  });

  it('answers malformed JSON with 400 INVALID_JSON', async () => {
    const response = await request(app()).post('/api/v1/auth/login').set(clientHeaders).set('Content-Type', 'application/json').send('{"username": ');
    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ success: false, code: 'INVALID_JSON' });
  });

  it('answers oversized bodies with 413 PAYLOAD_TOO_LARGE', async () => {
    const response = await request(app()).post('/api/v1/auth/login').set(clientHeaders).send({ username: 'owner', password: 'x'.repeat(70_000) });
    expect(response.status).toBe(413);
    expect(response.body).toMatchObject({ success: false, code: 'PAYLOAD_TOO_LARGE' });
  });

  it('validates bodies before touching the database, listing each field', async () => {
    const response = await request(app('unavailable')).post('/api/v1/auth/setup').set(clientHeaders).send({ username: 'A', password: 'short', extra: true });
    expect(response.status).toBe(400);
    expect(response.body.code).toBe('VALIDATION_ERROR');
    const fields = (response.body.errors as { path: string }[]).map((error) => error.path);
    expect(fields).toEqual(expect.arrayContaining(['body.username', 'body.password', 'body.displayName']));
  });

  it('answers 503 DATABASE_UNAVAILABLE when a route needs the database and it is down', async () => {
    const response = await request(app('unavailable')).post('/api/v1/auth/login').set(clientHeaders).send({ username: 'owner', password: 'Whatever123!' });
    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ success: false, code: 'DATABASE_UNAVAILABLE' });
  });

  it('answers 503 DATABASE_EDITION_MISMATCH for the other edition’s database', async () => {
    const response = await request(app('edition-mismatch')).get('/api/v1/auth/state').set(clientHeaders);
    expect(response.status).toBe(503);
    expect(response.body.code).toBe('DATABASE_EDITION_MISMATCH');
  });

  it('requires a bearer session for /auth/me and /auth/logout', async () => {
    expect((await request(app()).get('/api/v1/auth/me').set(clientHeaders)).status).toBe(401);
    expect((await request(app()).post('/api/v1/auth/logout').set(clientHeaders)).status).toBe(401);
  });

  it('has no public registration route', async () => {
    for (const path of ['/api/v1/auth/register', '/api/v1/auth/signup', '/api/v1/users']) {
      expect((await request(app()).post(path).set(clientHeaders).send({})).status).toBe(404);
    }
  });
});
