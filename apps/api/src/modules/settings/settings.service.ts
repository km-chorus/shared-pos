import type { Logger } from 'pino';
import { Prisma, type PrismaClient } from '@pos/database';
import type { ShopSettingsDto } from '@pos/shared-types';
import { AppError } from '../../http/errors.js';
import { recordAudit } from '../audit/audit.js';
import { normaliseWarningDays } from '../batches/expiry.js';
import { appPreferencesSchema, type SaveSettingsInput } from './settings.schemas.js';

interface Actor { actorId: string; requestId?: string | undefined }

/**
 * The shop's settings, kept in the database so they travel with every backup and survive a reinstall or a
 * new computer. Business details live in business_settings' columns; the other sections in its preferences
 * (next to the expiry warning days, which the batch service reads).
 */
export class SettingsService {
  constructor(private readonly options: { database: () => Promise<PrismaClient>; logger: Logger }) {}

  private async row(db: PrismaClient | Prisma.TransactionClient) {
    const row = await db.businessSettings.findUnique({ where: { id: 1 } });
    if (!row) throw new AppError(409, 'SETTINGS_MISSING', 'Business settings are not set up yet.');
    return row;
  }

  private toDto(row: Awaited<ReturnType<SettingsService['row']>>): ShopSettingsDto {
    const preferences = (row.preferences ?? {}) as Record<string, unknown>;
    // Preferences saved by an older version, or damaged, are reported as "none saved"; the page uses its defaults.
    const app = appPreferencesSchema.safeParse(preferences.app);
    return {
      business: { name: row.businessName, address: row.address ?? '', phone: row.phone ?? '', email: row.email ?? '', gpsAddress: row.gpsAddress ?? '', logoDataUrl: row.logoDataUrl },
      app: app.success ? app.data : null,
      expiryWarningDays: normaliseWarningDays(preferences.expiryWarningDays),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async get(): Promise<ShopSettingsDto> {
    return this.toDto(await this.row(await this.options.database()));
  }

  async save(input: SaveSettingsInput, actor: Actor): Promise<ShopSettingsDto> {
    const db = await this.options.database();
    return db.$transaction(async (tx) => {
      const current = await this.row(tx);
      const days = input.app.inventory.expiryWarningDays;
      const preferences = { ...((current.preferences ?? {}) as Record<string, unknown>), app: input.app, expiryWarningDays: [days.critical, days.first, days.second, days.third] };
      const blank = (value: string) => (value === '' ? null : value);
      const row = await tx.businessSettings.update({
        where: { id: 1 },
        data: {
          businessName: input.business.name, address: blank(input.business.address), phone: blank(input.business.phone), email: blank(input.business.email),
          gpsAddress: blank(input.business.gpsAddress), logoDataUrl: input.business.logoDataUrl, preferences: preferences as Prisma.InputJsonValue,
        },
      });
      await recordAudit(tx, this.options.logger, {
        action: 'settings.update', outcome: 'SUCCESS', actorId: actor.actorId, entityType: 'settings', entityId: 'shop',
        details: { logo: input.business.logoDataUrl !== null }, ...(actor.requestId ? { requestId: actor.requestId } : {}),
      });
      return this.toDto(row);
    });
  }
}
