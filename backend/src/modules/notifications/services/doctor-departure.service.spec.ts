import { describe, expect, it } from 'vitest';

import { departureBody, type LeftAppointment } from './doctor-departure.service';
import { pushText } from './notification-delivery.service';

const NOW = new Date('2027-01-02T10:00:00.000Z');

const at = (publicId: string, startsAt: string, status: LeftAppointment['status'] = 'CONFIRMED'): LeftAppointment => ({
  publicId,
  startsAt: new Date(startsAt),
  endsAt: new Date(Date.parse(startsAt) + 30 * 60_000),
  status,
});

describe('departureBody', () => {
  it('counts and lists each appointment, on the clock of the hospital', () => {
    const rows = [
      at('APT-1', '2027-01-01T08:00:00.000Z', 'SCHEDULED'),
      at('APT-2', '2027-01-02T09:45:00.000Z'),
      at('APT-3', '2027-01-05T23:30:00.000Z', 'AWAITING_PATIENT'),
    ];
    expect(departureBody('Dr. Test', rows, 'Asia/Baghdad', NOW).split('\n')).toEqual([
      'Dr. Test no longer works at your hospital. 3 appointments still have this doctor.',
      'To come (2): assign another doctor to each, or cancel it.',
      // Under way: it has started, and is not over.
      '1. APT-2 · 2027-01-02 12:45 · confirmed',
      '2. APT-3 · 2027-01-06 02:30 · awaiting patient',
      'Time passed, never closed (1): check each.',
      '1. APT-1 · 2027-01-01 11:00 · scheduled',
      'Times are in Asia/Baghdad. Search the appointments for a reference to open it.',
    ]);
  });

  it('leaves none out, however many there are', () => {
    const rows = Array.from({ length: 1_500 }, (_, index) => at(`APT-${String(index)}`, '2027-02-01T08:00:00.000Z'));
    const lines = departureBody('Dr. Test', rows, 'UTC', NOW).split('\n');
    expect(lines[0]).toContain('1500 appointments');
    for (const { publicId } of rows) expect(lines.filter((line) => line.includes(` ${publicId} `))).toHaveLength(1);
  });

  it('says it of one', () => {
    expect(departureBody('Dr. Test', [at('APT-1', '2027-02-01T08:00:00.000Z')], 'UTC', NOW)).toMatch(
      /1 appointment still has this doctor/,
    );
  });

  it('is cut in a push message only, which opens the whole notice', () => {
    const rows = Array.from({ length: 200 }, (_, index) => at(`APT-${String(index)}`, '2027-02-01T08:00:00.000Z'));
    const body = departureBody('د. اختبار', rows, 'UTC', NOW);
    expect(Buffer.byteLength(pushText(body))).toBeLessThan(2_500);
    expect(pushText(body)).toMatch(/200 appointments[^]*…$/);
    expect(pushText('Short')).toBe('Short');
  });
});
