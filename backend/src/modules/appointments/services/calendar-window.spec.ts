import { describe, expect, it } from 'vitest';

import type { AppointmentListQuery } from '../dto/appointment.schema';

import { calendarWindow } from './appointment.service';

/**
 * D8: the book's day / week / month windows are civil days in the hospital's
 * zone, not UTC days, and survive DST (23- and 25-hour days).
 */
const query = (view: AppointmentListQuery['view'], date?: string): AppointmentListQuery =>
  ({ view, date: date === undefined ? undefined : new Date(`${date}T00:00:00Z`) }) as AppointmentListQuery;

describe('calendarWindow (D8)', () => {
  it('a day view is the hospital-local day, not the UTC day', () => {
    const tokyo = calendarWindow(query('day', '2026-12-01'), 'Asia/Tokyo');
    // 2026-12-01 00:00 in Tokyo (UTC+9) is 2026-11-30 15:00 UTC.
    expect(tokyo.from?.toISOString()).toBe('2026-11-30T15:00:00.000Z');
    expect(tokyo.to?.toISOString()).toBe('2026-12-01T15:00:00.000Z');

    const istanbul = calendarWindow(query('day', '2026-12-01'), 'Europe/Istanbul');
    expect(istanbul.from?.toISOString()).toBe('2026-11-30T21:00:00.000Z');
  });

  it('a full datetime anchors on its civil date in the hospital zone, not its UTC date', () => {
    // 2026-11-30T01:00+03:00 is 2026-11-29T22:00Z: UTC says the 29th, Istanbul the 30th.
    const full = { view: 'day', date: new Date('2026-11-30T01:00:00+03:00') } as AppointmentListQuery;
    const window = calendarWindow(full, 'Europe/Istanbul');
    expect(window.from?.toISOString()).toBe('2026-11-29T21:00:00.000Z');
    expect(window.to?.toISOString()).toBe('2026-11-30T21:00:00.000Z');
  });

  it('defaults to today in the hospital zone', () => {
    // 2026-12-01 20:00 UTC is already 2026-12-02 in Tokyo.
    const now = new Date('2026-12-01T20:00:00Z');
    const window = calendarWindow(query('day'), 'Asia/Tokyo', now);
    expect(window.from?.toISOString()).toBe('2026-12-01T15:00:00.000Z');
  });

  it('a week runs local Monday to Monday', () => {
    // 2026-12-03 is a Thursday.
    const window = calendarWindow(query('week', '2026-12-03'), 'Europe/London');
    expect(window.from?.toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(window.to?.toISOString()).toBe('2026-12-07T00:00:00.000Z');
  });

  it('a spring-forward day is 23 hours long, not 24', () => {
    const window = calendarWindow(query('day', '2026-03-08'), 'America/New_York');
    expect(window.from?.toISOString()).toBe('2026-03-08T05:00:00.000Z');
    expect(window.to?.toISOString()).toBe('2026-03-09T04:00:00.000Z');
  });

  it('a month view spans local month boundaries, across a DST change', () => {
    const window = calendarWindow(query('month', '2026-10-15'), 'Europe/London');
    expect(window.from?.toISOString()).toBe('2026-09-30T23:00:00.000Z'); // BST
    expect(window.to?.toISOString()).toBe('2026-11-01T00:00:00.000Z'); // GMT
  });

  it('a list view passes from/to through unchanged', () => {
    const from = new Date('2026-01-01T00:00:00Z');
    const window = calendarWindow({ view: 'list', from } as AppointmentListQuery, 'Asia/Tokyo');
    expect(window.from).toBe(from);
  });
});
