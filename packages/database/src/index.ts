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
  Edition,
  AuditOutcome,
  PaymentMethod,
  MovementType,
} from '@prisma/client';

/**
 * A Prisma client for one installation's database. The URL comes from configuration and is never
 * logged. Query logging stays off: queries can carry business data.
 */
export function createDatabaseClient(databaseUrl: string): PrismaClient {
  return new PrismaClient({
    datasources: { db: { url: databaseUrl } },
    log: [{ emit: 'event', level: 'error' }],
    errorFormat: 'minimal',
  });
}
