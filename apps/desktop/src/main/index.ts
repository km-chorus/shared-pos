import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, utilityProcess } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import { config as loadDotenv } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseRuntimeEnvironment, type RuntimeEnvironment } from '@pos/shared-validation';
import type { HealthData, RuntimeStatus } from '@pos/shared-types';
import { LocalApiClient } from './api-client.js';
import { createLog } from './app-log.js';
import { registerAuthIpc } from './auth-ipc.js';
import { registerProductIpc } from './product-ipc.js';
import { registerInventoryIpc } from './inventory-ipc.js';
import { registerBatchIpc } from './batch-ipc.js';
import { registerSalesIpc } from './sales-ipc.js';
import { registerReportsIpc } from './reports-ipc.js';
import { registerSettingsIpc } from './settings-ipc.js';
import { registerBackupIpc } from './backup-ipc.js';
import { loadKey, type StoredKey } from './backup-key.js';
import { registerCloudIpc } from './cloud-ipc.js';
import * as embedded from './embedded-mysql.js';
import { loadRefreshToken, oauthConfig } from './google-oauth.js';
import { isTrustedRendererUrl } from './ipc-security.js';

declare const __API_DEV_ENTRY__: string;
declare const __ENV_FILE__: string;
declare const __DEV_MIGRATIONS_DIR__: string;

/** How long the API gets to close its connections after being asked to stop. */
const API_SHUTDOWN_TIMEOUT_MS = 3000;
/** The API's exit codes for a failed database update and for a database newer than the app (apps/api/src/server.ts). */
const EXIT_MIGRATION_FAILED = 3;
const EXIT_DATABASE_NEWER = 4;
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
  edition: 'drug_store' | 'agro_chemicals';
  googleClientId?: string;
  googleClientSecret?: string;
}

function readPackagedConfig(): PackagedConfig | null {
  // During development the app uses .env and the developer's MySQL, unless the bundled MySQL is asked for.
  if (!app.isPackaged && process.env.POS_EMBEDDED_MYSQL !== '1') return null;
  try {
    const manifest = JSON.parse(readFileSync(join(app.getAppPath(), 'package.json'), 'utf8')) as { pos?: Partial<PackagedConfig> };
    const pos = manifest.pos ?? {};
    const chosen = pos.edition ?? (process.env.BUSINESS_EDITION as PackagedConfig['edition'] | undefined);
    return { ...pos, edition: chosen === 'agro_chemicals' ? 'agro_chemicals' : 'drug_store' } as PackagedConfig;
  } catch {
    return { edition: 'drug_store' };
  }
}

const packaged = readPackagedConfig();
const APP_NAMES = { drug_store: 'MedStock', agro_chemicals: 'AgroStock' } as const;
if (packaged) {
  // Each edition keeps its own data folder (%APPDATA%\MedStock or %APPDATA%\AgroStock). POS_DATA_DIR is for support and tests.
  app.setPath('userData', process.env.POS_DATA_DIR || join(app.getPath('appData'), APP_NAMES[packaged.edition]));
}

const logFolder = () => join(app.getPath('userData'), 'logs');
const appLog = createLog(logFolder(), 'app');
const apiLog = createLog(logFolder(), 'api');

/** Gives the API the Google Drive access (or tells it to forget it) over the private parent-child channel. */
function sendDriveToken(token: string | null): void {
  apiProcess?.postMessage(token ? { type: 'cloud-credentials', refreshToken: token } : { type: 'cloud-disconnect' });
}

/** Backups live outside the app's folder, the source and MySQL's data, so updates and reinstalls keep them. */
const backupRoot = () => (packaged && process.env.POS_DATA_DIR ? join(process.env.POS_DATA_DIR, 'backups') : join(app.getPath('appData'), 'MedStock-AgroStock', 'backups'));

/** Gives the API the backup key over the private parent-child channel (never over HTTP). */
function sendBackupKey(key: StoredKey): void {
  backupKey = key;
  apiProcess?.postMessage({ type: 'backup-key', kek: key.kek.toString('base64'), keyId: key.keyId, kdf: key.kdf });
}

