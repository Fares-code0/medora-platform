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
    expect(localizedRelativeDayLabel(daysFromNow(2))).toBe('In 2 days');
    // Same buckets as the English-only helper it sits beside.
    expect(relativeDayLabel(daysFromNow(-14))).toBe('2 weeks ago');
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
