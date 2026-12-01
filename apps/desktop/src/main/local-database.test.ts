import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { databaseFile, databaseUrlFor, legacyMysqlRecords } from './local-database.js';

const desktop = join(__dirname, '..', '..');

describe('the installed app\'s database', () => {
  it('is one SQLite file per edition in the edition\'s own data folder, never in the installation folder', () => {
    const data = 'C:\\Users\\Shop Owner\\AppData\\Roaming\\MartStock';
    expect(databaseFile(data, 'supermarket')).toBe(join(data, 'database', 'supermarket.db'));
    expect(databaseFile('D:\\x', 'drug_store')).toMatch(/drug-store\.db$/);
    expect(databaseFile('D:\\x', 'agro_chemicals')).toMatch(/agro-chemicals\.db$/);
    // Given to the local API as a file: URL; a user name with a space is fine.
    expect(databaseUrlFor(join(data, 'database', 'supermarket.db'))).toBe('file:C:/Users/Shop Owner/AppData/Roaming/MartStock/database/supermarket.db');
  });

  it('never starts empty records over records kept by the earlier MySQL version', () => {
    const data = mkdtempSync(join(tmpdir(), 'pos-legacy-'));
    expect(legacyMysqlRecords(data, 'supermarket')).toBeNull();
    // The MySQL version's folder: database\data and state.json.
    mkdirSync(join(data, 'database', 'data'), { recursive: true });
    writeFileSync(join(data, 'database', 'state.json'), '{}');
    expect(legacyMysqlRecords(data, 'supermarket')).toBe(join(data, 'database', 'data'));
    // Once they have been brought across (the SQLite file exists), the app opens normally.
    writeFileSync(join(data, 'database', 'supermarket.db'), '');
    expect(legacyMysqlRecords(data, 'supermarket')).toBeNull();
  });

  it('refuses a data folder on a network share, and never blocks a shop when the drive type is unknown', async () => {
    const { onNetworkDrive, windowsDriveType } = await import('./local-database.js');
    // Folder redirection to a server: a UNC path.
    expect(await onNetworkDrive('\\\\fileserver\\profiles\\owner\\AppData\\Roaming\\MartStock\\database\\supermarket.db', async () => 'Fixed')).toBe(true);
    // A mapped network drive.
    expect(await onNetworkDrive('Z:\\AppData\\MartStock\\database\\supermarket.db', async () => 'Network')).toBe(true);
    // This computer's own disk, a USB disk, or a drive Windows could not describe.
    expect(await onNetworkDrive('C:\\Users\\Owner\\AppData\\Roaming\\MartStock\\database\\supermarket.db', async () => 'Fixed')).toBe(false);
    expect(await onNetworkDrive('E:\\data\\supermarket.db', async () => 'Removable')).toBe(false);
    expect(await onNetworkDrive('C:\\x.db', async () => null)).toBe(false);
    // The real probe, on this computer's system drive.
    if (process.platform === 'win32') expect(await windowsDriveType('C:\\')).toBe('Fixed');
    const main = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    expect(main).toMatch(/if \(await onNetworkDrive\(file\)\) \{/);
  }, 20_000);

  it('ships no database server: the installer carries the API, its Prisma engine and the migrations only', () => {
    const config = readFileSync(join(desktop, 'electron-builder.config.cjs'), 'utf8');
    expect(config).not.toMatch(/build\/mysql/);
    expect(config).toMatch(/packages\/database\/prisma\/migrations/);
    const pack = readFileSync(join(desktop, 'scripts', 'package.mjs'), 'utf8');
    expect(pack).not.toMatch(/prepare-mysql/);
    const main = readFileSync(join(__dirname, 'index.ts'), 'utf8');
    expect(main).toMatch(/DATABASE_URL: databaseUrlFor\(file\), AUTO_MIGRATE: '1'/);
    expect(main).not.toMatch(/embedded-mysql|MYSQL_BIN_DIR/);
  });
});
