import type { BusinessEdition, BusinessEditionSetting } from '@pos/shared-types';
import { editionSettingSchema } from '@pos/shared-validation';

/**
 * Everything the installed app needs to know per edition, in one table: its id, the name used for its data
 * folder (%APPDATA%\<appName>), its window title and its SQLite database file (kept in <data folder>\database). Adding an edition means adding a row here;
 * nothing elsewhere in main chooses between editions with a two-way test.
 */
export const INSTALLED_EDITIONS: Record<BusinessEditionSetting, { id: BusinessEdition; appName: string; title: string; databaseFile: string }> = {
  drug_store: { id: 'drug-store', appName: 'MedStock', title: 'MedStock | Drug Store', databaseFile: 'drug-store.db' },
  agro_chemicals: { id: 'agro-chemicals', appName: 'AgroStock', title: 'AgroStock | Agro-Chemicals', databaseFile: 'agro-chemicals.db' },
  supermarket: { id: 'supermarket', appName: 'MartStock', title: 'MartStock | Supermarket', databaseFile: 'supermarket.db' },
};

/** Window titles by edition id; the renderer shows the same names. */
export const WINDOW_TITLES = Object.fromEntries(Object.values(INSTALLED_EDITIONS).map((entry) => [entry.id, entry.title])) as Record<BusinessEdition, string>;

/**
 * The edition written into an installed app's package.json. An installer always writes a valid one; anything
 * else (a hand-edited or damaged file) falls back to the Drug Store edition, as before.
 */
export function packagedEdition(value: unknown): BusinessEditionSetting {
  const parsed = editionSettingSchema.safeParse(value);
  return parsed.success ? parsed.data : 'drug_store';
}
