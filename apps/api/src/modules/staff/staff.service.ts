import type { Logger } from 'pino';
import type { PrismaClient, User } from '@pos/database';
import type { StaffAccountDto } from '@pos/shared-types';
import { AppError, conflict, validationError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import type { AuthenticatedOwner } from '../auth/auth.service.js';
import { hashPassword } from '../auth/password.js';
import type { CreateStaffInput, UpdateStaffInput } from '../auth/auth.schemas.js';

/**
 * Staff accounts, managed by the owner: the owner's own account and the attendants'. The owner creates an attendant
 * with a first password the attendant must change at the first sign-in, can rename one, disable or enable it, and
 * set a new password when one is forgotten. Accounts are never deleted: their sales and audit entries keep pointing
 * at them. Disabling an account or setting its password ends its sessions straight away.
 */
interface StaffServiceOptions {
  database: () => Promise<PrismaClient>;
  logger: Logger;
  now?: () => Date;
}

export function toStaffDto(user: User): StaffAccountDto {
  return {
    id: user.id, username: user.username, displayName: user.displayName,
    role: user.role === 'OWNER' ? 'owner' : 'attendant', status: user.status === 'ACTIVE' ? 'active' : 'disabled',
    mustChangePassword: user.mustChangePassword, lastLoginAt: user.lastLoginAt?.toISOString() ?? null, createdAt: user.createdAt.toISOString(),
  };
}

const notFound = () => new AppError(404, 'STAFF_NOT_FOUND', 'This staff account was not found.');

export class StaffService {
  private readonly now: () => Date;

  constructor(private readonly options: StaffServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /** The owner first, then the attendants by name. */
  async list(): Promise<StaffAccountDto[]> {
    const db = await this.options.database();
    const users = await db.user.findMany({ orderBy: [{ role: 'asc' }, { displayName: 'asc' }] });
    return users.sort((a, b) => (a.role === b.role ? 0 : a.role === 'OWNER' ? -1 : 1)).map(toStaffDto);
  }

  async create(input: CreateStaffInput, actor: AuthenticatedOwner, requestId?: string): Promise<StaffAccountDto> {
    const db = await this.options.database();
    if (await db.user.findUnique({ where: { username: input.username }, select: { id: true } })) {
      throw conflict('USERNAME_TAKEN', 'This username is already used. Choose another.');
    }
    let user: User;
    try {
      user = await db.user.create({ data: { username: input.username, displayName: input.displayName, passwordHash: await hashPassword(input.password), role: 'ATTENDANT', mustChangePassword: true } });
    } catch (error) {
      if ((error as { code?: string }).code === 'P2002') throw conflict('USERNAME_TAKEN', 'This username is already used. Choose another.');
      throw error;
    }
    await recordAudit(db, this.options.logger, { action: 'staff.create', outcome: 'SUCCESS', actorId: actor.owner.id, entityType: 'user', entityId: user.id, details: { role: 'attendant' }, ...(requestId ? { requestId } : {}) });
    return toStaffDto(user);
  }

  async update(id: string, input: UpdateStaffInput, actor: AuthenticatedOwner, requestId?: string): Promise<StaffAccountDto> {
    const db = await this.options.database();
    const user = await db.user.findUnique({ where: { id } });
    if (!user) throw notFound();
    if (input.status === 'disabled' && user.role === 'OWNER') throw validationError([{ path: 'body.status', message: 'The owner account cannot be disabled.' }]);
    const now = this.now();
    const updated = await db.user.update({
      where: { id },
      data: { ...(input.displayName !== undefined ? { displayName: input.displayName } : {}), ...(input.status !== undefined ? { status: input.status === 'active' ? 'ACTIVE' : 'DISABLED' } : {}) },
    });
    if (input.status === 'disabled') await db.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now, revokeReason: 'account-disabled' } });
    await recordAudit(db, this.options.logger, {
      action: input.status === 'disabled' ? 'staff.disable' : input.status === 'active' && user.status !== 'ACTIVE' ? 'staff.enable' : 'staff.update',
      outcome: 'SUCCESS', actorId: actor.owner.id, entityType: 'user', entityId: id, ...(requestId ? { requestId } : {}),
    });
    return toStaffDto(updated);
  }

  /**
   * A new password for an attendant who forgot theirs. The attendant must change it at the next sign-in; their open
   * sessions end. The owner changes their own password with "Change password" instead (it asks for the current one).
   */
  async resetPassword(id: string, password: string, actor: AuthenticatedOwner, requestId?: string): Promise<StaffAccountDto> {
    const db = await this.options.database();
    const user = await db.user.findUnique({ where: { id } });
    if (!user) throw notFound();
    if (user.role === 'OWNER') throw validationError([{ path: 'body.password', message: 'Change the owner\'s password with "Change password", which asks for the current one.' }]);
    if (password.toLowerCase() === user.username) throw validationError([{ path: 'body.password', message: 'The password must be different from the username.' }]);
    const now = this.now();
    const updated = await db.user.update({ where: { id }, data: { passwordHash: await hashPassword(password), passwordChangedAt: now, mustChangePassword: true, failedLoginCount: 0, lockedUntil: null } });
    await db.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: now, revokeReason: 'password-reset' } });
    await recordAudit(db, this.options.logger, { action: 'staff.password-reset', outcome: 'SUCCESS', actorId: actor.owner.id, entityType: 'user', entityId: id, ...(requestId ? { requestId } : {}) });
    return toStaffDto(updated);
  }
}
