import { formatDateWith, type TranslateFn } from '@/i18n';

/**
 * "12 min" · "1 h" · "1 h 5 min", every unit a message so word order and
 * digits follow the locale (the keys the Hospital Overview already uses).
 */
export function minutesLabel(t: TranslateFn, minutes: number): string {
  return t('admin.clinic.unit.minutes', { count: minutes });
}

/** "waiting now" · "waiting 12 min" · "waiting 1 h 5 min". */
export function waitingPhrase(t: TranslateFn, minutes: number): string {
  if (minutes <= 0) return t('admin.clinic.waiting.now');
  if (minutes < 60) return t('admin.clinic.waiting.minutes', { minutes: minutesLabel(t, minutes) });
  const hours = t('admin.clinic.unit.hours', { count: Math.floor(minutes / 60) });
  const rest = minutes % 60;
  return rest === 0
    ? t('admin.clinic.waiting.hours', { hours })
    : t('admin.clinic.waiting.hoursMinutes', { hours, minutes: minutesLabel(t, rest) });
}

/** A wall-clock time from an ISO instant, in the active locale; the raw text if unparseable. */
export function clockTime(iso: string): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : formatDateWith(at, { hour: '2-digit', minute: '2-digit' });
}
