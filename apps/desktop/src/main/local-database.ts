import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, parse } from 'node:path';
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

/** Asks Windows what kind of drive a letter is ("Fixed", "Removable", "Network", …); null when it cannot tell. */
export type DriveTypeProbe = (driveRoot: string) => Promise<string | null>;

/**
 * .NET's DriveInfo, through PowerShell: its answer is the drive type's fixed English name on every Windows
 * language (fsutil's text is translated). Needs no administrator rights. Five seconds at most.
 */
export const windowsDriveType: DriveTypeProbe = (driveRoot) => new Promise((resolve) => {
  const letter = /^[A-Za-z]:/.exec(driveRoot)?.[0];
  if (!letter || process.platform !== 'win32') return resolve(null);
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[System.IO.DriveInfo]::new('${letter}\\').DriveType`], { timeout: 5000, windowsHide: true }, (error, stdout) => {
    resolve(error ? null : stdout.trim() || null);
  });
});

/**
 * Whether the database would sit on a network share (a UNC path such as \\server\share, or a mapped network drive).
 * SQLite needs the file on this computer's own disk: over a network share its locking is not reliable, and the
 * file can be damaged. If the drive type cannot be found out, the answer is "not on a network" (the app starts as
 * before): this check must never stop a shop for nothing.
 */
export async function onNetworkDrive(file: string, probe: DriveTypeProbe = windowsDriveType): Promise<boolean> {
  if (/^(\\\\|\/\/)/.test(file)) return true;
  const root = parse(file).root;
  return (await probe(root)) === 'Network';
}
