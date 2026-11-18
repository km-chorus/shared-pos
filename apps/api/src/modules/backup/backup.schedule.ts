/**
 * When scheduled backups are due. All in the computer's local time.
 *
 * The scheduler remembers one thing between runs (state.json): the last local date whose scheduled backup was
 * made. Each check asks "which date's slot has most recently passed?" (today's if it is past the backup time,
 * otherwise yesterday's) and backs up only if that date is newer than the remembered one. So:
 * - the app closed at 8:00 PM: the next start sees that slot's date was not done and backs up (catch-up),
 *   labelled with the date it was for;
 * - several days missed: one catch-up backup for the most recent slot, not one per day;
 * - the same date is never backed up twice, even after a restart;
 * - the clock or time zone moves backwards: the due date is not newer than the remembered one, so nothing
 *   runs twice; it moves forwards: the newly passed slot runs once.
 */

export const RETRY_DELAY_MS = 15 * 60_000;
export const MAX_ATTEMPTS = 3;

/** YYYY-MM-DD of a moment in local time. */
export function localDate(moment: Date): string {
  return `${moment.getFullYear()}-${String(moment.getMonth() + 1).padStart(2, '0')}-${String(moment.getDate()).padStart(2, '0')}`;
}

/** The moment of the backup slot on a local date. */
export function slotTime(date: string, time: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(year!, month! - 1, day!, hours!, minutes!, 0, 0);
}

/** The local date whose slot has most recently passed at `now`. */
export function dueSlot(now: Date, time: string): string {
  const today = localDate(now);
  if (now >= slotTime(today, time)) return today;
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12);
  return localDate(yesterday);
}

export interface ScheduleDecision {
  /** Back up now, for this slot date. */
  run: string | null;
  /** When the next scheduled backup will happen (for display). */
  nextAt: Date;
}

export function decide(now: Date, time: string, state: { lastScheduledDate: string | null; retry: { date: string; attempts: number; nextAt: string } | null }): ScheduleDecision {
  const due = dueSlot(now, time);
  const done = state.lastScheduledDate !== null && state.lastScheduledDate >= due;
  const todaySlot = slotTime(localDate(now), time);
  const nextSlot = now < todaySlot ? todaySlot : slotTime(localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12)), time);
  if (done) return { run: null, nextAt: nextSlot };
  if (state.retry && state.retry.date === due) {
    const retryAt = new Date(state.retry.nextAt);
    if (state.retry.attempts >= MAX_ATTEMPTS) return { run: null, nextAt: nextSlot };
    if (now < retryAt) return { run: null, nextAt: retryAt };
  }
  return { run: due, nextAt: now };
}
