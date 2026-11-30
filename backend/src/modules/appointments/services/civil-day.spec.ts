import { describe, expect, it } from 'vitest';

import { addCivilDays, clinicDayBounds, startOfCivilDate, startOfCivilDay } from './civil-day';

const iso = (d: Date): string => d.toISOString();

describe('startOfCivilDate', () => {
  it('is local midnight in a zone without DST', () => {
    expect(iso(startOfCivilDate('2026-06-10', 'Europe/Istanbul'))).toBe('2026-06-09T21:00:00.000Z');
    expect(iso(startOfCivilDate('2026-06-10', 'Asia/Tokyo'))).toBe('2026-06-09T15:00:00.000Z');
    expect(iso(startOfCivilDate('2026-06-10', 'UTC'))).toBe('2026-06-10T00:00:00.000Z');
  });

  it('takes the first instant of the day when local midnight does not exist', () => {
    // America/Santiago springs forward at 24:00 -> 01:00 on 2026-09-06.
    const start = startOfCivilDate('2026-09-06', 'America/Santiago');
    expect(iso(start)).toBe('2026-09-06T04:00:00.000Z'); // 01:00 local (UTC-3)
    // One millisecond earlier is still the previous civil day.
    expect(iso(startOfCivilDate('2026-09-05', 'America/Santiago'))).toBe('2026-09-05T04:00:00.000Z');
    // America/Havana, 2026-03-08: 00:00 -> 01:00.
    expect(iso(startOfCivilDate('2026-03-08', 'America/Havana'))).toBe('2026-03-08T05:00:00.000Z');
  });
});

describe('clinicDayBounds across DST', () => {
  it('America/New_York spring-forward day is 23 hours', () => {
    const b = clinicDayBounds('America/New_York', new Date('2026-03-08T15:00:00.000Z'));
    expect(iso(b.todayStart)).toBe('2026-03-08T05:00:00.000Z');
    expect(iso(b.todayEnd)).toBe('2026-03-09T04:00:00.000Z');
    expect(b.todayEnd.getTime() - b.todayStart.getTime()).toBe(23 * 3_600_000);
    // The week is the 7 civil days 03-02 .. 03-08 (starts 03-02 00:00 EST).
    expect(iso(b.weekStart)).toBe('2026-03-02T05:00:00.000Z');
  });

  it('America/New_York fall-back day is 25 hours', () => {
    const b = clinicDayBounds('America/New_York', new Date('2026-11-01T15:00:00.000Z'));
    expect(iso(b.todayStart)).toBe('2026-11-01T04:00:00.000Z');
    expect(iso(b.todayEnd)).toBe('2026-11-02T05:00:00.000Z');
    expect(b.todayEnd.getTime() - b.todayStart.getTime()).toBe(25 * 3_600_000);
    expect(iso(b.weekStart)).toBe('2026-10-26T04:00:00.000Z');
  });

  it('the day after a change is not shifted by the previous 24h arithmetic', () => {
    const b = clinicDayBounds('America/New_York', new Date('2026-03-09T15:00:00.000Z'));
    expect(iso(b.todayStart)).toBe('2026-03-09T04:00:00.000Z');
    expect(iso(b.todayEnd)).toBe('2026-03-10T04:00:00.000Z');
  });

  it('America/Santiago: the day without a midnight starts at 01:00 and stays on its own date', () => {
    const b = clinicDayBounds('America/Santiago', new Date('2026-09-06T15:00:00.000Z'));
    expect(iso(b.todayStart)).toBe('2026-09-06T04:00:00.000Z');
    expect(iso(b.todayEnd)).toBe('2026-09-07T03:00:00.000Z');
    expect(iso(b.weekStart)).toBe('2026-08-31T04:00:00.000Z');
  });

  it('Europe/London BST change (2026-03-29 is 23h, 2026-10-25 is 25h)', () => {
    const spring = clinicDayBounds('Europe/London', new Date('2026-03-29T12:00:00.000Z'));
    expect(iso(spring.todayStart)).toBe('2026-03-29T00:00:00.000Z');
    expect(iso(spring.todayEnd)).toBe('2026-03-29T23:00:00.000Z');
    const autumn = clinicDayBounds('Europe/London', new Date('2026-10-25T12:00:00.000Z'));
    expect(iso(autumn.todayStart)).toBe('2026-10-24T23:00:00.000Z');
    expect(iso(autumn.todayEnd)).toBe('2026-10-26T00:00:00.000Z');
  });

  it('Europe/Istanbul (no DST) is always 24 hours; the day follows the local date', () => {
    // 22:30 UTC on the 9th is already the 10th in Istanbul (UTC+3).
    const b = clinicDayBounds('Europe/Istanbul', new Date('2026-06-09T22:30:00.000Z'));
    expect(iso(b.todayStart)).toBe('2026-06-09T21:00:00.000Z');
    expect(iso(b.todayEnd)).toBe('2026-06-10T21:00:00.000Z');
    expect(iso(b.weekStart)).toBe('2026-06-03T21:00:00.000Z');
  });

  it('startOfCivilDay agrees with startOfCivilDate', () => {
    const now = new Date('2026-11-01T06:30:00.000Z');
    expect(iso(startOfCivilDay(now, 'America/New_York'))).toBe('2026-11-01T04:00:00.000Z');
  });
});

describe('addCivilDays', () => {
  it('crosses month and year ends', () => {
    expect(addCivilDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addCivilDays('2026-03-01', -6)).toBe('2026-02-23');
  });
});
