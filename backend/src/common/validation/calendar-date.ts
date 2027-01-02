import { z } from 'zod';

import { isDatabaseInstant } from './database-instant';

/**
 * A `YYYY-MM-DD` that exists on the calendar.
 *
 * The shape alone lets `2026-13-45` through to an Invalid Date (a 500 at the
 * database), and JavaScript reads `2026-02-30` as 2 March, which would be
 * stored as a date nobody sent. Hence the round trip. PostgreSQL's `date` has
 * no year 0000.
 */
export const calendarDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD')
  .refine((value) => {
    const at = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(at.getTime()) && at.toISOString().slice(0, 10) === value && value >= '0001';
  }, 'Not a real date');

/**
 * A date or a date-time in a request body, as a `Date`.
 *
 * It must be a string: `z.coerce.date()` alone reads `null` as 1 January 1970.
 * Its calendar day must exist: `2026-02-30` would be stored as 2 March.
 */
export const bodyDate = z
  .string()
  .describe('An ISO 8601 date or date-time')
  .refine((value) => {
    // Other text, such as `02/30/2026` or `2026-2-30`, would go to JavaScript's
    // lenient parser and be stored as a date nobody sent.
    const day = /^(\d{4}-\d{2}-\d{2})(?:T|$)/.exec(value)?.[1];
    return day !== undefined && calendarDate.safeParse(day).success;
  }, 'Not a real date')
  .pipe(z.coerce.date())
  .refine(isDatabaseInstant, 'Not a real date');
