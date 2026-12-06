import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, stubApi } from '@/test/api-stub';

import {
  dayProblem,
  httpScheduleService,
  sameDay,
  toPutBody,
  toWorkingWeek,
  WEEKDAYS,
  type WorkingDay,
} from './schedule';

/** The working week over HTTP — API §18 (M23.3). */

afterEach(() => {
  vi.unstubAllGlobals();
});

function week(overrides: Partial<Record<string, Record<string, unknown>>> = {}) {
  return WEEKDAYS.map((day) => ({
    day,
    open: day !== 'Sun',
    startTime: '08:00',
    endTime: '16:00',
    breakLabel: day === 'Mon' ? 'Lunch 12-13' : null,
    ...overrides[day],
  }));
}

describe('toWorkingWeek', () => {
  it('reads seven rows, Monday first, whatever order they arrive in', () => {
    const rows = toWorkingWeek(envelope(week().reverse()));
    expect(rows.map((row) => row.day)).toEqual([...WEEKDAYS]);
    expect(rows[0]).toEqual({
      day: 'Mon',
      open: true,
      startTime: '08:00',
      endTime: '16:00',
      breakLabel: 'Lunch 12-13',
    });
  });

  it('refuses a week that is not seven distinct weekdays', () => {
    expect(() => toWorkingWeek(envelope(week().slice(0, 6)))).toThrow();
    expect(() => toWorkingWeek(envelope([...week().slice(0, 6), week()[0]]))).toThrow();
  });

  it('refuses an unreadable time, weekday or flag', () => {
    expect(() => toWorkingWeek(envelope(week({ Tue: { startTime: '8:00' } })))).toThrow();
    expect(() => toWorkingWeek(envelope(week({ Tue: { endTime: '24:00' } })))).toThrow();
    expect(() => toWorkingWeek(envelope(week({ Tue: { day: 'Monday' } })))).toThrow();
    expect(() => toWorkingWeek(envelope(week({ Tue: { open: 'yes' } })))).toThrow();
    expect(() => toWorkingWeek({ items: [] })).toThrow();
  });
});

describe('dayProblem', () => {
  const base: WorkingDay = {
    day: 'Mon',
    open: true,
    startTime: '08:00',
    endTime: '16:00',
    breakLabel: null,
  };

  it('mirrors the server: HH:MM, start before end, break at most 80 characters', () => {
    expect(dayProblem(base)).toBeNull();
    expect(dayProblem({ ...base, startTime: '' })).toBe('time');
    expect(dayProblem({ ...base, endTime: '25:00' })).toBe('time');
    expect(dayProblem({ ...base, startTime: '16:00' })).toBe('order');
    expect(dayProblem({ ...base, endTime: '07:59' })).toBe('order');
    expect(dayProblem({ ...base, breakLabel: 'x'.repeat(81) })).toBe('break');
  });

  it('treats a blank break and no break as the same', () => {
    expect(sameDay(base, { ...base, breakLabel: '' })).toBe(true);
    expect(sameDay(base, { ...base, open: false })).toBe(false);
  });
});

describe('httpScheduleService', () => {
  it('lists with GET and replaces with a PUT of all seven rows', async () => {
    const api = stubApi({
      'GET /administration/working-days': () => envelope(week()),
      'PUT /administration/working-days': () => envelope(week({ Tue: { open: false } })),
    });

    const rows = await httpScheduleService.list();
    const saved = await httpScheduleService.replace(
      rows.map((row) => (row.day === 'Tue' ? { ...row, open: false } : row)),
    );

    expect(saved.find((row) => row.day === 'Tue')?.open).toBe(false);
    const put = api.requests.find((request) => request.method === 'PUT');
    expect(put?.body).toHaveLength(7);
    expect((put?.body as WorkingDay[])[1]).toEqual({
      day: 'Tue',
      open: false,
      startTime: '08:00',
      endTime: '16:00',
      breakLabel: null,
    });
  });

  it('puts the rows in Monday-first order', () => {
    const rows = toWorkingWeek(envelope(week()));
    expect(toPutBody([...rows].reverse()).map((row) => row.day)).toEqual([...WEEKDAYS]);
  });
});
