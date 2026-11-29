/**
 * Civil days in a zone, as UTC instants — correct across DST.
 *
 * A civil day is not always 24 hours: it is 23 on a spring-forward day and 25
 * on a fall-back day, and where a zone skips local midnight (America/Santiago
 * 2026-09-06, America/Havana 2026-03-08) the day begins at the first instant
 * whose civil date is that day, not at 00:00. So the next day's start is
 * looked up as a civil date, never computed as `+ 24h`.
 */

import { civilDate } from './clinic-calendar';

const HOUR_MS = 3_600_000;

/** `YYYY-MM-DD` shifted by whole civil days. */
export function addCivilDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days));

  return shifted.toISOString().slice(0, 10);
}

/**
 * The first instant whose civil date in `timeZone` is `date` (midnight when
 * the zone has one that day).
 *
 * Found by bisection on the monotone predicate "civil date >= target" over
 * the widest range any zone's midnight can fall in, so it needs no knowledge
 * of the zone's rules and has no day with a special case.
 */
export function startOfCivilDate(date: string, timeZone: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  const base = Date.UTC(year ?? 1970, (month ?? 1) - 1, day ?? 1);

  let low = base - 15 * HOUR_MS; // civil date < target here in every zone (UTC+14 at most)
  let high = base + 13 * HOUR_MS; // civil date >= target here in every zone (UTC-12 at least)
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (civilDate(new Date(middle), timeZone) >= date) high = middle;
    else low = middle;
  }

  return new Date(high);
}

/** Start of `instant`'s civil day in `timeZone`. */
export function startOfCivilDay(instant: Date, timeZone: string): Date {
  return startOfCivilDate(civilDate(instant, timeZone), timeZone);
}

/**
 * The clinic's "today" and "this week", as instants.
 *
 * The week is the trailing seven civil days ending at the end of today (so
 * "completed this week" does not read as zero every Monday morning).
 */
export function clinicDayBounds(
  timeZone: string,
  now: Date,
): { todayStart: Date; todayEnd: Date; weekStart: Date; now: Date } {
  const today = civilDate(now, timeZone);

  return {
    todayStart: startOfCivilDate(today, timeZone),
    todayEnd: startOfCivilDate(addCivilDays(today, 1), timeZone),
    weekStart: startOfCivilDate(addCivilDays(today, -6), timeZone),
    now,
  };
}
