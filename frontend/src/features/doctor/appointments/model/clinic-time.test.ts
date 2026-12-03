import { describe, expect, it } from 'vitest';

import { appointmentOwnDateKey, groupByOwnDate } from './calendar';
import {
  appointmentZone,
  formatAppointmentDate,
  formatAppointmentTime,
  isPlatformTime,
} from './clinic-time';

/**
 * An appointment's times are read in its OWN hospital's zone (#101, D8), not
 * the browser's and not the doctor's current employment's.
 */

const NY = 'America/New_York';

describe('appointmentZone', () => {
  it('prefers the appointment’s own usable zone over the fallback', () => {
    expect(appointmentZone({ timezone: NY }, 'Asia/Riyadh')).toBe(NY);
  });

  it('falls back when the appointment names none, or an unusable one', () => {
    expect(appointmentZone({}, 'Asia/Riyadh')).toBe('Asia/Riyadh');
    expect(appointmentZone({ timezone: 'Not/AZone' }, 'Asia/Riyadh')).toBe('Asia/Riyadh');
    expect(appointmentZone({}, null)).toBeNull();
  });
});

describe('formatting in the appointment’s own zone', () => {
  const instant = '2099-10-09T08:00:00.000Z';

  it('shows one instant at two hospitals as two wall clocks', () => {
    expect(formatAppointmentTime({ dateTime: instant, timezone: 'Asia/Dubai' }, null)).toBe(
      '12:00',
    );
    expect(formatAppointmentTime({ dateTime: instant, timezone: NY }, null)).toBe('04:00');
  });

  it('crosses the date line with the zone', () => {
    const late = '2099-10-09T23:30:00.000Z';
    expect(formatAppointmentDate({ dateTime: late, timezone: 'Pacific/Kiritimati' }, null)).toMatch(
      /10/,
    );
    expect(formatAppointmentTime({ dateTime: late, timezone: 'Pacific/Kiritimati' }, null)).toBe(
      '13:30',
    );
  });

  describe('a daylight-saving day (America/New_York, 2026-03-08, a 23-hour day)', () => {
    it('reads 06:30Z as 01:30 EST and 07:30Z as 03:30 EDT: 02:xx never exists', () => {
      expect(
        formatAppointmentTime({ dateTime: '2026-03-08T06:30:00.000Z', timezone: NY }, null),
      ).toBe('01:30');
      expect(
        formatAppointmentTime({ dateTime: '2026-03-08T07:30:00.000Z', timezone: NY }, null),
      ).toBe('03:30');
    });

    it('keeps 23:30 EDT on 2026-03-08 even though it is already the 9th in UTC', () => {
      const lateEvening = { dateTime: '2026-03-09T03:30:00.000Z', timezone: NY } as never;
      expect(appointmentOwnDateKey(lateEvening)).toBe('2026-03-08');
    });

    it('buckets the 23-hour day by the hospital’s civil day', () => {
      const make = (id: string, dateTime: string) =>
        ({ id, dateTime, timezone: NY }) as unknown as Parameters<typeof groupByOwnDate>[0][number];
      const groups = groupByOwnDate([
        make('a', '2026-03-08T05:00:00.000Z'), // 00:00 EST, the 8th
        make('b', '2026-03-09T03:59:00.000Z'), // 23:59 EDT, still the 8th
        make('c', '2026-03-09T04:00:00.000Z'), // 00:00 EDT, the 9th
      ]);
      expect(groups.get('2026-03-08')?.map((a) => a.id)).toEqual(['a', 'b']);
      expect(groups.get('2026-03-09')?.map((a) => a.id)).toEqual(['c']);
    });
  });

  it('groups one doctor’s two hospitals by each one’s own day', () => {
    const make = (id: string, timezone: string) =>
      ({ id, dateTime: '2099-10-09T22:30:00.000Z', timezone }) as unknown as Parameters<
        typeof groupByOwnDate
      >[0][number];
    // 22:30Z is still the 9th in New York and already the 10th in Dubai.
    const groups = groupByOwnDate([make('ny', NY), make('dxb', 'Asia/Dubai')]);
    expect(groups.get('2099-10-09')?.map((a) => a.id)).toEqual(['ny']);
    expect(groups.get('2099-10-10')?.map((a) => a.id)).toEqual(['dxb']);
  });
});

describe('isPlatformTime', () => {
  it('is true only for the platform fallback', () => {
    expect(isPlatformTime({ timezoneSource: 'platform_fallback' })).toBe(true);
    expect(isPlatformTime({ timezoneSource: 'hospital' })).toBe(false);
    expect(isPlatformTime({})).toBe(false);
  });
});
