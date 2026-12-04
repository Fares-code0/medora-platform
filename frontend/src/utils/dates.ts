/**
 * Date formatting helpers — pure functions (FRONTEND_ARCHITECTURE §2).
 * All formatting goes through Intl; no date library until one is needed.
 */

import { formatLocale, formatRelative, formatRelativeNumeric, type Locale } from '@/i18n';

const DAY_MS = 86_400_000;

/**
 * "Mar 12, 2026" and "14:30", in the app's language with Latin digits — the
 * shared formatters from `@/i18n` (DEC-009), re-exported here for the call
 * sites that already import them from `utils`.
 */
export { formatDate, formatTime } from '@/i18n';

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/** Whole-day difference from today (negative = past). */
export function dayDiffFromToday(iso: string): number {
  return Math.round((startOfDay(new Date(iso)) - startOfDay(new Date())) / DAY_MS);
}

/**
 * Coarse relative day label: "Today", "Yesterday", "3 weeks ago",
 * "in 5 days"… Pair it with the absolute date so precision is never lost
 * (clinical rule: relative + absolute together).
 */
export function relativeDayLabel(iso: string): string {
  const diff = dayDiffFromToday(iso);
  if (diff === 0) return 'Today';
  if (diff === -1) return 'Yesterday';
  if (diff === 1) return 'Tomorrow';

  const abs = Math.abs(diff);
  const unit =
    abs >= 365
      ? ([Math.round(abs / 365), 'year'] as const)
      : abs >= 30
        ? ([Math.round(abs / 30), 'month'] as const)
        : abs >= 7
          ? ([Math.round(abs / 7), 'week'] as const)
          : ([abs, 'day'] as const);
  const phrase = `${String(unit[0])} ${unit[1]}${unit[0] === 1 ? '' : 's'}`;
  return diff < 0 ? `${phrase} ago` : `in ${phrase}`;
}

/**
 * `relativeDayLabel` in the app's language, with the same output in English:
 * "Today", "Yesterday", "Tomorrow" as words, every other distance as a number
 * ("1 week ago", "in 5 days") — never Intl's "last week" / "next month".
 * Arabic reads «اليوم», «أمس», «قبل 3 أسابيع» (Latin digits, DEC-009).
 */
export function localizedRelativeDayLabel(iso: string, locale: Locale = formatLocale()): string {
  const diff = dayDiffFromToday(iso);
  if (Math.abs(diff) <= 1) {
    // The word form ("today"), capitalised for languages with case because
    // the label stands alone — as "Today" always did.
    const word = formatRelative(diff, 'day', locale);
    return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
  }
  const abs = Math.abs(diff);
  const [amount, unit]: readonly [number, Intl.RelativeTimeFormatUnit] =
    abs >= 365
      ? [Math.round(abs / 365), 'year']
      : abs >= 30
        ? [Math.round(abs / 30), 'month']
        : abs >= 7
          ? [Math.round(abs / 7), 'week']
          : [abs, 'day'];
  return formatRelativeNumeric(diff < 0 ? -amount : amount, unit, locale);
}