/** Window titles per edition; the renderer shows the same names. */
const WINDOW_TITLES: Record<RuntimeStatus['edition'], string> = {
  'drug-store': 'MedStock | Drug Store',
  'agro-chemicals': 'AgroStock | Agro-Chemicals',
};

const rendererFile = () => join(__dirname, '../renderer/index.html');

/** Settings only the packaged app passes to the API (its own database, migrations and MySQL tools). */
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
  if (!api) return { edition, api: 'offline', database: 'unavailable' };
  // Health answers 200 or 503 with the same data; either way the API is online.
  const result = await api.request<HealthData>('/health');
  const data = result.success ? result.data : (result as { data?: HealthData }).data;
  if (!data) return { edition, api: 'offline', database: 'unavailable' };
  return { edition, api: 'online', database: data.database };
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
    registerProductIpc(ipcMain, api, isTrustedSender);
    registerInventoryIpc(ipcMain, api, isTrustedSender);
    registerBatchIpc(ipcMain, api, isTrustedSender);
    registerSalesIpc(ipcMain, api, isTrustedSender);
    registerReportsIpc(ipcMain, api, isTrustedSender);
    registerSettingsIpc(ipcMain, api, isTrustedSender);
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
  const window = new BrowserWindow({
    width: 1200,
    height: 780,
    minWidth: 920,
    minHeight: 640,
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
  window.on('closed', () => {
    if (mainWindow === window) mainWindow = null;
  });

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

/* ---------- Start-up of the installed app: its own MySQL, updates, and plain-language errors ---------- */

/** A small window with one line of progress while the database starts or updates. It runs no scripts of its own. */
function showSplash(appName: string) {
  const window = new BrowserWindow({
    width: 440, height: 170, frame: false, resizable: false, movable: true, show: true, backgroundColor: '#f5f6f3', title: appName,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>body{margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;padding:0 28px;font:14px "Segoe UI",system-ui,sans-serif;color:#1f2a24;background:#f5f6f3;border:1px solid #d9ddd6;box-sizing:border-box}
h1{font-size:17px;margin:0 0 8px}p{margin:0;color:#5b665f}</style></head><body><h1>${appName}</h1><p id="m">Starting…</p></body></html>`;
  void window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  return {
    say(text: string) {
      if (!window.isDestroyed()) void window.webContents.executeJavaScript(`document.getElementById('m').textContent = ${JSON.stringify(text)}`).catch(() => undefined);
    },
    close() { if (!window.isDestroyed()) window.close(); },
  };
}

let mysql: { paths: embedded.EmbeddedPaths; server: embedded.RunningServer; password: string } | null = null;
let mysqlRestarts = 0;

/** Keeps the shop's MySQL running: if it stops unexpectedly it is started again on the same port. */
function superviseMysql(): void {
  const current = mysql;
  if (!current) return;
  void current.server.exited.then(async (code) => {
    if (quitting || mysql !== current) return;
    appLog(`Database server stopped unexpectedly (code ${code}). ${await embedded.errorLogTail(current.paths.root, 5)}`);
    if (mysqlRestarts >= 5) return;
    mysqlRestarts += 1;
    await new Promise((resolve) => setTimeout(resolve, 2000));
    try {
      mysql = { ...current, server: await embedded.startServer(current.paths, current.server.port) };
      appLog('Database server started again');
      superviseMysql();
    } catch (error) {
      appLog(`Database server could not be started again: ${error instanceof Error ? error.message : 'unknown'}`);
    }
  });
}

async function stopMysql(): Promise<void> {
  const current = mysql;
  mysql = null;
  if (current) await embedded.stopServer(current.paths, current.server, current.password).catch(() => undefined);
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
  void stopMysql().finally(() => app.exit(1));
}

async function startInstalledApp(config: PackagedConfig): Promise<void> {
  const appName = WINDOW_TITLES[config.edition === 'drug_store' ? 'drug-store' : 'agro-chemicals'];
  const splash = showSplash(appName);
  const home = app.isPackaged ? join(process.resourcesPath, 'mysql') : process.env.POS_MYSQL_HOME ?? '';
  const migrationsDir = app.isPackaged ? join(process.resourcesPath, 'migrations') : __DEV_MIGRATIONS_DIR__;
  const paths: embedded.EmbeddedPaths = { home, root: join(app.getPath('userData'), 'database') };
  const databaseName = config.edition === 'drug_store' ? 'drug_store_db' : 'agro_chemicals_db';
  const latest = readdirSync(migrationsDir).filter((name) => /^\d{14}_/.test(name)).sort().at(-1) ?? null;
  appLog(`Starting ${appName} ${app.getVersion()} (database schema shipped: ${latest})`);

  let state = await embedded.readState(paths.root);
  const firstRun = !state;
  let copy: string | null = null;
  try {
    if (!state) {
      splash.say('Setting up for the first time. This takes about a minute…');
      await embedded.initialize(paths, databaseName, safeStorage);
      state = await embedded.readState(paths.root);
      appLog('Database set up for the first time');
    } else if (embedded.needsSnapshot(state, latest)) {
      splash.say('Updating… A copy of your records is made first.');
      copy = await embedded.snapshot(paths.root, `before-${latest}`);
      appLog(`Copy taken before the update (schema ${state.schema} to ${latest})`);
    }
    const password = await embedded.loadPassword(paths.root, safeStorage);
    mysql = { paths, password, server: await embedded.startServer(paths, await embedded.freePort()) };
    superviseMysql();

    const apiPort = await embedded.freePort();
    backendExtras = { DATABASE_URL: embedded.databaseUrl(mysql.server.port, password, databaseName), AUTO_MIGRATE: '1', MIGRATIONS_DIR: migrationsDir, MYSQL_BIN_DIR: join(home, 'bin') };
    const environment = parseRuntimeEnvironment({
      BUSINESS_EDITION: config.edition, NODE_ENV: 'production', API_PORT: String(apiPort),
      ...(config.googleClientId ? { GOOGLE_OAUTH_CLIENT_ID: config.googleClientId } : {}),
      ...(config.googleClientSecret ? { GOOGLE_OAUTH_CLIENT_SECRET: config.googleClientSecret } : {}),
    });
    edition = environment.edition;
    if (copy || firstRun) splash.say(firstRun ? 'Preparing your shop records…' : 'Updating your records…');
    startBackend(environment);
  } catch (error) {
    appLog(`Start-up failed: ${error instanceof Error ? error.message : 'unknown'}`);
    if (copy) await embedded.restoreSnapshot(paths.root, copy).catch(() => undefined);
    fail(`${appName} could not start`, 'Please restart the computer and open the app again. If this message appears again, contact your support person.');
    return;
  }

  const outcome = await waitForApi();
  if (outcome === 'ready') {
    apiReady = true;
    await embedded.writeState(paths.root, { schema: latest, initializedAt: state?.initializedAt ?? new Date().toISOString() });
    appLog('Ready');
    registerIpcHandlers();
    createWindow();
    splash.close();
    return;
  }

  appLog(`Local API did not become ready (${outcome})`);
  await stopMysql();
  if (outcome === EXIT_DATABASE_NEWER) {
    fail('Please install the latest version', `Your records were saved by a newer version of ${appName}. Install the latest version to open them. Nothing has been changed.`);
  } else if (outcome === EXIT_MIGRATION_FAILED && copy) {
    await embedded.restoreSnapshot(paths.root, copy);
    appLog('The copy taken before the update was put back');
    fail('The update could not be finished', 'Your records are safe: they have been put back exactly as they were before the update. Please contact your support person.');
  } else {
    if (firstRun) {
      // A first set-up that did not finish holds no shop data: start afresh next time.
      await embedded.discardIncompleteSetup(paths.root).catch(() => undefined);
    }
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
 * Clean shutdown: ask the API to close its server and database connections, wait for it to exit, and
 * only force it after API_SHUTDOWN_TIMEOUT_MS; then stop the app's own MySQL cleanly. The session token in
 * memory goes with the process.
 */
app.on('before-quit', (event) => {
  api?.setSession(null);
  if (quitting) return;
  if (!apiProcess && !mysql) return;
  quitting = true;
  event.preventDefault();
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
  void stopApi.then(stopMysql).finally(() => app.quit());
});

app.on('window-all-closed', () => {
  // While the installed app is still starting only the progress window exists; closing it is not quitting.
  if (packaged && !apiReady && !quitting) return;
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
