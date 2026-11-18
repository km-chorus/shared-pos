import type { Logger } from 'pino';
import type { AuditOutcome, PrismaClient } from '@pos/database';
import { Prisma } from '@pos/database';

export interface AuditEntry {
  action: string;
  outcome: AuditOutcome;
  actorId?: string | null;
  entityType?: string;
  entityId?: string;
  /** Short, non-sensitive context. Never passwords, tokens or secrets. */
  details?: Record<string, string | number | boolean | null>;
  requestId?: string;
}

/**
 * Records an audit event. Auditing must never break the operation it describes, so a failure to write
 * is logged and swallowed. Inside a transaction, pass the transaction client so the event commits or
 * rolls back with the change it records.
 */
export async function recordAudit(db: PrismaClient | Prisma.TransactionClient, logger: Logger, entry: AuditEntry): Promise<void> {
  try {
    await db.auditLog.create({
      data: {
        action: entry.action,
        outcome: entry.outcome,
        actorId: entry.actorId ?? null,
        entityType: entry.entityType ?? null,
        entityId: entry.entityId ?? null,
        details: entry.details ?? Prisma.JsonNull,
        requestId: entry.requestId ?? null,
      },
    });
  } catch (error) {
    logger.error({ err: error, action: entry.action }, 'Could not write audit event');
  }
}
