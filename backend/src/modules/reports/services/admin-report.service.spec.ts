import { describe, expect, it } from 'vitest';

import { adminReportQuerySchema } from '../dto/admin-report.schema';
import { bucketsOf, bucketUnit } from './admin-report.service';

/** #289 — the range rules and the bounded buckets of the administrator reports. */
describe('administrator report range', () => {
  const accepts = (from: unknown, to: unknown) => adminReportQuerySchema.safeParse({ from, to }).success;

  it('needs both days, in order, at most 366 of them (#273)', () => {
    expect(accepts('2026-01-01', '2026-01-01')).toBe(true);
    expect(accepts('2025-01-01', '2026-01-01')).toBe(true); // 366
    expect(accepts('2025-01-01', '2026-01-02')).toBe(false); // 367
    expect(accepts('2026-01-02', '2026-01-01')).toBe(false);
    expect(accepts('2026-01-01', undefined)).toBe(false);
    expect(accepts(undefined, '2026-01-01')).toBe(false);
  });

  it.each(['2026-02-30', '2026-13-01', '0000-01-01', '2026-1-1', 'yesterday', ''])(
    'refuses %j, which PostgreSQL could not read as a day',
    (day) => {
      expect(accepts(day, day)).toBe(false);
    },
  );

  it('keeps no filter but the range', () => {
    expect(
      adminReportQuerySchema.parse({ from: '2026-01-01', to: '2026-01-02', hospitalId: 'x', doctorId: 'y', gender: 'male' }),
    ).toEqual({ from: '2026-01-01', to: '2026-01-02' });
  });
});

describe('administrator report buckets', () => {
  it('are days up to 62, months beyond', () => {
    expect(bucketUnit('2026-01-01', '2026-03-03')).toBe('day'); // 62
    expect(bucketUnit('2026-01-01', '2026-03-04')).toBe('month'); // 63
    expect(bucketsOf('2026-02-27', '2026-03-02', 'day')).toEqual(['2026-02-27', '2026-02-28', '2026-03-01', '2026-03-02']);
    expect(bucketsOf('2025-11-30', '2026-02-01', 'month')).toEqual(['2025-11', '2025-12', '2026-01', '2026-02']);
  });

  it('never exceed 62 days or 13 months', () => {
    expect(bucketsOf('2026-01-01', '2026-03-03', 'day')).toHaveLength(62);
    expect(bucketsOf('2025-01-31', '2026-01-31', 'month')).toHaveLength(13);
  });
});
