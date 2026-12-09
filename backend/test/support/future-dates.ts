/**
 * Dates that stay in the future whatever day the suite runs on.
 *
 * Several specs book into "a Monday well clear of today". It used to be the
 * literal 2027-03-01, which stops being in the future on that day: booking into
 * the grid and the completion slot-date gate then fail. This computes the
 * first Monday of March that is at least `MIN_LEAD_DAYS` ahead.
 *
 * Why March and not simply "next Monday": the fixtures place UTC instants into
 * clinic working hours. Early March is before the European (last Sunday of
 * March) and US (second Sunday of March) daylight-saving changes, so every
 * year's choice sits in the same offset as the old literal and clinic-timezone
 * behaviour stays identical.
 */
const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_LEAD_DAYS = 60;

const isoDate = (time: number): string => new Date(time).toISOString().slice(0, 10);

function firstMondayOfMarch(year: number): number {
  const first = Date.UTC(year, 2, 1);
  const weekday = new Date(first).getUTCDay(); // 0 = Sunday, 1 = Monday
  return first + ((8 - weekday) % 7) * DAY_MS;
}

function futureMonday(now = Date.now()): string {
  for (let year = new Date(now).getUTCFullYear(); ; year += 1) {
    const monday = firstMondayOfMarch(year);
    if (monday - now >= MIN_LEAD_DAYS * DAY_MS) return isoDate(monday);
  }
}

/** `YYYY-MM-DD` of a Monday at least 60 days ahead (first Monday of March). */
export const FUTURE_MONDAY = futureMonday();

/** `YYYY-MM-DD` that many days after `date` (`YYYY-MM-DD`). */
export const addDays = (date: string, days: number): string =>
  isoDate(Date.parse(`${date}T00:00:00.000Z`) + days * DAY_MS);
