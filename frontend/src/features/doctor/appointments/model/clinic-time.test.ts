import { describe, expect, it } from 'vitest';

import { dayDiffIn, formatTimeIn, relativeDayIn } from './clinic-time';
import { MOCK_APPOINTMENTS } from './mock-data';
import { summarizeAppointments } from './selectors';
import type { Appointment } from './types';

/**
 * PR #99 residual: "Today"/"Tomorrow" beside a date printed on the clinic's
 * wall clock must count days on that same clock, in the app's language.
 */

// 21:30 UTC on 5 Oct is 00:30 on 6 Oct in Gaza (UTC+3 in October).
const NOW = new Date('2099-10-05T12:00:00.000Z');
const LATE = '2099-10-05T21:30:00.000Z';

describe('dayDiffIn', () => {
  it('counts civil days on the given zone, not the device', () => {
    expect(dayDiffIn(LATE, 'UTC', NOW)).toBe(0);
    expect(dayDiffIn(LATE, 'Asia/Gaza', NOW)).toBe(1);
  });
});

describe('relativeDayIn', () => {
  it('says Today or Tomorrow on the clinic calendar', () => {
    expect(relativeDayIn(LATE, 'UTC', NOW, 'en')).toBe('Today');
    expect(relativeDayIn(LATE, 'Asia/Gaza', NOW, 'en')).toBe('Tomorrow');
  });

  it('keeps weeks, months and the past', () => {
    expect(relativeDayIn('2099-10-19T12:00:00.000Z', 'UTC', NOW, 'en')).toBe('In 2 weeks');
    expect(relativeDayIn('2099-10-02T12:00:00.000Z', 'UTC', NOW, 'en')).toBe('3 days ago');
  });

  it('is in the app language, with Latin digits', () => {
    expect(relativeDayIn(LATE, 'Asia/Gaza', NOW, 'ar')).toBe('غدًا');
    expect(relativeDayIn('2099-10-08T12:00:00.000Z', 'UTC', NOW, 'ar')).toMatch(/3/);
    expect(relativeDayIn(LATE, 'Asia/Gaza', NOW, 'fr')).toBe('Demain');
  });
});

describe('summarizeAppointments — "Today" in the clinic zone', () => {
  const late: Appointment = {
    ...(MOCK_APPOINTMENTS[0] as Appointment),
    dateTime: LATE,
    status: 'confirmed',
  };

  it('counts a visit after the clinic midnight as upcoming, not today', () => {
    expect(summarizeAppointments([late], 'UTC', NOW)).toMatchObject({ today: 1, upcoming: 0 });
    expect(summarizeAppointments([late], 'Asia/Gaza', NOW)).toMatchObject({
      today: 0,
      upcoming: 1,
    });
  });

  it("prefers the appointment's own hospital zone when it carries one (#101)", () => {
    expect(summarizeAppointments([{ ...late, timeZone: 'Asia/Gaza' }], 'UTC', NOW)).toMatchObject({
      today: 0,
      upcoming: 1,
    });
  });
});

describe('formatTimeIn', () => {
  it('prints a just-after-midnight time as 00:30, never 24:30 (h23, not ICU h24)', () => {
    // Asia/Riyadh is a fixed UTC+3; Node 20's ICU turned `hour12: false` into h24.
    expect(formatTimeIn('2099-10-05T21:30:00.000Z', 'Asia/Riyadh')).toBe('00:30');
    expect(formatTimeIn('2099-10-05T21:00:00.000Z', 'UTC')).toBe('21:00');
  });
});
