// Installer configuration. One installer per edition:
//   POS_EDITION=drug_store      -> "MedStock Drug Store Setup <version>.exe"
//   POS_EDITION=agro_chemicals  -> "AgroStock Agro-Chemicals Setup <version>.exe"
// Run through scripts/package.mjs, which builds and prepares everything first.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const edition = process.env.POS_EDITION === 'agro_chemicals' ? 'agro_chemicals' : 'drug_store';
const EDITIONS = {
  drug_store: { appId: 'gh.localbusiness.medstock', productName: 'MedStock Drug Store', shortName: 'MedStock' },
  agro_chemicals: { appId: 'gh.localbusiness.agrostock', productName: 'AgroStock Agro-Chemicals', shortName: 'AgroStock' },
};
const chosen = EDITIONS[edition];
const electronVersion = JSON.parse(readFileSync(join(__dirname, '../../node_modules/electron/package.json'), 'utf8')).version;

// The Google OAuth client for Drive backups comes from the build computer's environment, never from source.
const pos = { edition };
if (process.env.GOOGLE_OAUTH_CLIENT_ID) pos.googleClientId = process.env.GOOGLE_OAUTH_CLIENT_ID;
if (process.env.GOOGLE_OAUTH_CLIENT_SECRET) pos.googleClientSecret = process.env.GOOGLE_OAUTH_CLIENT_SECRET;

/** @type {import('electron-builder').Configuration} */
module.exports = {
  appId: chosen.appId,
  productName: chosen.productName,
  electronVersion,
  extraMetadata: { pos },
  directories: { output: `release/${edition}`, buildResources: 'build' },
  files: ['out/**/*', 'package.json'],
  extraResources: [
    { from: '../api/bundle', to: 'api', filter: ['**/*'] },
    { from: 'build/mysql', to: 'mysql', filter: ['**/*'] },
    { from: '../../packages/database/prisma/migrations', to: 'migrations', filter: ['**/*'] },
  ],
  asar: true,
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    // The edition's mark (scripts/make-icons.cjs).
    icon: `build/icon-${edition}.png`,
  },
  nsis: {
    // One click, for this Windows user, no administrator rights needed. Shortcuts on the desktop and Start menu.
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    createDesktopShortcut: 'always',
    createStartMenuShortcut: true,
    shortcutName: chosen.shortName,
    runAfterFinish: true,
    // Uninstalling never deletes the shop's records (they stay in %APPDATA%).
    deleteAppDataOnUninstall: false,
    artifactName: '${productName} Setup ${version}.${ext}',
  },
};
