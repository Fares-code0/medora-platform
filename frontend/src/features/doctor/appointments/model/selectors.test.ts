import { describe, expect, it } from 'vitest';

import { filterAppointments, summarizeAppointments } from './selectors';
import type { Appointment } from './types';

/** The list filters and "today" follow the same own-zone day the table shows (#101 D8). */

const base = {
  id: 'APT-1',
  patient: { id: 'P', name: 'N', mrn: 'M', phone: '1', age: 1, gender: 'female' },
  durationMin: 30,
  visitType: 'v',
  department: 'd',
  doctor: 'dr',
  status: 'scheduled',
  priority: 'normal',
  isNewPatient: false,
  isFollowUp: false,
  reason: 'r',
  notes: null,
} as unknown as Appointment;

const NO_FILTERS = {} as never;

describe('filterAppointments by date', () => {
  // 2026-03-09T03:30Z is 23:30 on the 8th in New York, already the 9th in UTC.
  const lateNy = { ...base, dateTime: '2026-03-09T03:30:00.000Z', timeZone: 'America/New_York' };

  it('keeps an appointment on the day its own zone shows', () => {
    expect(
      filterAppointments([lateNy], '', { from: '2026-03-08', to: '2026-03-08' } as never, null),
    ).toHaveLength(1);
    expect(
      filterAppointments([lateNy], '', { from: '2026-03-09', to: '2026-03-09' } as never, null),
    ).toHaveLength(0);
  });

  it('reads one that names no zone in the fallback zone', () => {
    const bare = { ...base, dateTime: '2026-03-09T03:30:00.000Z' };
    expect(
      filterAppointments(
        [bare],
        '',
        { from: '2026-03-08', to: '2026-03-08' } as never,
        'America/New_York',
      ),
    ).toHaveLength(1);
    expect(filterAppointments([bare], '', NO_FILTERS)).toHaveLength(1);
  });
});

describe('summarizeAppointments', () => {
  it('counts "today" on each appointment’s own civil day', () => {
    const now = Date.now();
    const iso = new Date(now).toISOString();
    // The same instant is "today" in both zones; a far-future one is not.
    const rows = [
      { ...base, id: 'a', dateTime: iso, timeZone: 'Pacific/Kiritimati' },
      { ...base, id: 'b', dateTime: iso, timeZone: 'Pacific/Pago_Pago' },
      { ...base, id: 'c', dateTime: '2099-01-01T00:00:00.000Z', timeZone: 'UTC' },
    ];
    expect(summarizeAppointments(rows).today).toBe(2);
  });
});
