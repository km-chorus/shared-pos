import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import { createServer, connect } from 'node:net';
import { join } from 'node:path';
import type { Protector } from './backup-key.js';

/**
 * The app's own MySQL server, so the shop never installs or looks after a database.
 *
 * - MySQL 8.4 ships inside the app (resources/mysql). Its data lives in the app's data folder
 *   (%APPDATA%\<app>\database\data), apart from the program, so updates and reinstalls keep it.
 * - It listens on 127.0.0.1 only, on a free port picked at every start, so it never clashes with another
 *   MySQL on the same computer and cannot be reached from the network.
 * - The root password is random, made on first run, and kept only encrypted by Windows for this user
 *   (Electron safeStorage / DPAPI). Nobody ever types or sees it. It is never logged.
 * - Before a database update the data folder is copied while the server is stopped; if the update fails the
 *   copy is put back (`restoreSnapshot`), so a failed update never leaves half-changed tables behind.
 */

export interface EmbeddedPaths {
  /** The shipped MySQL: bin/, share/, lib/private/. */
  home: string;
  /** This installation's database folder. */
  root: string;
}

export interface MysqlState {
  /** The newest migration the app successfully started with. */
  schema: string | null;
  initializedAt: string;
}

const exe = (home: string, name: string) => join(home, 'bin', `${name}${process.platform === 'win32' ? '.exe' : ''}`);
export const folders = (root: string) => ({
  data: join(root, 'data'),
  snapshots: join(root, 'snapshots'),
  credentials: join(root, 'credentials.json'),
  state: join(root, 'state.json'),
  errorLog: join(root, 'mysql-error.log'),
});

/** How many copies taken before updates are kept (the newest ones). */
export const SNAPSHOTS_KEPT = 2;

/** The server's options. No option file is read (`--no-defaults`), so nothing on the computer can change them. */
export function mysqldArgs(home: string, root: string, port: number, extra: string[] = []): string[] {
  const paths = folders(root);
  return [
    '--no-defaults',
    `--basedir=${home}`,
    `--datadir=${paths.data}`,
    `--port=${port}`,
    '--bind-address=127.0.0.1',
    '--mysqlx=OFF',
    `--log-error=${paths.errorLog}`,
    `--pid-file=${join(root, 'mysqld.pid')}`,
    // A shop PC: keep memory and disk use small.
    '--performance-schema=OFF',
    '--disable-log-bin',
    '--innodb-buffer-pool-size=134217728',
    '--innodb-redo-log-capacity=33554432',
    '--max-connections=40',
    // No file import or export from SQL.
    '--local-infile=OFF',
    '--secure-file-priv=NULL',
    ...extra,
  ];
}

export async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => (typeof address === 'object' && address ? resolve(address.port) : reject(new Error('No free port'))));
    });
  });
}

const accepts = (port: number) => new Promise<boolean>((resolve) => {
  const socket = connect({ host: '127.0.0.1', port });
  socket.setTimeout(1000);
  socket.once('connect', () => { socket.destroy(); resolve(true); });
  socket.once('timeout', () => { socket.destroy(); resolve(false); });
  socket.once('error', () => resolve(false));
});

/** The end of MySQL's own error log (it never contains passwords), for the support log. */
export async function errorLogTail(root: string, lines = 15): Promise<string> {
  const text = await fs.readFile(folders(root).errorLog, 'utf8').catch(() => '');
  return text.trim().split(/\r?\n/).slice(-lines).join('\n');
}

export async function readState(root: string): Promise<MysqlState | null> {
  try {
    const parsed = JSON.parse(await fs.readFile(folders(root).state, 'utf8')) as Partial<MysqlState>;
    return typeof parsed.initializedAt === 'string' ? { schema: typeof parsed.schema === 'string' ? parsed.schema : null, initializedAt: parsed.initializedAt } : null;
  } catch {
    return null;
  }
}

export async function writeState(root: string, state: MysqlState): Promise<void> {
  const file = folders(root).state;
  await fs.writeFile(`${file}.tmp`, JSON.stringify(state, null, 2));
  await fs.rename(`${file}.tmp`, file);
}

/** The data has a schema older than this app's, so a copy is taken before the update. */
export function needsSnapshot(state: MysqlState | null, shippedLatest: string | null): boolean {
  return Boolean(state && shippedLatest && state.schema !== shippedLatest);
}

async function savePassword(root: string, password: string, protector: Protector): Promise<void> {
  if (!protector.isEncryptionAvailable()) throw new Error('Windows could not protect the database password on this computer.');
  const file = folders(root).credentials;
  await fs.writeFile(`${file}.tmp`, JSON.stringify({ protected: protector.encryptString(password).toString('base64') }), { mode: 0o600 });
  await fs.rename(`${file}.tmp`, file);
}

export async function loadPassword(root: string, protector: Protector): Promise<string> {
  const raw = JSON.parse(await fs.readFile(folders(root).credentials, 'utf8')) as { protected?: unknown };
  if (typeof raw.protected !== 'string') throw new Error('The database password record is damaged.');
  return protector.decryptString(Buffer.from(raw.protected, 'base64'));
}

export interface RunningServer {
  port: number;
  process: ChildProcess;
  /** Resolves when the server process ends, for any reason. */
  exited: Promise<number | null>;
}

