// Installer configuration. One installer per edition, all with the Chorvex POS mark and logo:
//   POS_EDITION=drug_store      -> "MedStock Drug Store Setup <version>.exe"
//   POS_EDITION=agro_chemicals  -> "AgroStock Agro-Chemicals Setup <version>.exe"
//   POS_EDITION=supermarket     -> "MartStock Supermarket Setup <version>.exe"
// Run through scripts/package.mjs, which builds and prepares everything first.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

// An unknown POS_EDITION stops the build rather than quietly building another edition.
const edition = process.env.POS_EDITION ?? 'drug_store';
const EDITIONS = {
  drug_store: { appId: 'gh.localbusiness.medstock', productName: 'MedStock Drug Store', shortName: 'MedStock' },
  agro_chemicals: { appId: 'gh.localbusiness.agrostock', productName: 'AgroStock Agro-Chemicals', shortName: 'AgroStock' },
  supermarket: { appId: 'gh.localbusiness.martstock', productName: 'MartStock Supermarket', shortName: 'MartStock' },
};
const chosen = EDITIONS[edition];
if (!chosen) throw new Error(`Unknown POS_EDITION "${edition}". Use one of: ${Object.keys(EDITIONS).join(', ')}.`);
const electronVersion = JSON.parse(readFileSync(join(__dirname, '../../node_modules/electron/package.json'), 'utf8')).version;

// The Google OAuth client for Drive backups comes from the build computer's environment, never from source.
const pos = { edition };
if (process.env.GOOGLE_OAUTH_CLIENT_ID) pos.googleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
if (process.env.GOOGLE_OAUTH_CLIENT_SECRET) pos.googleClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: chosen.appId,
  productName: chosen.productName,
  copyright: `© ${new Date().getFullYear()} Chorvex POS`,
  electronVersion,
  extraMetadata: { pos },
  // POS_RELEASE_DIR: build somewhere else (for example while a copy in release/ is open and its files are locked).
  directories: { output: process.env.POS_RELEASE_DIR || `release/${edition}`, buildResources: 'build' },
  files: ['out/**/*', 'package.json'],
  // Copies the API's Prisma client into the packed app and stops the build if it is missing.
  afterPack: './scripts/after-pack.cjs',
  extraResources: [
    // The local API. Its Prisma client (node_modules) is copied by scripts/after-pack.cjs: electron-builder leaves
    // node_modules out of extraResources.
    { from: '../api/bundle', to: 'api', filter: ['**/*'] },
    // The database updates the local API applies to the shop's SQLite file at start-up.
    { from: '../../packages/database/prisma/migrations', to: 'migrations', filter: ['**/*'] },
  ],
  asar: true,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    // The Chorvex POS mark, the same for every edition (scripts/make-brand.cjs).
    icon: 'build/icon-chorvex.png',
  },
  nsis: {
    // A short branded installer: a Welcome page and a Finish page showing the Chorvex POS logo (build/installer-sidebar.bmp,
    // made by scripts/make-brand.cjs), Install and Finish buttons, nothing to choose. For this Windows user, no
    // administrator rights needed. Shortcuts on the desktop and Start menu.
    oneClick: false,
    perMachine: false,
    allowElevation: false,
    allowToChangeInstallationDirectory: false,
    installerSidebar: 'build/installer-sidebar.bmp',
    uninstallerSidebar: 'build/installer-sidebar.bmp',
    // build/installer.nsh: a Welcome page, and always this user only (so no 'all users or just me' page).
    include: 'build/installer.nsh',
    createDesktopShortcut: 'always',
    createStartMenuShortcut: true,
    shortcutName: chosen.shortName,
    runAfterFinish: true,
    // Uninstalling never deletes the shop's records (they stay in %APPDATA%).
    deleteAppDataOnUninstall: false,
    artifactName: '${productName} Setup ${version}.${ext}',
  },
};
