import { promises as fs } from 'node:fs';
import { dirname } from 'node:path';
import type { StorageHealth } from '@pos/shared-types';

/**
 * Free space on the drive that holds the database. A full disk makes SQLite refuse to save (a sale, a delivery),
 * and a backup needs about three times the database's size, so the owner is warned well before that:
 * low under 1 GB, critical under 200 MB. Measured at most every 30 seconds.
 */
export const LOW_BYTES = 1024 ** 3;
export const CRITICAL_BYTES = 200 * 1024 ** 2;
const CACHE_MS = 30_000;

let cached: { folder: string; at: number; value: StorageHealth } | null = null;

export function storageLevel(freeBytes: number | null): StorageHealth {
  if (freeBytes === null) return { level: 'unknown', freeMb: null };
  const freeMb = Math.floor(freeBytes / 1024 ** 2);
  return { level: freeBytes < CRITICAL_BYTES ? 'critical' : freeBytes < LOW_BYTES ? 'low' : 'ok', freeMb };
}

export async function databaseStorage(databaseFile: string, now = Date.now()): Promise<StorageHealth> {
  const folder = dirname(databaseFile);
  if (cached && cached.folder === folder && now - cached.at < CACHE_MS) return cached.value;
  let freeBytes: number | null = null;
  try {
    const stats = await fs.statfs(folder);
    freeBytes = Number(stats.bavail) * Number(stats.bsize);
  } catch {
    freeBytes = null;
  }
  const value = storageLevel(freeBytes);
  cached = { folder, at: now, value };
  return value;
}

/** SQLite's "disk full", or Windows' "no space left", in an error from Prisma or Node. */
export function isDiskFull(error: unknown): boolean {
  const text = `${(error as { code?: unknown } | null)?.code ?? ''} ${(error as Error | null)?.message ?? ''} ${JSON.stringify((error as { meta?: unknown } | null)?.meta ?? '')}`;
  return /database or disk is full|SQLITE_FULL|ENOSPC|no space left on device/i.test(text);
}
