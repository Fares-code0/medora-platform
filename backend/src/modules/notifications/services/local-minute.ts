/** `2026-12-31 08:00` on the wall clock of `timeZone`; two of them compare as text. */
export function localMinute(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }).format(at);
}
