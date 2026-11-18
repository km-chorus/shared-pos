import type { Logger } from 'pino';
import type { DatabaseHealth } from '@pos/shared-types';
import type { PrismaClient } from '@pos/database';
import type { ApiConfig } from '../config/environment.js';
import { databaseUnavailable, editionMismatch } from '../http/errors.js';
import { checkInstallation } from './edition-guard.js';

/**
 * Access to this installation's database. Routes ask for the client through `client()`, which only
 * succeeds when the database is reachable, migrated and belongs to this edition; otherwise the request
 * is refused with a clear 503 rather than failing half-way.
 */
export interface DatabaseGateway {
  status(): Promise<DatabaseHealth>;
  client(): Promise<PrismaClient>;
  disconnect(): Promise<void>;
  /** Closes the connection and forgets the edition check, so the next use reconnects and checks again (after a restore). */
  reset(): Promise<void>;
}

/** Prisma error codes that mean the tables are missing: the migrations have not been applied. */
const SCHEMA_MISSING = new Set(['P2021', 'P2022']);

export function createDatabaseGateway(config: Pick<ApiConfig, 'DATABASE_URL' | 'edition'>, logger: Logger): DatabaseGateway {
  let prisma: PrismaClient | null = null;
  // Once the edition check has passed or failed it does not change while the process runs.
  let installation: 'match' | 'mismatch' | null = null;
  let lastProblem: string | null = null;

  const report = (problem: string, details: Record<string, unknown> = {}) => {
    // Log each kind of problem once, not on every health check. Never includes the connection URL.
    if (lastProblem === problem) return;
    lastProblem = problem;
    logger.error(details, problem);
  };

  async function status(): Promise<DatabaseHealth> {
    if (!config.DATABASE_URL) return 'not-configured';
    try {
      if (!prisma) {
        const { createDatabaseClient } = await import('@pos/database');
        prisma = createDatabaseClient(config.DATABASE_URL);
      }
      await prisma.$queryRaw`SELECT 1`;
      if (installation === null) {
        const result = await checkInstallation(prisma, config.edition);
        installation = result === 'mismatch' ? 'mismatch' : 'match';
        if (result === 'claimed') logger.info({ edition: config.edition }, 'Database claimed for this edition');
        if (result === 'mismatch') report('Database belongs to the other edition; refusing to use it');
      }
      if (installation === 'mismatch') return 'edition-mismatch';
      if (lastProblem) logger.info('Database connection restored');
      lastProblem = null;
      return 'connected';
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      const errorCode = (error as { errorCode?: unknown } | null)?.errorCode;
      if (typeof code === 'string' && SCHEMA_MISSING.has(code)) {
        report('Database schema is missing: run the migrations (npm run db:migrate:deploy)', { prismaCode: code });
      } else {
        report('Database unavailable', { prismaCode: typeof errorCode === 'string' ? errorCode : typeof code === 'string' ? code : undefined });
      }
      return 'unavailable';
    }
  }

  return {
    status,
    async client() {
      const state = await status();
      if (state === 'edition-mismatch') throw editionMismatch();
      if (state !== 'connected' || !prisma) throw databaseUnavailable();
      return prisma;
    },
    async disconnect() {
      await prisma?.$disconnect();
      prisma = null;
    },
    async reset() {
      await prisma?.$disconnect().catch(() => undefined);
      prisma = null;
      installation = null;
      lastProblem = null;
    },
  };
}
