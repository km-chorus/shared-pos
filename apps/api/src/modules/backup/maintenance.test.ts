import express, { Router } from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createErrorHandler } from '../../http/error-handler.js';
import { silentLogger } from '../../test/helpers.js';
import { maintenanceGuard } from './backup.routes.js';
import type { BackupService } from './backup.service.js';

/** The guard as the app mounts it: inside the /api/v1 router, where request.path loses the prefix. */
function app(maintenance: boolean) {
  const backups = { maintenance, trackWrite: () => () => undefined } as unknown as BackupService;
  const server = express();
  const api = Router();
  api.use(maintenanceGuard(backups));
  api.all(/.*/, (_request, response) => { response.json({ success: true }); });
  server.use('/api/v1', api);
  server.use(createErrorHandler(silentLogger));
  return server;
}

describe('maintenance guard', () => {
  it('during a restore, serves only health, backup status and restore progress', async () => {
    const during = app(true);
    for (const path of ['/api/v1/health', '/api/v1/backups/status', '/api/v1/backups/restore/job', '/api/v1/auth/state']) {
      expect((await request(during).get(path)).status).toBe(200);
    }
    expect((await request(during).post('/api/v1/backups/restore/recover')).status).toBe(200);
    for (const [method, path] of [['get', '/api/v1/products'], ['post', '/api/v1/inventory/receive'], ['post', '/api/v1/backups'], ['get', '/api/v1/backups/restore/jobs']] as const) {
      const response = await request(during)[method](path);
      expect(response.status).toBe(503);
      expect(response.body.code).toBe('MAINTENANCE');
    }
  });

  it('lets everything through outside a restore', async () => {
    expect((await request(app(false)).post('/api/v1/inventory/receive')).status).toBe(200);
  });
});
