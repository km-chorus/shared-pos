import { describe, expect, it } from 'vitest';
import type { ShopSettingsDto } from '@pos/shared-types';
import { DEFAULT_SETTINGS, type Settings } from './settings.js';
import { fromServer, toServer } from './settingsSync.js';

const local: Settings = {
  ...DEFAULT_SETTINGS,
  business: { ...DEFAULT_SETTINGS.business, name: 'Local Name', address: 'Old Road', phone: '024 000 0000', dateFormat: 'yyyy-MM-dd' },
  receipt: { ...DEFAULT_SETTINGS.receipt, footer: 'Local footer', paperWidth: '58mm' },
};

const dto = (app: ShopSettingsDto['app'], days = [7, 30, 60, 90]): ShopSettingsDto => ({
  business: { name: 'Database Name', address: '1 Ring Road', phone: '030 222 3333', email: '', gpsAddress: '', logoDataUrl: null },
  app, expiryWarningDays: days, updatedAt: '2026-11-19T00:00:00.000Z',
});

describe('settings kept in the database', () => {
  it('sends every section, with business details trimmed', () => {
    const body = toServer({ ...local, business: { ...local.business, name: '  Shop  ', gpsAddress: 'ga-123-4567' } });
    expect(body.business).toMatchObject({ name: 'Shop', gpsAddress: 'GA-123-4567' });
    expect(Object.keys(body.app).sort()).toEqual(['backup', 'display', 'inventory', 'receipt', 'sales']);
    expect(body.app.display).toEqual({ dateFormat: 'yyyy-MM-dd', timeFormat: local.business.timeFormat });
  });

  it('takes business details from the database and keeps this computer’s sections until the database has them', () => {
    const merged = fromServer(dto(null), local);
    expect(merged.business).toMatchObject({ name: 'Database Name', address: '1 Ring Road', dateFormat: 'yyyy-MM-dd' });
    expect(merged.receipt).toMatchObject({ footer: 'Local footer', paperWidth: '58mm' });
  });

  it('uses the database’s sections once saved there, and its expiry warnings always', () => {
    const app = toServer(local).app as NonNullable<ShopSettingsDto['app']>;
    const fromDb = { ...app, receipt: { ...app.receipt, footer: 'From the database' }, display: { dateFormat: 'dd/MM/yyyy' as const, timeFormat: '12h' as const } };
    const merged = fromServer(dto(fromDb, [5, 20, 45, 90]), local);
    expect(merged.receipt.footer).toBe('From the database');
    expect(merged.business).toMatchObject({ dateFormat: 'dd/MM/yyyy', timeFormat: '12h' });
    expect(merged.inventory.expiryWarningDays).toEqual({ critical: 5, first: 20, second: 45, third: 90 });
  });

  it('round-trips: what is sent comes back unchanged', () => {
    const body = toServer(local);
    const back = fromServer({ ...dto(body.app as never), business: body.business as ShopSettingsDto['business'] }, DEFAULT_SETTINGS);
    expect(toServer(back)).toEqual(body);
  });
});
