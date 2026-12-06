import { randomUUID } from 'node:crypto';
import { sqliteFilePath } from '@pos/database';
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
import { createBatchRouter } from './modules/batches/batches.routes.js';
import { BatchService } from './modules/batches/batches.service.js';
import { createSalesRouter } from './modules/sales/sales.routes.js';
import { SalesService } from './modules/sales/sales.service.js';
import { createDashboardRouter, createReportsRouter } from './modules/reports/reports.routes.js';
import { ReportsService } from './modules/reports/reports.service.js';
import { createBackupRouter, maintenanceGuard } from './modules/backup/backup.routes.js';
import { BackupService } from './modules/backup/backup.service.js';
import { CloudBackupService } from './modules/backup/cloud/cloud.service.js';
import { createHealthRouter } from './routes/health.js';
import { StaffService } from './modules/staff/staff.service.js';
import { createStaffRouter } from './modules/staff/staff.routes.js';
import { NetworkMonitor } from './modules/network/network.monitor.js';
import { createNetworkRouter } from './modules/network/network.routes.js';
import { createSettingsRouter } from './modules/settings/settings.routes.js';
import { SettingsService } from './modules/settings/settings.service.js';

export const API_PREFIX = '/api/v1';
/** The only route that answers without the client secret. It reveals nothing but health. */
const OPEN_PATHS = [`${API_PREFIX}/health`];

export interface AppDependencies {
  config: Pick<ApiConfig, 'edition' | 'API_PORT' | 'clientSecret' | 'SESSION_IDLE_MINUTES' | 'SESSION_MAX_HOURS' | 'DATABASE_URL' | 'BACKUP_ROOT' | 'MIGRATIONS_DIR' | 'PRODUCT_IMAGES_DIR' | 'APP_VERSION' | 'GOOGLE_OAUTH_CLIENT_ID' | 'GOOGLE_OAUTH_CLIENT_SECRET' | 'GOOGLE_API_BASE_URL'>;
  logger: Logger;
  database: DatabaseGateway;
  /** Limit on password attempts (sign-in and owner setup) per window. */
  passwordAttempts?: { windowMs: number; max: number };
  now?: () => Date;
  /** A ready-made backup service (tests); otherwise one is built from the configuration. */
  backups?: BackupService;
  /** A ready-made Google Drive service (tests). */
  cloud?: CloudBackupService;
  /** A ready-made internet monitor (tests). Built but not started here: the server starts it. */
  network?: NetworkMonitor;
}

/**
 * Builds the Express application. Order matters: request ids and logging first, then the local-client
 * guard (before any body is parsed), body parsing with a size limit, the versioned routes, and finally
 * the 404 and error handlers.
 */
export function createApp({ config, logger, database, passwordAttempts = { windowMs: 15 * 60_000, max: 20 }, now, backups: givenBackups, cloud: givenCloud, network: givenNetwork }: AppDependencies) {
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
  // Bodies are small everywhere except the shop settings, which can carry the receipt logo (up to 300 KB).
  const smallJson = express.json({ limit: '64kb', strict: true });
  const settingsJson = express.json({ limit: '512kb', strict: true });
  app.use((request, response, next) => (request.path === `${API_PREFIX}/settings` ? settingsJson : smallJson)(request, response, next));

  const auth = new AuthService({
    database: () => database.client(),
    logger,
    sessionIdleMinutes: config.SESSION_IDLE_MINUTES,
    sessionMaxHours: config.SESSION_MAX_HOURS,
    ...(now ? { now } : {}),
  });

  const staff = new StaffService({ database: () => database.client(), logger, ...(now ? { now } : {}) });
  const products = new ProductService({ database: () => database.client(), logger, edition: config.edition });

  const inventory = new InventoryService({ database: () => database.client(), logger, ...(now ? { now } : {}) });
  const batches = new BatchService({ database: () => database.client(), inventory, logger, ...(now ? { now } : {}) });
  const sales = new SalesService({ database: () => database.client(), inventory, batches, edition: config.edition, logger, ...(now ? { now } : {}) });
  const settings = new SettingsService({ database: () => database.client(), logger });
  const reports = new ReportsService({ database: () => database.client(), batches, ...(now ? { now } : {}) });

  const backups = givenBackups ?? new BackupService({ config, database, logger, ...(now ? { now } : {}) });

  const network = givenNetwork ?? new NetworkMonitor({ logger, ...(now ? { now } : {}) });
  const cloud = givenCloud ?? new CloudBackupService({
    backups, edition: config.edition, clientId: config.GOOGLE_OAUTH_CLIENT_ID, clientSecret: config.GOOGLE_OAUTH_CLIENT_SECRET, baseUrl: config.GOOGLE_API_BASE_URL, logger, network, ...(now ? { now } : {}),
  });
  backups.attachCloud(cloud);
  // When the internet comes back, waiting Google Drive uploads resume by themselves.
  network.onChange((status, previous) => { void cloud.onNetworkChange(status, previous).catch((error: Error) => logger.warn({ err: error.message }, 'Resuming Google Drive uploads failed')); });

  const api = Router();
  // During a restore, nothing but status and progress is served.
  api.use(maintenanceGuard(backups));
  api.use(createHealthRouter({ edition: config.edition, database, databaseFile: config.DATABASE_URL ? sqliteFilePath(config.DATABASE_URL) : null }));
  api.use('/network', createNetworkRouter(network));
  api.use('/auth', createAuthRouter(auth, passwordAttempts));
  api.use('/staff', createStaffRouter(staff, auth));
  api.use('/products', createProductRouter(products, auth, config.edition));
  api.use('/inventory', createInventoryRouter(inventory, auth));
  api.use('/batches', createBatchRouter(batches, auth));
  api.use('/sales', createSalesRouter(sales, auth));
  api.use('/settings', createSettingsRouter(settings, auth));
  api.use('/reports', createReportsRouter(reports, auth));
  api.use('/dashboard', createDashboardRouter(reports, auth));
  api.use('/backups', createBackupRouter(backups, auth, cloud));
  app.use(API_PREFIX, api);

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));
  return Object.assign(app, { services: { auth, staff, products, inventory, batches, sales, reports, settings, backups, cloud, network } });
}
