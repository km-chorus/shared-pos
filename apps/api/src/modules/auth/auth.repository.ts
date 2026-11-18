import type { PrismaClient, Session, User } from '@pos/database';

/** Data access for owner accounts and sessions. No business rules here; the service decides. */

export const OWNER_SLOT = 'owner';

export function ownerExists(db: PrismaClient): Promise<boolean> {
  return db.user.count({ where: { ownerSlot: OWNER_SLOT } }).then((count) => count > 0);
}

export function findUserByUsername(db: PrismaClient, username: string): Promise<User | null> {
  return db.user.findUnique({ where: { username } });
}

export function createOwner(db: PrismaClient, data: { username: string; displayName: string; passwordHash: string }): Promise<User> {
  return db.user.create({ data: { ...data, role: 'OWNER', ownerSlot: OWNER_SLOT } });
}

export function recordFailedLogin(db: PrismaClient, userId: string, update: { failedLoginCount: number; lockedUntil: Date | null }): Promise<User> {
  return db.user.update({ where: { id: userId }, data: update });
}

export function recordSuccessfulLogin(db: PrismaClient, userId: string, at: Date, passwordHash?: string): Promise<User> {
  return db.user.update({
    where: { id: userId },
    data: { failedLoginCount: 0, lockedUntil: null, lastLoginAt: at, ...(passwordHash ? { passwordHash } : {}) },
  });
}

export function createSession(db: PrismaClient, data: { userId: string; tokenHash: string; createdAt: Date; expiresAt: Date }): Promise<Session> {
  return db.session.create({ data: { ...data, lastSeenAt: data.createdAt } });
}

export function findSessionByTokenHash(db: PrismaClient, tokenHash: string): Promise<(Session & { user: User }) | null> {
  return db.session.findUnique({ where: { tokenHash }, include: { user: true } });
}

export function touchSession(db: PrismaClient, sessionId: string, at: Date): Promise<unknown> {
  return db.session.update({ where: { id: sessionId }, data: { lastSeenAt: at } });
}

export function revokeSession(db: PrismaClient, sessionId: string, at: Date, reason: string): Promise<unknown> {
  return db.session.updateMany({ where: { id: sessionId, revokedAt: null }, data: { revokedAt: at, revokeReason: reason } });
}

/** Ends every open session, for example when the app starts (tokens from the last run are gone). */
export function revokeAllSessions(db: PrismaClient, at: Date, reason: string): Promise<{ count: number }> {
  return db.session.updateMany({ where: { revokedAt: null }, data: { revokedAt: at, revokeReason: reason } });
}
