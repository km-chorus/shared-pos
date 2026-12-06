import type { Logger } from 'pino';
import type { AuthState, OwnerProfile } from '@pos/shared-types';
import type { PrismaClient, User } from '@pos/database';
import { conflict, tooManyRequests, unauthenticated, validationError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import type { ChangePasswordInput, LoginInput, SetupOwnerInput } from './auth.schemas.js';
import * as repository from './auth.repository.js';
import { hashPassword, needsRehash, verifyPassword } from './password.js';
import { hashSessionToken, newSessionToken } from './session-token.js';

/** After this many wrong passwords in a row, the account is locked for LOCK_MINUTES. */
export const MAX_FAILED_LOGINS = 5;
export const LOCK_MINUTES = 15;
/** lastSeenAt is written at most this often, so every request does not cause a database write. */
const TOUCH_INTERVAL_MS = 60_000;

const INVALID_CREDENTIALS = 'The username or password is incorrect.';

export interface IssuedSession {
  token: string;
  expiresAt: string;
}

export interface AuthenticatedOwner {
  owner: OwnerProfile;
  sessionId: string;
}

interface AuthServiceOptions {
  database: () => Promise<PrismaClient>;
  logger: Logger;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  now?: () => Date;
}

export function toOwnerProfile(user: User): OwnerProfile {
  return {
    id: user.id, username: user.username, displayName: user.displayName, lastLoginAt: user.lastLoginAt?.toISOString() ?? null,
    role: user.role === 'OWNER' ? 'owner' : 'attendant', mustChangePassword: user.mustChangePassword,
  };
}

/**
 * Authentication for the owner and the attendants: one-time owner setup, sign-in with lock-out, changing one's own
 * password, and sessions that end by idle timeout, absolute expiry, log out, restart, or the owner disabling the
 * account or resetting its password. All failures to sign in give the same message, whether
 * the username exists or not, and take about as long.
 */
export class AuthService {
  private dummyHash: Promise<string> | null = null;
  private readonly now: () => Date;

  constructor(private readonly options: AuthServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  async getState(token: string | null): Promise<AuthState> {
    const db = await this.options.database();
    const exists = await repository.ownerExists(db);
    const session = token ? await this.verifySession(token).catch(() => null) : null;
    return { ownerExists: exists, owner: session?.owner ?? null };
  }

  /**
   * Creates the owner account, once. Refused when an owner exists; the unique owner slot in the
   * database also refuses a second owner if two setups race. Signs the new owner in.
   */
  async setupOwner(input: SetupOwnerInput, requestId?: string): Promise<{ owner: OwnerProfile; session: IssuedSession }> {
    const db = await this.options.database();
    if (await repository.ownerExists(db)) {
      await recordAudit(db, this.options.logger, { action: 'auth.setup', outcome: 'FAILURE', details: { reason: 'owner-exists' }, ...(requestId ? { requestId } : {}) });
      throw conflict('SETUP_ALREADY_COMPLETED', 'The owner account has already been set up. Sign in instead.');
    }
    const passwordHash = await hashPassword(input.password);
    let user: User;
    try {
      user = await repository.createOwner(db, { username: input.username, displayName: input.displayName, passwordHash });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw conflict('SETUP_ALREADY_COMPLETED', 'The owner account has already been set up. Sign in instead.');
      throw error;
    }
    await recordAudit(db, this.options.logger, { action: 'auth.setup', outcome: 'SUCCESS', actorId: user.id, entityType: 'user', entityId: user.id, ...(requestId ? { requestId } : {}) });
    this.options.logger.info({ userId: user.id }, 'Owner account created');
    const signedIn = await repository.recordSuccessfulLogin(db, user.id, this.now());
    return { owner: toOwnerProfile(signedIn), session: await this.issueSession(db, user.id) };
  }

  async login(input: LoginInput, requestId?: string): Promise<{ owner: OwnerProfile; session: IssuedSession }> {
    const db = await this.options.database();
    const now = this.now();
    const audit = (outcome: 'SUCCESS' | 'FAILURE', userId: string | null, reason?: string) =>
      recordAudit(db, this.options.logger, {
        action: 'auth.login', outcome, actorId: userId, ...(reason ? { details: { reason } } : {}), ...(requestId ? { requestId } : {}),
      });

    const user = await repository.findUserByUsername(db, input.username);
    if (!user || user.status !== 'ACTIVE') {
      // Spend the same time as a real check, so response time does not reveal whether the username exists.
      await verifyPassword(input.password, await this.getDummyHash());
      await audit('FAILURE', null, user ? 'account-disabled' : 'unknown-user');
      this.options.logger.warn({ requestId }, 'Sign-in failed');
      throw unauthenticated(INVALID_CREDENTIALS);
    }

    if (user.lockedUntil && user.lockedUntil > now) {
      await audit('FAILURE', user.id, 'locked');
      throw tooManyRequests(`Too many failed sign-in attempts. Try again in ${Math.ceil((user.lockedUntil.getTime() - now.getTime()) / 60_000)} minutes.`);
    }

    if (!(await verifyPassword(input.password, user.passwordHash))) {
      const failures = user.failedLoginCount + 1;
      const lock = failures >= MAX_FAILED_LOGINS;
      await repository.recordFailedLogin(db, user.id, {
        failedLoginCount: lock ? 0 : failures,
        lockedUntil: lock ? new Date(now.getTime() + LOCK_MINUTES * 60_000) : null,
      });
      await audit('FAILURE', user.id, lock ? 'wrong-password-locked' : 'wrong-password');
      this.options.logger.warn({ requestId, locked: lock }, 'Sign-in failed');
      if (lock) throw tooManyRequests(`Too many failed sign-in attempts. Try again in ${LOCK_MINUTES} minutes.`);
      throw unauthenticated(INVALID_CREDENTIALS);
    }

    // Upgrade an old hash now that the password is known to be right.
    const upgraded = needsRehash(user.passwordHash) ? await hashPassword(input.password) : undefined;
    const signedIn = await repository.recordSuccessfulLogin(db, user.id, now, upgraded);
    await audit('SUCCESS', user.id);
    this.options.logger.info({ requestId, userId: user.id, role: signedIn.role }, 'Signed in');
    return { owner: toOwnerProfile(signedIn), session: await this.issueSession(db, user.id) };
  }

  /** Checks a presented token. Throws UNAUTHENTICATED for anything not a live session of an active account. */
  async verifySession(token: string): Promise<AuthenticatedOwner> {
    const db = await this.options.database();
    const now = this.now();
    const session = await repository.findSessionByTokenHash(db, hashSessionToken(token));
    if (!session || session.revokedAt) throw unauthenticated();
    const idleLimit = new Date(session.lastSeenAt.getTime() + this.options.sessionIdleMinutes * 60_000);
    if (session.expiresAt <= now || idleLimit <= now) {
      await repository.revokeSession(db, session.id, now, session.expiresAt <= now ? 'expired' : 'idle');
      throw unauthenticated('Your session has ended. Sign in again.');
    }
    if (session.user.status !== 'ACTIVE') throw unauthenticated();
    if (now.getTime() - session.lastSeenAt.getTime() >= TOUCH_INTERVAL_MS) await repository.touchSession(db, session.id, now);
    return { owner: toOwnerProfile(session.user), sessionId: session.id };
  }

  /**
   * The signed-in account changes its own password (an attendant must, after the owner chose it). The current
   * password is checked; the account's other sessions end, this one stays signed in.
   */
  async changePassword(authenticated: AuthenticatedOwner, input: ChangePasswordInput, requestId?: string): Promise<OwnerProfile> {
    const db = await this.options.database();
    const user = await db.user.findUniqueOrThrow({ where: { id: authenticated.owner.id } });
    if (!(await verifyPassword(input.currentPassword, user.passwordHash))) {
      await recordAudit(db, this.options.logger, { action: 'auth.password-change', outcome: 'FAILURE', actorId: user.id, details: { reason: 'wrong-password' }, ...(requestId ? { requestId } : {}) });
      throw validationError([{ path: 'body.currentPassword', message: 'The current password is not right.' }]);
    }
    if (input.newPassword.toLowerCase() === user.username) throw validationError([{ path: 'body.newPassword', message: 'The password must be different from the username.' }]);
    const now = this.now();
    const updated = await db.user.update({ where: { id: user.id }, data: { passwordHash: await hashPassword(input.newPassword), passwordChangedAt: now, mustChangePassword: false } });
    await db.session.updateMany({ where: { userId: user.id, revokedAt: null, NOT: { id: authenticated.sessionId } }, data: { revokedAt: now, revokeReason: 'password-changed' } });
    await recordAudit(db, this.options.logger, { action: 'auth.password-change', outcome: 'SUCCESS', actorId: user.id, entityType: 'user', entityId: user.id, ...(requestId ? { requestId } : {}) });
    return toOwnerProfile(updated);
  }

  async logout(authenticated: AuthenticatedOwner, requestId?: string): Promise<void> {
    const db = await this.options.database();
    await repository.revokeSession(db, authenticated.sessionId, this.now(), 'logout');
    await recordAudit(db, this.options.logger, { action: 'auth.logout', outcome: 'SUCCESS', actorId: authenticated.owner.id, ...(requestId ? { requestId } : {}) });
  }

  /** Ends all open sessions. Run at start-up: tokens held by the previous run are gone with it. */
  async revokeAll(reason: string): Promise<number> {
    const db = await this.options.database();
    return (await repository.revokeAllSessions(db, this.now(), reason)).count;
  }

  private async issueSession(db: PrismaClient, userId: string): Promise<IssuedSession> {
    const now = this.now();
    const token = newSessionToken();
    const expiresAt = new Date(now.getTime() + this.options.sessionMaxHours * 3_600_000);
    await repository.createSession(db, { userId, tokenHash: hashSessionToken(token), createdAt: now, expiresAt });
    return { token, expiresAt: expiresAt.toISOString() };
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= hashPassword('not-a-real-password-used-for-timing');
    return this.dummyHash;
  }
}