/** Starts mysqld and waits until it accepts connections (or fails, with the end of its error log). */
export async function startServer(paths: EmbeddedPaths, port: number, extra: string[] = [], timeoutMs = 90_000): Promise<RunningServer> {
  const child = spawn(exe(paths.home, 'mysqld'), mysqldArgs(paths.home, paths.root, port, extra), { windowsHide: true, stdio: 'ignore' });
  let ended = false;
  const exited = new Promise<number | null>((resolve) => {
    child.once('exit', (code) => { ended = true; resolve(code); });
    child.once('error', () => { ended = true; resolve(-1); });
  });
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (ended) throw new Error(`The database server stopped while starting.\n${await errorLogTail(paths.root)}`);
    if (await accepts(port)) return { port, process: child, exited };
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  child.kill();
  throw new Error(`The database server did not start in time.\n${await errorLogTail(paths.root)}`);
}

/** Runs one of MySQL's client tools with the password in a private options file that is always deleted. */
async function withClient(paths: EmbeddedPaths, port: number, password: string, tool: string, args: string[]): Promise<void> {
  const options = join(paths.root, `.client-${randomBytes(6).toString('hex')}.cnf`);
  const quote = (value: string) => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  await fs.writeFile(options, `[client]\nuser=root\npassword=${quote(password)}\nhost=127.0.0.1\nport=${port}\nprotocol=TCP\n`, { mode: 0o600, flag: 'wx' });
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn(exe(paths.home, tool), [`--defaults-extra-file=${options}`, ...args], { windowsHide: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${tool} exited with ${code}`))));
    });
  } finally {
    await fs.rm(options, { force: true });
  }
}

/** Asks the server to shut down cleanly (all data flushed); forces it only after `timeoutMs`. */
export async function stopServer(paths: EmbeddedPaths, server: RunningServer, password: string, timeoutMs = 30_000): Promise<void> {
  if (server.process.exitCode !== null) return;
  await withClient(paths, server.port, password, 'mysqladmin', ['shutdown']).catch(() => undefined);
  const forced = setTimeout(() => server.process.kill(), timeoutMs);
  await server.exited;
  clearTimeout(forced);
}

/**
 * First run: makes a new, empty data folder, sets a random root password and creates the edition's database.
 * A data folder left by an interrupted first run (no state file yet, so no shop data) is moved aside, never deleted.
 */
export async function initialize(paths: EmbeddedPaths, databaseName: string, protector: Protector): Promise<void> {
  if (!/^[a-z_]{1,40}$/.test(databaseName)) throw new Error('Unexpected database name.');
  const { data } = folders(paths.root);
  await fs.mkdir(paths.root, { recursive: true });
  if (existsSync(data)) await fs.rename(data, join(paths.root, `data-incomplete-${Date.now()}`));

  const setupPort = await freePort();
  await new Promise<void>((resolve, reject) => {
    const child = spawn(exe(paths.home, 'mysqld'), [...mysqldArgs(paths.home, paths.root, setupPort), '--initialize-insecure'], { windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('exit', async (code) => (code === 0 ? resolve() : reject(new Error(`The database could not be set up.\n${await errorLogTail(paths.root)}`))));
  });

  const password = randomBytes(24).toString('base64url');
  await savePassword(paths.root, password, protector);
  // The first start sets the password and creates the database from a one-off file, deleted straight after.
  const initFile = join(paths.root, `.init-${randomBytes(6).toString('hex')}.sql`);
  await fs.writeFile(initFile, [
    `ALTER USER 'root'@'localhost' IDENTIFIED BY '${password}';`,
    `CREATE DATABASE IF NOT EXISTS \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;`,
    '',
  ].join('\n'), { mode: 0o600 });
  try {
    const server = await startServer(paths, await freePort(), [`--init-file=${initFile}`]);
    await stopServer(paths, server, password);
  } finally {
    // MySQL keeps the file open while it runs, so it is deleted once the server has stopped.
    await fs.rm(initFile, { force: true, maxRetries: 10, retryDelay: 200 });
  }
  await writeState(paths.root, { schema: null, initializedAt: new Date().toISOString() });
}

/** Copies the (stopped) data folder before an update and keeps only the newest copies. */
export async function snapshot(root: string, label: string): Promise<string> {
  const { data, snapshots } = folders(root);
  await fs.mkdir(snapshots, { recursive: true });
  const target = join(snapshots, `${new Date().toISOString().replace(/[:.]/g, '-')}-${label.replace(/[^0-9A-Za-z_-]/g, '').slice(0, 60)}`);
  await fs.cp(data, target, { recursive: true, errorOnExist: true });
  const kept = (await fs.readdir(snapshots)).sort().reverse();
  for (const old of kept.slice(SNAPSHOTS_KEPT)) await fs.rm(join(snapshots, old), { recursive: true, force: true });
  return target;
}

/** Puts a copy back after a failed update. The failed data folder is kept aside, not deleted. */
export async function restoreSnapshot(root: string, copy: string): Promise<void> {
  const { data } = folders(root);
  if (existsSync(data)) await fs.rename(data, join(root, `data-failed-update-${Date.now()}`));
  await fs.cp(copy, data, { recursive: true });
}

/** A first set-up that did not finish holds no shop data: it is moved aside so the next start sets up afresh. */
export async function discardIncompleteSetup(root: string): Promise<void> {
  const { data, state } = folders(root);
  if (existsSync(data)) await fs.rename(data, join(root, `data-failed-setup-${Date.now()}`));
  await fs.rm(state, { force: true });
}

/** The edition's database URL for the API. Never logged. */
export const databaseUrl = (port: number, password: string, databaseName: string) => `mysql://root:${encodeURIComponent(password)}@127.0.0.1:${port}/${databaseName}`;
