import { Prisma } from '@pos/database';

/**
 * Helpers for hand-written SQL on SQLite.
 *
 * Prisma stores a date-time in SQLite as a number: milliseconds since 1970 (UTC). A date-only field (an expiry
 * date) is that number at midnight UTC. So raw SQL compares dates as numbers, never as 'YYYY-MM-DD' text: in
 * SQLite every number sorts before every text value, so a number compared with text gives the wrong answer
 * without an error. Bind a Date (Prisma sends it as the same millisecond number) and convert what comes back.
 */

/** A business day ('YYYY-MM-DD') as the value a date-only column holds for it. */
export const sqlDay = (day: string): Date => new Date(`${day}T00:00:00.000Z`);

/** A date-time read back from raw SQL: a plain column arrives as a Date, an aggregate (MAX, MIN) as a number. */
export function toDate(value: unknown): Date | null {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value;
  if (typeof value === 'bigint') return new Date(Number(value));
  if (typeof value === 'number') return new Date(value);
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** The local calendar day ('YYYY-MM-DD') of a stored date-time column, for a time zone offset in minutes. */
export const localDay = (column: Prisma.Sql, offsetMinutes: number): Prisma.Sql =>
  Prisma.sql`date(${column} / 1000 + ${Math.trunc(offsetMinutes) * 60}, 'unixepoch')`;

/** Escapes LIKE wildcards in user text; use with ESCAPE '\' in the query. */
export const likePattern = (text: string): string => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
