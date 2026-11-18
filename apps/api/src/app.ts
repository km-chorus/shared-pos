import { randomUUID } from 'node:crypto';
import express, { Router } from 'express';
import { pinoHttp } from 'pino-http';
import type { Logger } from 'pino';
import type { ApiConfig } from './config/environment.js';
import type { DatabaseGateway } from './database/database.js';
import { createErrorHandler, notFoundHandler } from './http/error-handler.js';
import { localClientGuard, noStore } from './middleware/local-client-guard.js';
import { createAuthRouter } from './modules/auth/auth.routes.js';
import { AuthService } from './modules/auth/auth.service.js';
import { createProductRouter } from './modules/products/product.routes.js';
import { ProductService } from './modules/products/product.service.js';
import { createInventoryRouter } from './modules/inventory/inventory.routes.js';
import { InventoryService } from './modules/inventory/inventory.service.js';
import { createBackupRouter, maintenanceGuard } from './modules/backup/backup.routes.js';
import { BackupService } from './modules/backup/backup.service.js';
import { CloudBackupService } from './modules/backup/cloud/cloud.service.js';
import { createHealthRouter } from './routes/health.js';

export const API_PREFIX = '/api/v1';
/** The only route that answers without the client secret. It reveals nothing but health. */
const OPEN_PATHS = [`${API_PREFIX}/health`];

export interface AppDependencies {
  config: Pick<ApiConfig, 'edition' | 'API_PORT' | 'clientSecret' | 'SESSION_IDLE_MINUTES' | 'SESSION_MAX_HOURS' | 'DATABASE_URL' | 'BACKUP_ROOT' | 'MYSQL_BIN_DIR' | 'MIGRATIONS_DIR' | 'APP_VERSION' | 'GOOGLE_OAUTH_CLIENT_ID' | 'GOOGLE_OAUTH_CLIENT_SECRET' | 'GOOGLE_API_BASE_URL'>;
  logger: Logger;
  database: DatabaseGateway;
  /** Limit on password attempts (sign-in and owner setup) per window. */
  passwordAttempts?: { windowMs: number; max: number };
  now?: () => Date;
  /** A ready-made backup service (tests); otherwise one is built from the configuration. */
  backups?: BackupService;
  /** A ready-made Google Drive service (tests). */
  cloud?: CloudBackupService;
}

/**
 * Builds the Express application. Order matters: request ids and logging first, then the local-client
 * guard (before any body is parsed), body parsing with a size limit, the versioned routes, and finally
 * the 404 and error handlers.
 */
export function createApp({ config, logger, database, passwordAttempts = { windowMs: 15 * 60_000, max: 20 }, now, backups: givenBackups, cloud: givenCloud }: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.use(pinoHttp({
    logger,
    genReqId: (_request, response) => {
      const requestId = randomUUID();
      response.setHeader('x-request-id', requestId);
      return requestId;
    },
    // Request bodies are never logged; only method, URL, status and timing.
    serializers: {
      req: (request: { id: unknown; method: string; url: string }) => ({ id: request.id, method: request.method, url: request.url }),
      res: (response: { statusCode: number }) => ({ statusCode: response.statusCode }),
    },
  }));
  app.use(noStore);
  app.use(localClientGuard({ port: config.API_PORT, clientSecret: config.clientSecret, openPaths: OPEN_PATHS }));
  app.use(express.json({ limit: '64kb', strict: true }));

  const auth = new AuthService({
    database: () => database.client(),
    logger,
    sessionIdleMinutes: config.SESSION_IDLE_MINUTES,
    sessionMaxHours: config.SESSION_MAX_HOURS,
    ...(now ? { now } : {}),
  });

  const products = new ProductService({ database: () => database.client(), logger, edition: config.edition });

  const inventory = new InventoryService({ database: () => database.client(), logger, ...(now ? { now } : {}) });

  const backups = givenBackups ?? new BackupService({ config, database, logger, ...(now ? { now } : {}) });

  const cloud = givenCloud ?? new CloudBackupService({
    backups, edition: config.edition, clientId: config.GOOGLE_OAUTH_CLIENT_ID, clientSecret: config.GOOGLE_OAUTH_CLIENT_SECRET, baseUrl: config.GOOGLE_API_BASE_URL, logger, ...(now ? { now } : {}),
  });
  backups.attachCloud(cloud);

  const api = Router();
  // During a restore, nothing but status and progress is served.
  api.use(maintenanceGuard(backups));
  api.use(createHealthRouter({ edition: config.edition, database }));
  api.use('/auth', createAuthRouter(auth, passwordAttempts));
  api.use('/products', createProductRouter(products, auth, config.edition));
  api.use('/inventory', createInventoryRouter(inventory, auth));
  api.use('/backups', createBackupRouter(backups, auth, cloud));
  app.use(API_PREFIX, api);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return Object.assign(app, { services: { auth, products, inventory, backups, cloud } });
}
