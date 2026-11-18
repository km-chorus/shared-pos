import { createInterface } from 'node:readline';
import pino from 'pino';
import { loadConfig } from '../config/environment.js';
import { createDatabaseGateway } from '../database/database.js';
import { AppError } from '../http/errors.js';
import { setupOwnerSchema } from '../modules/auth/auth.schemas.js';
import { AuthService } from '../modules/auth/auth.service.js';

/**
 * `npm run owner:setup`: creates the owner account from the terminal, for when the app's first-run screen
 * is not available. Same rules as the app: only when no owner exists, same password policy, same hashing.
 * The password is typed without being shown and is never written anywhere but as a hash.
 */

// One line reader for visible answers; a queue so no typed or piped line is lost between questions.
let lines: { queue: string[]; waiting: ((line: string) => void) | null } | null = null;
function nextLine(): Promise<string> {
  if (!lines) {
    const state: { queue: string[]; waiting: ((line: string) => void) | null } = { queue: [], waiting: null };
    const reader = createInterface({ input: process.stdin, terminal: false });
    reader.on('line', (line) => {
      if (state.waiting) { const resolve = state.waiting; state.waiting = null; resolve(line); } else state.queue.push(line);
    });
    reader.on('close', () => state.waiting?.(''));
    lines = state;
  }
  const state = lines;
  const queued = state.queue.shift();
  return queued !== undefined ? Promise.resolve(queued) : new Promise((resolve) => { state.waiting = resolve; });
}

function ask(question: string, hidden = false): Promise<string> {
  const input = process.stdin;
  if (!input.isTTY) {
    // Piped input (automation) is read as plain lines; nothing is echoed from a pipe anyway.
    process.stdout.write(question);
    return nextLine();
  }
  // At a terminal every answer is read key by key; hidden answers show * instead of the characters.
  return new Promise((resolve) => {
    process.stdout.write(question);
    let value = '';
    input.setRawMode(true);
    input.resume();
    input.setEncoding('utf8');
    const onData = (chunk: string) => {
      for (const character of chunk) {
        if (character === '\r' || character === '\n') {
          input.setRawMode(false);
          input.pause();
          input.off('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (character === '\u0003') { process.stdout.write('\n'); process.exit(130); }
        if (character === '\u007f' || character === '\b') { if (value) { value = value.slice(0, -1); process.stdout.write('\b \b'); } continue; }
        if (character < ' ') continue;
        value += character;
        process.stdout.write(hidden ? '*' : character);
      }
    };
    input.on('data', onData);
  });
}

async function main(): Promise<number> {
  const config = loadConfig(process.env);
  if (!config.DATABASE_URL) {
    process.stdout.write('DATABASE_URL is not set. Copy .env.example to .env and fill it in first.\n');
    return 1;
  }
  const logger = pino({ level: 'silent' });
  const database = createDatabaseGateway(config, logger);
  try {
    const state = await database.status();
    if (state !== 'connected') {
      process.stdout.write(state === 'edition-mismatch' ? 'This database belongs to the other edition.\n' : 'Cannot use the database. Run npm run db:check for details.\n');
      return 1;
    }
    const auth = new AuthService({ database: () => database.client(), logger, sessionIdleMinutes: config.SESSION_IDLE_MINUTES, sessionMaxHours: config.SESSION_MAX_HOURS });
    if ((await auth.getState(null)).ownerExists) {
      process.stdout.write('An owner account already exists. Sign in from the app.\n');
      return 1;
    }

    process.stdout.write(`Set up the owner account for ${config.edition}.\n`);
    const username = await ask('Username: ');
    const displayName = await ask('Full name: ');
    const password = await ask('Password (10+ characters): ', true);
    const confirm = await ask('Confirm password: ', true);
    if (password !== confirm) {
      process.stdout.write('The passwords do not match. Nothing was created.\n');
      return 1;
    }
    const parsed = setupOwnerSchema.safeParse({ username, displayName, password });
    if (!parsed.success) {
      for (const issue of parsed.error.issues) process.stdout.write(`- ${issue.path.join('.')}: ${issue.message}\n`);
      process.stdout.write('Nothing was created.\n');
      return 1;
    }
    const { owner } = await auth.setupOwner(parsed.data);
    // The session created by setup is not needed here; ending it leaves no usable token behind.
    await auth.revokeAll('cli-setup');
    process.stdout.write(`Owner account "${owner.username}" created. Sign in from the app.\n`);
    return 0;
  } catch (error) {
    process.stdout.write(error instanceof AppError ? `${error.message}\n` : 'Owner setup failed. Nothing was created.\n');
    return 1;
  } finally {
    await database.disconnect();
  }
}

main().then((code) => { process.exitCode = code; });
