import { describe, expect, it } from 'vitest';

import { civilDateAsUtcMidnight } from './patient-booking.service';

/** D8: "valid today" for the insurance check is the booking hospital's civil day. */
describe('civilDateAsUtcMidnight', () => {
  const instant = new Date('2026-06-09T22:30:00.000Z');

  it('is the hospital-local date as a UTC midnight', () => {
    expect(civilDateAsUtcMidnight(instant, 'Asia/Tokyo').toISOString()).toBe('2026-06-10T00:00:00.000Z');
    expect(civilDateAsUtcMidnight(instant, 'Europe/Istanbul').toISOString()).toBe('2026-06-10T00:00:00.000Z');
    expect(civilDateAsUtcMidnight(instant, 'Europe/London').toISOString()).toBe('2026-06-09T00:00:00.000Z');
    expect(civilDateAsUtcMidnight(instant, 'America/New_York').toISOString()).toBe('2026-06-09T00:00:00.000Z');
  });

  it('differs from the UTC day near the hospital midnight', () => {
    // A policy valid until 2026-06-09 has expired in Tokyo at 07:30 on the 10th.
    const validUntil = new Date('2026-06-09T00:00:00.000Z');
    expect(civilDateAsUtcMidnight(instant, 'Asia/Tokyo').getTime()).toBeGreaterThan(validUntil.getTime());
    expect(civilDateAsUtcMidnight(instant, 'UTC').getTime()).toBe(validUntil.getTime());
  });
});
