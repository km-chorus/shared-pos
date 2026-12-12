import { app, BrowserWindow, dialog, ipcMain, protocol, safeStorage, screen, shell, utilityProcess } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import { config as loadDotenv } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseRuntimeEnvironment, type RuntimeEnvironment } from '@pos/shared-validation';
import type { BusinessEditionSetting, HealthData, NetworkStatusDto, RuntimeStatus } from '@pos/shared-types';
import { LocalApiClient } from './api-client.js';
import { createLog } from './app-log.js';
import { registerAuthIpc } from './auth-ipc.js';
import { registerProductIpc } from './product-ipc.js';
import { registerInventoryIpc } from './inventory-ipc.js';
import { registerBatchIpc } from './batch-ipc.js';
import { registerSalesIpc } from './sales-ipc.js';
import { registerReportsIpc } from './reports-ipc.js';
import { registerSettingsIpc } from './settings-ipc.js';
import { registerStaffIpc } from './staff-ipc.js';
import { registerBackupIpc } from './backup-ipc.js';
import { loadKey, type StoredKey } from './backup-key.js';
import { registerCloudIpc } from './cloud-ipc.js';
import { loadRefreshToken, oauthConfig } from './google-oauth.js';
import { isTrustedRendererUrl } from './ipc-security.js';
import { INSTALLED_EDITIONS, packagedEdition, WINDOW_TITLES } from './editions.js';
import { databaseFile, databaseFolder, databaseUrlFor, legacyMysqlRecords, onNetworkDrive } from './local-database.js';
import { freePort } from './free-port.js';
import { IMAGE_FOLDER, imageContentType, imagePath } from './product-images.js';
import { closeImageDecoder, sandboxedImageLoader } from './image-decoder.js';
import { CHORVEX_LOGO_DATA_URL } from './brand/chorvex-logo.js';

declare const __API_DEV_ENTRY__: string;
declare const __ENV_FILE__: string;
declare const __DEV_MIGRATIONS_DIR__: string;

/** How long the API gets to close its connections after being asked to stop. */
const API_SHUTDOWN_TIMEOUT_MS = 3000;
/** The API's exit codes for a failed database update and for a database newer than the app (apps/api/src/server.ts). */
const EXIT_MIGRATION_FAILED = 3;
const EXIT_DATABASE_NEWER = 4;
const EXIT_SQLITE_BROKEN = 5;
/** How long a database update may take before start-up is treated as failed. */
const API_READY_TIMEOUT_MS = 10 * 60_000;

let apiProcess: UtilityProcess | undefined;
let api: LocalApiClient | undefined;
let edition: RuntimeStatus['edition'] = 'drug-store';
let mainWindow: BrowserWindow | null = null;
let quitting = false;
/** The backup key (KEK) for this computer, held only in memory here and in the API process. */
let backupKey: StoredKey | null = null;
let keyStorage: 'windows' | 'session-only' | 'none' = 'none';
/** The Google Drive refresh token for this run, held in memory here and in the API process only. */
let driveToken: string | null = null;
let runtime: RuntimeEnvironment | null = null;

/* ---------- Installed (packaged) app ---------- */

/** Written into the packaged app's package.json at build time (electron-builder.config.cjs). */
interface PackagedConfig {
  edition: BusinessEditionSetting;
  googleClientId?: string;
  googleClientSecret?: string;
}

function readPackagedConfig(): PackagedConfig | null {
  // During development the app uses .env (its own database file), unless the installed set-up is asked for.
  if (!app.isPackaged && process.env.POS_INSTALLED_MODE !== '1') return null;
  try {
    const manifest = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as { pos?: Partial<PackagedConfig> };
    const pos = manifest.pos ?? {};
    return { ...pos, edition: packagedEdition(pos.edition ?? process.env.BUSINESS_EDITION) } as PackagedConfig;
  } catch {
    return { edition: 'drug_store' };
  }
}

const packaged = readPackagedConfig();

/*
 * Product photos are shown through pos-image://img/<sha256>.jpg, served by main from the photo folder only.
 * Registered before the app is ready, as Electron requires for a standard, secure scheme.
 */
