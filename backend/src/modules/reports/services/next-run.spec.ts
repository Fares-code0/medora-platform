import { describe, expect, it } from 'vitest';

import { nextRun } from './report-document.service';

const next = (frequency: 'daily' | 'weekly' | 'monthly', from: string): string =>
  nextRun(frequency, new Date(from)).toISOString();

describe('nextRun — a monthly schedule stays inside the next month', () => {
  it.each([
    ['2026-01-31T09:00:00.000Z', '2026-02-28T09:00:00.000Z'],
    ['2028-01-31T09:00:00.000Z', '2028-02-29T09:00:00.000Z'],
    ['2026-03-31T09:00:00.000Z', '2026-04-30T09:00:00.000Z'],
    ['2026-12-31T23:59:59.000Z', '2027-01-31T23:59:59.000Z'],
    ['2026-09-18T14:32:07.000Z', '2026-10-18T14:32:07.000Z'],
  ])('%s → %s', (from, expected) => {
    expect(next('monthly', from)).toBe(expected);
  });

  it('leaves the fixed intervals as they are', () => {
    expect(next('daily', '2026-01-31T09:00:00.000Z')).toBe('2026-02-01T09:00:00.000Z');
    expect(next('weekly', '2026-01-31T09:00:00.000Z')).toBe('2026-02-07T09:00:00.000Z');
  });
});
