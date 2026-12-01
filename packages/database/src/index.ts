import { PrismaClient } from '@prisma/client';

export { Prisma } from '@prisma/client';
export type {
  PrismaClient,
  User,
  Session,
  BusinessSettings,
  Product,
  ProductBatch,
  Sale,
  SaleItem,
  SaleItemAllocation,
  Payment,
  InventoryMovement,
  AuditLog,
  Installation,
  Edition,
  AuditOutcome,
  PaymentMethod,
  MovementType,
} from '@prisma/client';

/** How long a statement waits for another program (a backup copy, the migration tool) to release the file. */
export const SQLITE_BUSY_TIMEOUT_SECONDS = 15;

/**
 * The database file a `file:` URL names (an absolute path; the API resolves relative paths when it reads its
 * configuration). Any query string (connection options) is not part of the path.
 */
export function sqliteFilePath(databaseUrl: string): string {
  if (!databaseUrl.startsWith('file:')) throw new Error('The database URL must be a file: URL (SQLite).');
  const path = databaseUrl.slice('file:'.length).split('?')[0]!;
  return path.startsWith('//') ? path.slice(2) : path;
}

/**
 * The URL Prisma is given: one connection, so the local service's statements and transactions run one after
 * another (SQLite allows one writer at a time; queuing them here means no "database is locked" between the
 * service's own requests), and a busy timeout for other programs. Any other options in the URL are kept.
 */
export function sqliteClientUrl(databaseUrl: string): string {
  const [base, query = ''] = databaseUrl.split('?');
  const options = new URLSearchParams(query);
  options.set('connection_limit', '1');
  if (!options.has('socket_timeout')) options.set('socket_timeout', String(SQLITE_BUSY_TIMEOUT_SECONDS));
  return `${base}?${options.toString()}`;
}

/**
 * A Prisma client for one installation's database (a SQLite file). The URL comes from configuration and is
 * never logged. Query logging stays off: queries can carry business data.
 */
export function createDatabaseClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    datasources: { db: { url: sqliteClientUrl(databaseUrl) } },
    log: [{ emit: 'event', level: 'error' }],
    errorFormat: 'minimal',
  });
}