protocol.registerSchemesAsPrivileged([{ scheme: 'pos-image', privileges: { standard: true, secure: true } }]);
const imageFolder = () => join(app.getPath('userData'), IMAGE_FOLDER);

function registerImageProtocol(): void {
  protocol.handle('pos-image', async (request) => {
    const url = new URL(request.url);
    const path = url.host === 'img' ? imagePath(imageFolder(), decodeURIComponent(url.pathname.slice(1))) : null;
    if (!path) return new Response('Not found', { status: 404 });
    try {
      const data = await readFile(path);
      // Names are the picture's SHA-256: a name always means the same picture, so it can be cached for good.
      return new Response(data, { headers: { 'content-type': imageContentType(path), 'cache-control': 'max-age=31536000, immutable' } });
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
}

/** The native picker for a product photo. The file's content decides what it is, not this filter. */
async function choosePhoto(): Promise<string | null> {
  const options = { title: 'Choose a product photo', properties: ['openFile' as const], filters: [{ name: 'Photos (JPG, PNG, WebP)', extensions: ['jpg', 'jpeg', 'png', 'webp'] }] };
  const result = mainWindow ? await dialog.showOpenDialog(mainWindow, options) : await dialog.showOpenDialog(options);
  return result.canceled ? null : result.filePaths[0] ?? null;
}
if (packaged) {
  // Each edition keeps its own data folder (%APPDATA%\MedStock, \AgroStock or \MartStock). POS_DATA_DIR is for support and tests.
  app.setPath('userData', process.env.POS_DATA_DIR || join(app.getPath('appData'), INSTALLED_EDITIONS[packaged.edition].appName));
}

const logFolder = () => join(app.getPath('userData'), 'logs');
const appLog = createLog(logFolder(), 'app');
const apiLog = createLog(logFolder(), 'api');

/** Gives the API the Google Drive access (or tells it to forget it) over the private parent-child channel. */
function sendDriveToken(token: string | null): void {
  apiProcess?.postMessage(token ? { type: 'cloud-credentials', refreshToken: token } : { type: 'cloud-disconnect' });
}

/** Backups live outside the app's folder, the source and the database folder, so updates and reinstalls keep them. */
const backupRoot = () => (packaged && process.env.POS_DATA_DIR ? join(process.env.POS_DATA_DIR, 'backups') : join(app.getPath('appData'), 'MedStock-AgroStock', 'backups'));

/** Gives the API the backup key over the private parent-child channel (never over HTTP). */
function sendBackupKey(key: StoredKey): void {
  backupKey = key;
  apiProcess?.postMessage({ type: 'backup-key', kek: key.kek.toString('base64'), keyId: key.keyId, kdf: key.kdf });
}

const rendererFile = () => join(__dirname, '../renderer/index.html');

/** Settings only the packaged app passes to the API (its own database file and the migrations shipped with it). */
let backendExtras: Record<string, string> = {};
let clientSecret = '';
let apiExit: Promise<number> = Promise.resolve(0);
let apiReady = false;
let apiRestarts = 0;

/**
 * Starts the local API as a utility process. A fresh client secret is generated for every launch and
 * given only to the API (through its environment) and to the main-process API client. Without it, any
 * other program on this computer that reaches 127.0.0.1 gets nothing but the health check.
 */
function startBackend(environment: RuntimeEnvironment): void {
  runtime = environment;
  const apiEntry = app.isPackaged ? join(process.resourcesPath, 'api', 'server.mjs') : __API_DEV_ENTRY__;
  const nodePath = join(app.getAppPath(), 'node_modules');
  if (!clientSecret) clientSecret = randomBytes(32).toString('base64url');

  const child = utilityProcess.fork(apiEntry, [], {
    serviceName: 'Local POS API',
    ...(packaged ? { stdio: 'pipe' as const } : {}),
    env: {
      ...process.env,
      BUSINESS_EDITION: environment.BUSINESS_EDITION,
      NODE_ENV: environment.NODE_ENV,
      API_PORT: String(environment.API_PORT),
      API_CLIENT_SECRET: clientSecret,
      BACKUP_ROOT: backupRoot(),
      // Product photos live in the app's data folder; backups include them and restores put them back.
      PRODUCT_IMAGES_DIR: imageFolder(),
      APP_VERSION: app.getVersion(),
      NODE_PATH: [process.env.NODE_PATH, nodePath].filter(Boolean).join(';'),
      ...backendExtras,
    },
  });
  apiProcess = child;
  // The installed app keeps the API's lines (already free of secrets) in logs\api.log for support.
  child.stdout?.on('data', (chunk: Buffer) => apiLog(chunk.toString('utf8')));
  child.stderr?.on('data', (chunk: Buffer) => apiLog(chunk.toString('utf8')));
  apiExit = new Promise((resolve) => {
    child.on('exit', (code) => {
      if (apiProcess === child) apiProcess = undefined;
      if (!quitting) {
        console.error(`Local API process exited with code ${code}`);
        appLog(`Local API exited with code ${code}`);
        // After a successful start, a crash is recovered by starting it again (same port and secret).
        if (packaged && apiReady && apiRestarts < 5) {
          apiRestarts += 1;
          setTimeout(() => { if (!quitting && runtime) startBackend(runtime); }, 2000);
        }
      }
      resolve(code);
    });
  });
  api ??= new LocalApiClient({ port: environment.API_PORT, clientSecret });
  void handOverBackupKey();
}

/** Once the API answers, give it the stored key so scheduled backups can run without the owner present. */
async function handOverBackupKey(): Promise<void> {
  const stored = await loadKey(app.getPath('userData'), safeStorage).catch(() => null);
  driveToken = await loadRefreshToken(app.getPath('userData'), safeStorage).catch(() => null);
  if (!stored && !driveToken) return;
  if (stored) keyStorage = 'windows';
  for (let attempt = 0; attempt < 600 && api && !quitting; attempt += 1) {
    const health = await api.request('/health');
    if (health.success || (health as { code?: string }).code === 'DEGRADED') {
      if (stored) sendBackupKey(stored);
      if (driveToken) sendDriveToken(driveToken);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function getRuntimeStatus(): Promise<RuntimeStatus> {
  if (!api) return { edition, api: 'offline', database: 'unavailable', internet: null };
  // Health answers 200 or 503 with the same data; either way the API is online. The internet is the API's
  // network monitor's finding (it checks real access to Google), never the page's navigator.onLine.
  const [result, network] = await Promise.all([api.request<HealthData>('/health'), api.request<NetworkStatusDto>('/network/status')]);
  const data = result.success ? result.data : (result as { data?: HealthData }).data;
  if (!data) return { edition, api: 'offline', database: 'unavailable', internet: null };
  return { edition, api: 'online', database: data.database, internet: network.success ? network.data : null, storage: data.storage ?? null };
}

function isTrustedSender(event: IpcMainInvokeEvent): boolean {
  const frame = event.senderFrame;
  if (!mainWindow || event.sender !== mainWindow.webContents || !frame || frame !== mainWindow.webContents.mainFrame) return false;
  return isTrustedRendererUrl(frame.url, { devServerUrl: app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL, rendererFile: rendererFile() });
}

function registerIpcHandlers(): void {
  ipcMain.handle('runtime:get-status', (event) => (isTrustedSender(event) ? getRuntimeStatus() : null));
  if (api) {
    registerAuthIpc(ipcMain, api, isTrustedSender);
    // Product photos belong to the Supermarket edition; the other editions get no photo channels at all.
    registerProductIpc(ipcMain, api, isTrustedSender, edition === 'supermarket' ? { choose: choosePhoto, folder: imageFolder, load: sandboxedImageLoader } : undefined);
    registerInventoryIpc(ipcMain, api, isTrustedSender);
    registerBatchIpc(ipcMain, api, isTrustedSender);
    registerSalesIpc(ipcMain, api, isTrustedSender);
    registerReportsIpc(ipcMain, api, isTrustedSender);
    registerSettingsIpc(ipcMain, api, isTrustedSender);
    registerStaffIpc(ipcMain, api, isTrustedSender);
    registerBackupIpc(ipcMain, api, isTrustedSender, {
      chooseFolder: async () => {
        const result = await dialog.showOpenDialog(mainWindow ?? undefined as never, { title: 'Choose a folder on the USB drive for backups', properties: ['openDirectory', 'createDirectory'] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      },
      chooseFile: async () => {
        const result = await dialog.showOpenDialog(mainWindow ?? undefined as never, { title: 'Choose a backup to restore', properties: ['openFile'], filters: [{ name: 'Backups', extensions: ['posbk'] }] });
        return result.canceled ? null : result.filePaths[0] ?? null;
      },
      keyFolder: app.getPath('userData'),
      protector: safeStorage,
      sendKey: sendBackupKey,
      keyStorage: () => keyStorage,
      setKeyStorage: (storage) => { keyStorage = storage; },
      resendKey: () => { if (backupKey) sendBackupKey(backupKey); },
    });
    const google = runtime?.GOOGLE_OAUTH_CLIENT_ID ? oauthConfig(runtime.GOOGLE_OAUTH_CLIENT_ID, runtime.GOOGLE_OAUTH_CLIENT_SECRET, runtime.GOOGLE_API_BASE_URL) : null;
    registerCloudIpc(ipcMain, api, isTrustedSender, {
      config: google,
      // Only Google's own sign-in page is ever opened, in the owner's normal browser.
      openBrowser: async (url) => {
        if (!google || !url.startsWith(`${google.authUrl}?`)) throw new Error('Refused to open an unexpected address.');
        await shell.openExternal(url);
      },
      tokenFolder: app.getPath('userData'),
      protector: safeStorage,
      sendToApi: sendDriveToken,
      currentToken: () => driveToken,
      setCurrentToken: (token) => { driveToken = token; },
    });
  }
}

function createWindow(): void {
  // Shop computers often have small screens (1366×768 leaves about 728 pixels above the taskbar): the window never
  // opens larger than the screen's free area, and on a small screen it opens maximised so nothing sits under the taskbar.
  const work = screen.getPrimaryDisplay().workAreaSize;
  const small = work.width < 1300 || work.height < 800;
  const window = new BrowserWindow({
    width: Math.min(1200, work.width),
    height: Math.min(780, work.height),
    minWidth: Math.min(920, work.width),
    minHeight: Math.min(640, work.height),
    show: false,
    backgroundColor: '#f5f6f3',
    title: WINDOW_TITLES[edition],
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });
  mainWindow = window;
  const reveal = () => {
    if (window.isDestroyed() || window.isVisible()) return;
    if (small) window.maximize();
    window.show();
  };
  window.once('ready-to-show', reveal);
  // Never left hidden: if the page is slow or fails to load, the window still appears.
  setTimeout(reveal, 5000);
  // The hidden photo decoder is a window too: it must close with the main window, or Electron would never see
  // "all windows closed" and the app (and its database) would keep running with nothing on screen.
  window.on('closed', () => closeImageDecoder());
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });
  // The window keeps main's per-edition title. Otherwise Electron shows the page's static <title> while it loads,
  // which is the same for every edition.
  window.on('page-title-updated', (event) => event.preventDefault());

  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.on('will-attach-webview', (event) => event.preventDefault());

  // The renderer reads its edition from the page URL once at start-up. Only this validated value is passed.
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    const url = new URL(process.env.ELECTRON_RENDERER_URL);
    url.searchParams.set('edition', edition);
    void window.loadURL(url.toString());
  } else {
    void window.loadFile(rendererFile(), { query: { edition } });
  }
}

/* ---------- Start-up of the installed app: its database file, updates, and plain-language errors ---------- */

/** A small window with one line of progress while the app starts or updates its records. It runs no scripts of its own. */
function showSplash(appName: string) {
  const window = new BrowserWindow({
    width: 460, height: 260, frame: false, resizable: false, movable: true, show: true, backgroundColor: '#ffffff', title: appName,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  // Only the embedded logo may load (img-src data:); nothing else.
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:6px;padding:0 28px;font:14px "Segoe UI",system-ui,sans-serif;color:#1f2a24;background:#ffffff;border:1px solid #d9ddd6;box-sizing:border-box;text-align:center}
img{width:210px;height:auto;margin-bottom:14px}h1{font-size:16px;font-weight:600;margin:0}p{margin:0;color:#5b665f}</style></head><body><img src="${CHORVEX_LOGO_DATA_URL}" alt="Chorvex POS"><h1>${appName}</h1><p id="m">Starting…</p></body></html>`;
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return {
    say(text: string) {
      if (!window.isDestroyed()) void window.webContents.executeJavaScript(`document.getElementById('m').textContent = ${JSON.stringify(text)}`).catch(() => undefined);
    },
    close() { if (!window.isDestroyed()) window.close(); },
  };
}

/** Waits for the API to answer with its database connected, or for it to exit. */
async function waitForApi(): Promise<'ready' | number> {
  const deadline = Date.now() + API_READY_TIMEOUT_MS;
  const exit: { code: number | null } = { code: null };
  void apiExit.then((code) => { exit.code = code; });
  while (Date.now() < deadline) {
    if (exit.code !== null) return exit.code;
    const status = await getRuntimeStatus();
    if (status.api === 'online' && status.database === 'connected') return 'ready';
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  return -1;
}

/** Shows one plain-language message (details go to the support log) and closes the app. */
function fail(title: string, body: string): void {
  appLog(`Start-up stopped: ${title}`);
  dialog.showErrorBox(title, `${body}\n\nDetails for your support person are saved in:\n${logFolder()}`);
  quitting = true;
  app.exit(1);
}

/**
 * The installed app: its records are one SQLite file in its own data folder (local-database.ts). The local API
 * creates the file on the first run and applies the database updates shipped with a new version at start-up,
 * each in one transaction and after keeping a copy of the file (database\pre-update), so an update that fails
 * leaves the records exactly as they were. Nothing needs installing: no database server, no tools.
 */
async function startInstalledApp(config: PackagedConfig): Promise<void> {
  const appName = INSTALLED_EDITIONS[config.edition].title;
  const splash = showSplash(appName);
  const migrationsDir = app.isPackaged ? join(process.resourcesPath, 'migrations') : __DEV_MIGRATIONS_DIR__;
  const userData = app.getPath('userData');
  const file = databaseFile(userData, config.edition);
  const latest = readdirSync(migrationsDir).filter((name) => /^\d{14}_/.test(name)).sort().at(-1) ?? null;
  appLog(`Starting ${appName} ${app.getVersion()} (database schema shipped: ${latest})`);

  // Records from the version that ran MySQL are never replaced by a new, empty set.
  const legacy = legacyMysqlRecords(userData, config.edition);
  if (legacy) {
    appLog(`Records from the earlier MySQL version found at ${legacy}; they must be brought across before this version is used`);
    splash.close();
    fail('Your records need to be brought across', `This computer has ${appName} records saved by an earlier version of the app. They are safe and have not been changed. Before this version can open them, your support person needs to bring them across (a one-time step with the migration tool).`);
    return;
  }

  // The records must be on this computer's own disk: over a network share SQLite cannot lock the file reliably.
  if (await onNetworkDrive(file)) {
    appLog(`The data folder is on a network drive (${file}); refusing to open the records there`);
    splash.close();
    fail('Your records cannot be kept on a network drive', `${appName} keeps the shop's records in a file in this Windows user's AppData folder, and on this computer that folder is on a network drive. Records kept there can be damaged. Ask your support person to keep AppData on this computer's own disk (no folder redirection), then open ${appName} again. Nothing has been changed.`);
    return;
  }

  const firstRun = !existsSync(file);
  try {
    mkdirSync(databaseFolder(userData), { recursive: true });
    const apiPort = await freePort();
    backendExtras = { DATABASE_URL: databaseUrlFor(file), AUTO_MIGRATE: '1', MIGRATIONS_DIR: migrationsDir };
    const environment = parseRuntimeEnvironment({
      BUSINESS_EDITION: config.edition, NODE_ENV: 'production', API_PORT: String(apiPort),
      ...(config.googleClientId ? { GOOGLE_OAUTH_CLIENT_ID: config.googleClientId } : {}),
      ...(config.googleClientSecret ? { GOOGLE_OAUTH_CLIENT_SECRET: config.googleClientSecret } : {}),
    });
    edition = environment.edition;
    splash.say(firstRun ? 'Preparing your shop records…' : 'Opening your records…');
    startBackend(environment);
  } catch (error) {
    appLog(`Start-up failed: ${error instanceof Error ? error.message : 'unknown'}`);
    fail(`${appName} could not start`, 'Please restart the computer and open the app again. If this message appears again, contact your support person.');
    return;
  }

  const outcome = await waitForApi();
  if (outcome === 'ready') {
    apiReady = true;
    appLog('Ready');
    registerIpcHandlers();
    createWindow();
    splash.close();
    return;
  }

  appLog(`Local API did not become ready (${outcome})`);
  if (outcome === EXIT_DATABASE_NEWER) {
    fail('Please install the latest version', `Your records were saved by a newer version of ${appName}. Install the latest version to open them. Nothing has been changed.`);
  } else if (outcome === EXIT_SQLITE_BROKEN) {
    fail(`Please reinstall ${appName}`, `This copy of ${appName} is incomplete or damaged: a part it needs to read your records does not work. Your records are safe and have not been opened. Install ${appName} again (the same version or newer), then open it.`);
  } else if (outcome === EXIT_MIGRATION_FAILED) {
    fail('The update could not be finished', 'Your records are safe: the update was undone and they are exactly as they were before it (a copy from before the update is also kept). Please contact your support person.');
  } else {
    fail(`${appName} could not start`, 'Please restart the computer and open the app again. If this message appears again, contact your support person.');
  }
}

/* ---------- Application life cycle ---------- */

// One copy of the app at a time: opening it again brings the open window forward.
if (!app.requestSingleInstanceLock()) {
  quitting = true;
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    registerImageProtocol();
    if (packaged) {
      void startInstalledApp(packaged).catch((error: unknown) => {
        appLog(`Unexpected start-up error: ${error instanceof Error ? error.message : 'unknown'}`);
        fail('The app could not start', 'Please restart the computer and open the app again. If this message appears again, contact your support person.');
      });
      return;
    }

    loadDotenv({ path: __ENV_FILE__, quiet: true });
    try {
      const environment = parseRuntimeEnvironment(process.env);
      edition = environment.edition;
      startBackend(environment);
      registerIpcHandlers();
      createWindow();
    } catch (error) {
      // Configuration errors name the setting, never its value.
      const message = error instanceof Error ? error.message : 'Invalid application configuration';
      console.error(`Application startup failed: ${message}`);
      dialog.showErrorBox('The app could not start', message);
      app.quit();
    }
  });
}

/**
 * Clean shutdown: ask the API to close its server and its database connection (SQLite then writes everything from
 * its write-ahead log into the database file), wait for it to exit, and only force it after API_SHUTDOWN_TIMEOUT_MS.
 * Even a forced stop loses no completed sale: each one was on the disk before the till was told it was done.
 * The session token in memory goes with the process.
 */
app.on('before-quit', (event) => {
  api?.setSession(null);
  closeImageDecoder();
  if (quitting) return;
  if (!apiProcess) return;
  quitting = true;
  event.preventDefault();
  appLog('Closing: stopping the local service');
  const child = apiProcess;
  const stopApi = new Promise<void>((resolve) => {
    if (!child) return resolve();
    const timer = setTimeout(() => child.kill(), API_SHUTDOWN_TIMEOUT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.postMessage({ type: 'shutdown' });
  });
  void stopApi.then(() => appLog('Closed cleanly'), () => appLog('Closing did not finish cleanly')).finally(() => app.quit());
});

app.on('window-all-closed', () => {
  // While the installed app is still starting only the progress window exists; closing it is not quitting.
  if (packaged && !apiReady && !quitting) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
