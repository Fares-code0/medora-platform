/**
 * Date and time formatting.
 *
 * ── The timezone rule (audit R-12) ───────────────────────────────────
 * The server stores UTC and returns ISO-8601 UTC. **The client formats;
 * it never computes.** A slot's local time, a "closed today", a DST
 * boundary — all of those are the clinic's timezone applied server-side.
 * Anything here that looked like arithmetic on a clinic rule would be a
 * second implementation of it, disagreeing on the last Sunday in October.
 *
 * **Formatting in the clinic's zone is the other half of that rule, and
 * it was missing until 2026-09-12.** `GET /me/appointments` returns
 * `clinicTimezone` — an IANA name — on the page and on the detail, and
 * `api/endpoints/appointments.ts` has said what to do with it since it
 * was written: *"Format with it; never compute. 'Today' is a question
 * about the clinic's zone, not the device's — a travelling patient
 * changes their device zone, not their appointment."* The schema parsed
 * it and the mapper dropped it, so a patient one zone from their clinic
 * read the wrong time for their own appointment.
 *
 * So `timeZone` is an **optional** argument here. Given, it is the
 * server's own value and these render in it. Omitted — everything that
 * is not an appointment, because no other endpoint sends a zone yet —
 * the device's applies exactly as before. This file still invents
 * nothing: there is no default zone, no guess, and no arithmetic on a
 * clinic rule.
 *
 * `Intl` is available in Hermes with the `intl` variant that Expo SDK 52
 * ships, and the formatters below degrade to a readable ISO fragment if
 * it is ever absent rather than throwing on a screen a patient is reading.
 *
 * ── Every function takes the locale, and that is the point ───────────
 *
 * They passed `undefined` to `Intl` until 2026-09-12, which resolves the
 * **device's** locale. This app has its own (C-09, P-07): a patient can
 * set Medora to Arabic on an English phone, and did — and then read
 * "14 September 2026" on every record, with "tomorrow" hard-coded in
 * English beside every appointment. The two can disagree, so the caller
 * says which one it means, and the parameter is required so no call site
 * can quietly fall back to the phone's.
 *
 * `useDateFormat()` in `src/i18n/` is what screens use; it binds these to
 * the locale the provider holds. These stay pure so a test can call them
 * with a locale and no provider.
 */

/**
 * Formatter cache.
 *
 * Constructing an `Intl` formatter is the expensive half of formatting —
 * it resolves locale data — and the appointment card alone asks for about
 * eight per render (date, time, relative, and two calendar-day lookups),
 * for every card on the page. The formatters are immutable once built, so
 * one per (kind, locale, zone) is enough for the life of the process.
 *
 * Only a formatter that constructed successfully is cached. An unknown
 * locale or zone still throws on every call, into the same `catch`
 * fallbacks as before. Each cache also remembers which `Intl` constructor
 * built it and starts over if that constructor is replaced (a polyfill
 * installed late, or a test removing `Intl`), so a cached formatter never
 * outlives the runtime that produced it.
 */
type DateKind = 'date' | 'longDate' | 'time' | 'calendarDay' | 'wallClock';

const DATE_OPTIONS: Record<DateKind, Intl.DateTimeFormatOptions> = {
  date: { weekday: 'short', day: 'numeric', month: 'short' },
  longDate: { day: 'numeric', month: 'long', year: 'numeric' },
  time: { hour: '2-digit', minute: '2-digit' },
  calendarDay: { year: 'numeric', month: '2-digit', day: '2-digit' },
  wallClock: {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  },
};

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
const relativeFormatters = new Map<string, Intl.RelativeTimeFormat>();
let dateBuiltBy: unknown = null;
let relativeBuiltBy: unknown = null;

function dateFormatter(kind: DateKind, locale: string, timeZone?: string): Intl.DateTimeFormat {
  if (Intl.DateTimeFormat !== dateBuiltBy) {
    dateFormatters.clear();
    dateBuiltBy = Intl.DateTimeFormat;
  }
  const key = `${kind}|${locale}|${timeZone ?? ''}`;
  let formatter = dateFormatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(locale, {
      ...DATE_OPTIONS[kind],
      ...(timeZone === undefined ? {} : { timeZone }),
    });
    dateFormatters.set(key, formatter);
  }
  return formatter;
}

