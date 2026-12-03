import { formatDateWith, isUsableTimeZone } from '@/i18n';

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

/** "14:30" in `zone` — 24-hour, as `formatTime`. */
export function formatTimeIn(value: string | Date, zone: string | null): string {
  return formatDateWith(
    value,
    withZone({ hour: '2-digit', minute: '2-digit', hour12: false }, zone),
  );
}

/**
 * The zone an appointment's times are read in: its own hospital's
 * (`timezone`, #101 D8) when the server named a usable one, else `fallback`
 * (the clinic's, or `null` for the device's) — a legacy row or an older server.
 */
export function appointmentZone(
  appointment: { readonly timezone?: string | undefined },
  fallback: string | null,
): string | null {
  const own = appointment.timezone;
  return own !== undefined && isUsableTimeZone(own) ? own : fallback;
}

/** The appointment's date in its own zone. */
export function formatAppointmentDate(
  appointment: { readonly dateTime: string; readonly timezone?: string | undefined },
  fallback: string | null,
): string {
  return formatDateIn(appointment.dateTime, appointmentZone(appointment, fallback));
}

/** The appointment's time in its own zone. */
export function formatAppointmentTime(
  appointment: { readonly dateTime: string; readonly timezone?: string | undefined },
  fallback: string | null,
): string {
  return formatTimeIn(appointment.dateTime, appointmentZone(appointment, fallback));
}

/** True when the server could only offer the platform's zone, not the hospital's. */
export function isPlatformTime(appointment: {
  readonly timezoneSource?: string | undefined;
}): boolean {
  return appointment.timezoneSource === 'platform_fallback';
}
