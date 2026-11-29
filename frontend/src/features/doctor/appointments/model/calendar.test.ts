import { describe, expect, it } from 'vitest';

import { instantForWallClock } from './booking';
import { appointmentDateKey, groupByDate, slotAvailabilityFor, toDateKey } from './calendar';
import { MOCK_APPOINTMENTS } from './mock-data';
import type { Appointment } from './types';

/**
 * The reschedule and propose dialogs offer clinic-clock slots, so the day an
 * appointment falls on and the slot it blocks must be read on the clinic's
 * clock too (`clinicTimezone`, BR-DEC-005). Kiritimati is UTC+14 with no
 * daylight saving: on any CI machine's zone its wall clock is many hours away,
 * so a booking read on the device's clock lands on another slot, or another day.
 */

const ZONE = 'Pacific/Kiritimati';

function bookedAt(date: string, time: string): Appointment {
  const instant = instantForWallClock(date, time, ZONE);
  if (instant === null) throw new Error('no such wall time');
  return {
    ...(MOCK_APPOINTMENTS[0] as Appointment),
    id: 'APT-7001',
    status: 'confirmed',
    dateTime: instant.toISOString(),
  };
}

describe('clinic-clock day buckets and booked slots', () => {
  const booking = bookedAt('2099-10-06', '10:00');

  it('files a booking under its day on the clinic’s clock', () => {
    expect(appointmentDateKey(booking, ZONE)).toBe('2099-10-06');
    expect(groupByDate([booking], ZONE).get('2099-10-06')).toEqual([booking]);
  });

  it('marks the clinic-clock slot booked, and no other', () => {
    const slots = slotAvailabilityFor('2099-10-06', [booking], false, ZONE);
    const booked = slots.filter((slot) => slot.conflict).map((slot) => slot.time);
    expect(booked).toEqual(['10:00']);
    expect(slots.find((slot) => slot.time === '10:00')?.available).toBe(false);
  });

  it('reads the device’s clock, as before, when no zone is passed', () => {
    const instant = new Date(booking.dateTime);
    expect(appointmentDateKey(booking)).toBe(toDateKey(instant));
    const deviceSlot = `${String(instant.getHours()).padStart(2, '0')}:${
      instant.getMinutes() < 30 ? '00' : '30'
    }`;
    const booked = slotAvailabilityFor('2099-10-06', [booking], false)
      .filter((slot) => slot.conflict)
      .map((slot) => slot.time);
    // Only a slot within 09:00–16:30 can show; the device reading is kept.
    expect(booked).toEqual(booked.length === 0 ? [] : [deviceSlot]);
  });
});
