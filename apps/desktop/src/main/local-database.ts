import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { BusinessEditionSetting } from '@pos/shared-types';
import { INSTALLED_EDITIONS } from './editions.js';

/**
 * Where the installed app keeps its database: one SQLite file per edition, in the edition's own data folder
 * (%APPDATA%\MedStock\database\drug-store.db, \AgroStock\database\agro-chemicals.db, \MartStock\database\supermarket.db).
 * Never in the installation folder, so updates and reinstalls never touch it. No database server is involved.
 */
export const databaseFolder = (userData: string) => join(userData, 'database');
export const databaseFile = (userData: string, edition: BusinessEditionSetting) => join(databaseFolder(userData), INSTALLED_EDITIONS[edition].databaseFile);

/** The file: URL the local API is given (forward slashes; spaces are fine). */
export const databaseUrlFor = (file: string) => `file:${file.split('\\').join('/')}`;

/**
 * Records kept by an earlier version of the app, which ran its own MySQL server in the same folder (database\data,
 * with state.json beside it). They are never deleted or changed. If there is no SQLite file yet, the app does not
 * start a new, empty set of records over them: the owner is told to have them brought across first (the
 * MySQL-to-SQLite migration tool, docs/DATABASE.md), so a shop never ends up with its records in two places.
 */
export function legacyMysqlRecords(userData: string, edition: BusinessEditionSetting): string | null {
  const folder = databaseFolder(userData);
  if (existsSync(databaseFile(userData, edition))) return null;
  return existsSync(join(folder, 'data')) && existsSync(join(folder, 'state.json')) ? join(folder, 'data') : null;
}
