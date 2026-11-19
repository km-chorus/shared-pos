import type { ShopSettingsDto } from '@pos/shared-types';
import { daysToWindows } from '../lib/stockRules.js';
import { restoreSettings, SETTINGS_REVISION, type Settings } from './settings.js';

/**
 * Settings as the database keeps them (GET/PUT /api/v1/settings) and back. The database is the record:
 * it is part of every backup and survives a reinstall or a new computer. This computer keeps a copy only to
 * show the right values at once while the database answers.
 */

export type ServerSettingsBody = { business: Record<string, unknown>; app: Record<string, unknown> };

export function toServer(settings: Settings): ServerSettingsBody {
  const { business, receipt, sales, inventory, backup } = settings;
  return {
    business: {
      name: business.name.trim(), address: business.address.trim(), phone: business.phone.trim(), email: business.email.trim(),
      gpsAddress: business.gpsAddress.trim().toUpperCase(), logoDataUrl: business.logoDataUrl,
    },
    app: { display: { dateFormat: business.dateFormat, timeFormat: business.timeFormat }, receipt, sales, inventory, backup },
  };
}

/**
 * The database's settings over this computer's copy. Business details always come from the database. The
 * other sections come from it once saved there; until then (a database from before settings moved) this
 * computer's copy is kept. The expiry warning periods always follow the database (the batch service uses them).
 */
export function fromServer(dto: ShopSettingsDto, local: Settings): Settings {
  const app = dto.app;
  const merged = restoreSettings({
    revision: SETTINGS_REVISION,
    business: {
      ...local.business, ...dto.business,
      ...(app ? { dateFormat: app.display.dateFormat, timeFormat: app.display.timeFormat } : {}),
    },
    receipt: app?.receipt ?? local.receipt,
    sales: app?.sales ?? local.sales,
    inventory: app?.inventory ?? local.inventory,
    backup: app?.backup ?? local.backup,
  });
  const warnings = daysToWindows(dto.expiryWarningDays);
  return warnings ? { ...merged, inventory: { ...merged.inventory, expiryWarningDays: warnings } } : merged;
}
