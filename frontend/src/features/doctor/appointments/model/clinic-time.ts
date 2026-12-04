import { formatDateWith, formatLocale, formatRelative, wallClockIn, type Locale } from '@/i18n';

/**
 * An appointment's date and time **as the clinic's wall clock reads them**
 * (`clinicTimezone`, BR-DEC-005) — the zone the booking flow and the
 * published-slots page enter and show times in, so the book does not show
 * the same visit at a different hour on a laptop set to another zone.
 *
 * `zone` is the clinic's, or `null` for the device's (what `zoneOrDevice`
 * answers when the server named none). The formats are those of
 * `formatDate` / `formatTime`, so a device in the clinic's zone sees exactly
 * what it saw before.
 */
function withZone(
  options: Intl.DateTimeFormatOptions,
  zone: string | null,
): Intl.DateTimeFormatOptions {
  return zone === null ? options : { ...options, timeZone: zone };
}

/** "Mar 12, 2026" in `zone`. */
export function formatDateIn(value: string | Date, zone: string | null): string {
  return formatDateWith(value, withZone({ day: 'numeric', month: 'short', year: 'numeric' }, zone));
}

/**
 * "14:30" in `zone` — 24-hour, as `formatTime`. `hourCycle: 'h23'`, not
 * `hour12: false`: some ICU builds (Node 20's among them) resolve
 * `hour12: false` to the h24 cycle and print a just-after-midnight time as
 * "24:30" instead of "00:30".
 */
export function formatTimeIn(value: string | Date, zone: string | null): string {
  return formatDateWith(
    value,
    withZone({ hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }, zone),
  );
}

/** Whole civil days from `now` to `value`, both read on `zone`'s wall clock (negative = past). */
export function dayDiffIn(
  value: string | Date,
  zone: string | null,
  now: Date = new Date(),
): number {
  const day = (key: string) =>
    Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
  return Math.round(
    (day(wallClockIn(value, zone).date) - day(wallClockIn(now, zone).date)) / 86_400_000,
  );
}

/**
 * "Today", "Tomorrow", "In 3 days", "2 weeks ago" — on the clinic's calendar,
 * in the app's language with Latin digits. `relativeDayLabel` (utils) counts
 * days on the device's clock and is English only; beside a date printed in
 * the clinic's zone it can call a visit late tonight in Gaza "Tomorrow" on a
 * laptop in Berlin, or the reverse.
 */
export function relativeDayIn(
  value: string | Date,
  zone: string | null,
  now: Date = new Date(),
  locale: Locale = formatLocale(),
): string {
  const diff = dayDiffIn(value, zone, now);
  const abs = Math.abs(diff);
  const sign = diff < 0 ? -1 : 1;
  const [amount, unit]: readonly [number, Intl.RelativeTimeFormatUnit] =
    abs >= 365
      ? [sign * Math.round(abs / 365), 'year']
      : abs >= 30
        ? [sign * Math.round(abs / 30), 'month']
        : abs >= 7
          ? [sign * Math.round(abs / 7), 'week']
          : [diff, 'day'];
  const text = formatRelative(amount, unit, locale);
  return text.charAt(0).toLocaleUpperCase(locale) + text.slice(1);
}