function relativeFormatter(locale: string): Intl.RelativeTimeFormat {
  if (Intl.RelativeTimeFormat !== relativeBuiltBy) {
    relativeFormatters.clear();
    relativeBuiltBy = Intl.RelativeTimeFormat;
  }
  let formatter = relativeFormatters.get(locale);
  if (formatter === undefined) {
    formatter = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
    relativeFormatters.set(locale, formatter);
  }
  return formatter;
}

function safeDate(iso: string): Date | null {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "Mon 14 Sep" */
export function formatDate(iso: string, locale: string, timeZone?: string): string {
  const date = safeDate(iso);
  if (date === null) return iso;
  try {
    return dateFormatter('date', locale, timeZone).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

/** "14 September 2026" */
export function formatLongDate(iso: string, locale: string, timeZone?: string): string {
  const date = safeDate(iso);
  if (date === null) return iso;
  try {
    return dateFormatter('longDate', locale, timeZone).format(date);
  } catch {
    return iso.slice(0, 10);
  }
}

/** "09:30" */
export function formatTime(iso: string, locale: string, timeZone?: string): string {
  const date = safeDate(iso);
  if (date === null) return iso;
  try {
    return dateFormatter('time', locale, timeZone).format(date);
  } catch {
    return iso.slice(11, 16);
  }
}

/** "Mon 14 Sep, 09:30" — the appointment card's line. */
export function formatDateTime(iso: string, locale: string, timeZone?: string): string {
  return `${formatDate(iso, locale, timeZone)}, ${formatTime(iso, locale, timeZone)}`;
}

/**
 * A usable IANA zone name, or null.
 *
 * Validated by asking `Intl` to build a formatter with it: a name this
 * runtime cannot format would otherwise throw at render time.
 */
export function usableTimeZone(zone: string | null | undefined): string | null {
  if (typeof zone !== 'string' || zone.trim() === '') return null;
  try {
    new Intl.DateTimeFormat('en', { timeZone: zone });
    return zone;
  } catch {
    return null;
  }
}

/**
 * The zone a hospital's times are shown in: the hospital's own, else the
 * platform's (`fallback`, the server's `clinicTimezone`), else null — which
 * the formatters read as "no zone supplied". The device's zone is never
 * business truth and is not chosen here.
 */
export function resolveHospitalZone(
  hospitalZone: string | null | undefined,
  fallback: string | null | undefined,
): string | null {
  return usableTimeZone(hospitalZone) ?? usableTimeZone(fallback);
}

/**
 * Whether a zone is the one this device is already in.
 *
 * Used to decide whether to SAY that a time is the clinic's. When the
 * two agree — which they do for most patients, most of the time — the
 * note is noise; when they do not, its absence is the defect.
 */
export function isDeviceTimeZone(timeZone: string | null): boolean {
  if (timeZone === null) return true;
  try {
    return new Intl.DateTimeFormat().resolvedOptions().timeZone === timeZone;
  } catch {
    return true;
  }
}

/**
 * Midnight at the start of a date, in a named zone or the device's own.
 *
 * The relative hint is about CALENDAR days, not about elapsed hours, and
 * the two disagree exactly where it matters most: at 22:00, an
 * appointment at 09:00 the next morning is eleven hours away, which
 * rounds to zero — so the card used to say "today" about tomorrow. The
 * previous rule ("round rather than truncate") was written to stop the
 * opposite error and only ever half-worked, because no amount of
 * rounding turns an elapsed-time question into a calendar one.
 *
 * This is device-local arithmetic on the device's own clock, which is
 * what the hint has always been. It is not a clinic rule: the timezone
 * note above still stands, and nothing here computes a slot, an opening
 * hour or a DST boundary.
 */
function startOfLocalDay(date: Date, timeZone?: string): number {
  if (timeZone !== undefined) {
    try {
      // `en-CA` is ISO order — `2026-09-14` — which is the cheapest way
      // to ask `Intl` "what calendar date is this instant, there?".
      // Both ends of the comparison go through the same conversion, so
      // the difference is exact days in that zone.
      const day = dateFormatter('calendarDay', 'en-CA', timeZone).format(date);
      const parsed = Date.parse(`${day}T00:00:00Z`);
      if (!Number.isNaN(parsed)) return parsed;
    } catch {
      // An unknown zone name. Fall through to the device's.
    }
  }
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** How far a zone's wall clock is ahead of UTC at an instant, in ms. */
function zoneOffsetMs(instant: number, timeZone: string): number {
  const parts = dateFormatter('wallClock', 'en-CA', timeZone).formatToParts(new Date(instant));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const hour = part('hour');
  const asUtc = Date.UTC(
    part('year'),
    part('month') - 1,
    part('day'),
    hour === 24 ? 0 : hour,
    part('minute'),
    part('second'),
  );
  if (Number.isNaN(asUtc)) throw new RangeError('unreadable wall clock');
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * The instant a calendar day begins, `offsetDays` after today's, in a
 * named zone — or the device's when the zone is null or unknown.
 *
 * Used to choose which day to ASK the server about (the booking date
 * strip and its slot window), never to decide what is bookable. "Today"
 * is a question about the clinic's zone (R-12): a patient travelling two
 * zones away still books the clinic's Tuesday. The offset is read twice
 * so a day that starts beside a DST change lands on its real midnight.
 */
export function startOfDayIn(
  offsetDays: number,
  timeZone: string | null,
  now: Date = new Date(),
): Date {
  if (timeZone !== null) {
    try {
      const day = dateFormatter('calendarDay', 'en-CA', timeZone).format(now);
      const wall = Date.parse(`${day}T00:00:00Z`) + offsetDays * 86_400_000;
      if (!Number.isNaN(wall)) {
        const first = wall - zoneOffsetMs(wall, timeZone);
        const second = wall - zoneOffsetMs(first, timeZone);
        // Where the clinic's midnight does not exist (clocks jump 00:00 ->
        // 01:00) and the zone is west of UTC, `second` reads as 23:00 on the
        // PREVIOUS day there; `first` is then the jump itself, the first
        // instant of the target day. Take the earlier candidate that is on
        // the target day.
        const target = new Date(wall).toISOString().slice(0, 10);
        const onTarget = (instant: number) =>
          dateFormatter('calendarDay', 'en-CA', timeZone).format(new Date(instant)) === target;
        const candidates = [second, first].filter(onTarget).sort((x, y) => x - y);
        return new Date(candidates[0] ?? second);
      }
    } catch {
      // An unknown zone name, or no `formatToParts`. Fall through to the device's.
    }
  }
  const date = new Date(now);
  date.setDate(date.getDate() + offsetDays);
  date.setHours(0, 0, 0, 0);
  return date;
}

/**
 * How many calendar days after today an instant falls, in a named zone
 * or the device's. `null` for an unreadable time.
 */
export function dayOffsetIn(
  iso: string,
  timeZone: string | null,
  now: Date = new Date(),
): number | null {
  const date = safeDate(iso);
  if (date === null) return null;
  const zone = timeZone ?? undefined;
  return Math.round((startOfLocalDay(date, zone) - startOfLocalDay(now, zone)) / 86_400_000);
}

/**
 * "in 3 days", "tomorrow", "2 weeks ago".
 *
 * Relative to the DEVICE clock, and used only for a human hint beside an
 * absolute time that is always also rendered. It is never the only
 * statement of when something is: a device with a wrong clock would
 * otherwise tell a patient their appointment is next week.
 *
 * `numeric: 'auto'` is what produces "today", "tomorrow" and "yesterday"
 * — in whichever language it was given. Those three were hard-coded in
 * English ahead of this call until 2026-09-12, on the argument that
 * `'auto'` is "not guaranteed to produce them in every locale". It does
 * in both of this app's, and the hard-coding guaranteed the opposite:
 * every appointment card in Arabic said "tomorrow".
 */
export function formatRelative(
  iso: string,
  locale: string,
  options: { readonly now?: Date; readonly timeZone?: string } = {},
): string {
  const date = safeDate(iso);
  if (date === null) return '';
  const now = options.now ?? new Date();
  // The hint and the absolute time beside it have to agree about which
  // day it is, so the hint counts days in whichever zone the absolute
  // time was rendered in.
  const days = Math.round(
    (startOfLocalDay(date, options.timeZone) - startOfLocalDay(now, options.timeZone)) / 86_400_000,
  );
  try {
    const relative = relativeFormatter(locale);
    if (Math.abs(days) < 30) return relative.format(days, 'day');
    return relative.format(Math.round(days / 30), 'month');
  } catch {
    // No `Intl` at all. English, and said so in `docs/ARCHITECTURE.md`:
    // the hint is decoration beside an absolute time that still renders.
    if (days === 0) return 'today';
    if (days === 1) return 'tomorrow';
    if (days === -1) return 'yesterday';
    return days > 0 ? `in ${days} days` : `${Math.abs(days)} days ago`;
  }
}
