import { afterEach, describe, expect, it } from 'vitest';

import { setFormatLocale } from '@/i18n';

import { localizedRelativeDayLabel, relativeDayLabel } from './dates';

/**
 * `localizedRelativeDayLabel` — the relative day the notifications screens
 * show beside an absolute date, in the app's language. `relativeDayLabel`
 * stays English-only for the call sites that have not moved yet.
 */

function daysFromNow(days: number): string {
  const date = new Date();
  date.setHours(12, 0, 0, 0);
  date.setDate(date.getDate() + days);
  return date.toISOString();
}

afterEach(() => {
  setFormatLocale('en');
});

describe('localizedRelativeDayLabel', () => {
  it('matches the English buckets, capitalised to stand alone', () => {
    setFormatLocale('en');
    expect(localizedRelativeDayLabel(daysFromNow(0))).toBe('Today');
    expect(localizedRelativeDayLabel(daysFromNow(-1))).toBe('Yesterday');
    expect(localizedRelativeDayLabel(daysFromNow(-3))).toBe('3 days ago');
    expect(localizedRelativeDayLabel(daysFromNow(-14))).toBe('2 weeks ago');
    expect(localizedRelativeDayLabel(daysFromNow(2))).toBe('in 2 days');
  });

  it('prints exactly what the English-only helper printed, at every bucket edge', () => {
    // Intl's `numeric: 'auto'` would say "last week" / "next month" here;
    // the notifications screens said "1 week ago", and still do.
    setFormatLocale('en');
    for (const days of [0, -1, 1, -2, -6, -7, -8, -13, -29, -30, -45, -364, -365, -800, 7, 30, 365]) {
      expect(localizedRelativeDayLabel(daysFromNow(days)), `${String(days)} days`).toBe(
        relativeDayLabel(daysFromNow(days)),
      );
    }
  });

  it('speaks Arabic with Latin digits (DEC-009)', () => {
    setFormatLocale('ar');
    expect(localizedRelativeDayLabel(daysFromNow(0))).toBe('اليوم');
    expect(localizedRelativeDayLabel(daysFromNow(-1))).toBe('أمس');
    const threeDays = localizedRelativeDayLabel(daysFromNow(-3));
    expect(threeDays).toMatch(/3/);
    expect(threeDays).not.toMatch(/[A-Za-z٠-٩]/);
  });
});
