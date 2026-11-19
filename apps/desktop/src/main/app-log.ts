import { appendFileSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Files above this size are rotated: one older copy is kept. */
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

/**
 * The support log in the app's data folder (logs\app.log and logs\api.log), so a support person can see
 * what happened without the shop owner reading technical messages. Only messages written by the app go in;
 * the API's own lines already have passwords, tokens and secrets redacted.
 */
export function createLog(folder: string, name: string): (line: string) => void {
  const file = join(folder, `${name}.log`);
  return (line: string) => {
    try {
      mkdirSync(folder, { recursive: true });
      try {
        if (statSync(file).size > MAX_LOG_BYTES) {
          rmSync(join(folder, `${name}.old.log`), { force: true });
          renameSync(file, join(folder, `${name}.old.log`));
        }
      } catch { /* no file yet */ }
      const text = line.endsWith('\n') ? line : `${line}\n`;
      appendFileSync(file, line.startsWith('{') ? text : `${new Date().toISOString()} ${text}`);
    } catch { /* logging must never stop the app */ }
  };
}
