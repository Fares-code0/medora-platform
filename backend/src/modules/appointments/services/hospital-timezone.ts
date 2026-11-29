/**
 * The IANA zone a hospital's payloads are served in (issue #77, audit R-07).
 *
 * `hospitals.timezone` defaults to `UTC` and the hospital write path validates
 * it, but a row written by hand or by an older release could hold a name this
 * runtime cannot format. The wire never carries one: an unusable value is
 * served as `UTC`, which is the value that makes a client render exactly what
 * the server stored (every timestamp on the wire is UTC).
 */
export function servedHospitalTimezone(stored: string | null | undefined): string {
  if (typeof stored !== 'string' || stored.length === 0) return 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: stored });
    return stored;
  } catch {
    return 'UTC';
  }
}
