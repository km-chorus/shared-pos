import { app, BrowserWindow, dialog, ipcMain, safeStorage, shell, utilityProcess } from 'electron';
import type { IpcMainInvokeEvent, UtilityProcess } from 'electron';
import { config as loadDotenv } from 'dotenv';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { parseRuntimeEnvironment, type RuntimeEnvironment } from '@pos/shared-validation';
import type { HealthData, RuntimeStatus } from '@pos/shared-types';
import { LocalApiClient } from './api-client.js';
import { registerAuthIpc } from './auth-ipc.js';
import { registerProductIpc } from './product-ipc.js';
import { registerInventoryIpc } from './inventory-ipc.js';
import { registerBackupIpc } from './backup-ipc.js';
import { loadKey, type StoredKey } from './backup-key.js';
import { registerCloudIpc } from './cloud-ipc.js';
import { loadRefreshToken, oauthConfig } from './google-oauth.js';
import { isTrustedRendererUrl } from './ipc-security.js';

declare const __API_DEV_ENTRY__: string;
declare const __ENV_FILE__: string;

/** How long the API gets to close its connections after being asked to stop. */
const API_SHUTDOWN_TIMEOUT_MS = 3000;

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

/** Gives the API the Google Drive access (or tells it to forget it) over the private parent-child channel. */
function sendDriveToken(token: string | null): void {
  apiProcess?.postMessage(token ? { type: 'cloud-credentials', refreshToken: token } : { type: 'cloud-disconnect' });
}

/** Backups live outside the app's folder, the source and MySQL's data, so updates and reinstalls keep them. */
const backupRoot = () => join(app.getPath('appData'), 'MedStock-AgroStock', 'backups');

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

/**
 * Starts the local API as a utility process. A fresh client secret is generated for every launch and
 * given only to the API (through its environment) and to the main-process API client. Without it, any
 * other program on this computer that reaches 127.0.0.1 gets nothing but the health check.
 */
function startBackend(environment: RuntimeEnvironment): void {
  runtime = environment;
  const apiEntry = app.isPackaged ? join(process.resourcesPath, 'api', 'server.js') : __API_DEV_ENTRY__;
  const nodePath = join(app.getAppPath(), 'node_modules');
  const clientSecret = randomBytes(32).toString('base64url');

  apiProcess = utilityProcess.fork(apiEntry, [], {
    serviceName: 'Local POS API',
    env: {
      ...process.env,
      BUSINESS_EDITION: environment.BUSINESS_EDITION,
      NODE_ENV: environment.NODE_ENV,
      API_PORT: String(environment.API_PORT),
      API_CLIENT_SECRET: clientSecret,
      BACKUP_ROOT: backupRoot(),
      APP_VERSION: app.getVersion(),
      NODE_PATH: [process.env.NODE_PATH, nodePath].filter(Boolean).join(';'),
    },
  });
  apiProcess.on('exit', (code) => {
    apiProcess = undefined;
    if (!quitting) console.error(`Local API process exited with code ${code}`);
  });
  api = new LocalApiClient({ port: environment.API_PORT, clientSecret });
  void handOverBackupKey();
}

/** Once the API answers, give it the stored key so scheduled backups can run without the owner present. */
async function handOverBackupKey(): Promise<void> {
  const stored = await loadKey(app.getPath('userData'), safeStorage).catch(() => null);
  driveToken = await loadRefreshToken(app.getPath('userData'), safeStorage).catch(() => null);
  if (!stored && !driveToken) return;
  if (stored) keyStorage = 'windows';
  for (let attempt = 0; attempt < 60 && api; attempt += 1) {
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

app.whenReady().then(() => {
  if (!app.isPackaged) loadDotenv({ path: __ENV_FILE__, quiet: true });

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
    app.quit();
  }
});

/**
 * Clean shutdown: ask the API to close its server and database connections, wait for it to exit, and
 * only force it after API_SHUTDOWN_TIMEOUT_MS. The session token in memory goes with the process.
 */
app.on('before-quit', (event) => {
  api?.setSession(null);
  if (!apiProcess || quitting) return;
  quitting = true;
  event.preventDefault();
  const child = apiProcess;
  const timer = setTimeout(() => child.kill(), API_SHUTDOWN_TIMEOUT_MS);
  child.once('exit', () => {
    clearTimeout(timer);
    app.quit();
  });
  child.postMessage({ type: 'shutdown' });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
