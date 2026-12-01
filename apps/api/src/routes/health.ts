import { Router } from 'express';
import type { ApiFailure, ApiSuccess, BusinessEdition, HealthData } from '@pos/shared-types';
import { emptyQuerySchema } from '@pos/shared-validation';
import type { DatabaseGateway } from '../database/database.js';
import { databaseStorage } from '../database/disk-space.js';
import { validate } from '../http/request-validation.js';

const DEGRADED_MESSAGES = {
  'not-configured': 'The database connection is not configured.',
  unavailable: 'The database is not available.',
  'edition-mismatch': 'The database belongs to the other business edition.',
} as const;

/**
 * GET /api/v1/health: the API is running, and whether its database can be used.
 * Reports only the edition and a database state, never connection details. 200 when healthy,
 * 503 (with the same data) when the database cannot be used.
 */
export function createHealthRouter(options: { edition: BusinessEdition; database: DatabaseGateway; databaseFile?: string | null }): Router {
  const router = Router();
  router.get('/health', validate({ query: emptyQuerySchema }), async (_request, response) => {
    const database = await options.database.status();
    // Only the free-space level and megabytes: never a path.
    const storage = options.databaseFile ? await databaseStorage(options.databaseFile) : undefined;
    const data: HealthData = { status: database === 'connected' ? 'ok' : 'degraded', edition: options.edition, database, ...(storage ? { storage } : {}), timestamp: new Date().toISOString() };
    if (database === 'connected') {
      const body: ApiSuccess<HealthData> = { success: true, message: 'The API and database are available.', data };
      response.status(200).json(body);
      return;
    }
    const body: ApiFailure & { data: HealthData } = { success: false, message: DEGRADED_MESSAGES[database], code: 'DEGRADED', data };
    response.status(503).json(body);
  });
  return router;
}
