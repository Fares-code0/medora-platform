import { z } from 'zod';

/**
 * A `YYYY-MM-DD` that exists on the calendar.
 *
 * The shape alone lets `2026-13-45` through to an Invalid Date (a 500 at the
 * database), and JavaScript reads `2026-02-30` as 2 March, which would be
 * stored as a date nobody sent. Hence the round trip.
 */
export const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((value) => {
    const at = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value;
  }, 'Not a real date');
