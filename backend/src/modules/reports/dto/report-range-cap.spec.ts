/**
 * #273 — the custom report range is capped at 366 days, both picked dates
 * included (owner decision, 2026-12-13), on every route that resolves
 * `from`/`to` into a snapshot window: analytics, insights and CSV export.
 */
import { describe, expect, it } from 'vitest';

import {
  MAX_CUSTOM_RANGE_DAYS,
  analyticsQuerySchema,
  customRangeWithinCap,
  insightsQuerySchema,
} from './analytics.schema';
import { exportSchema, reportFiltersSchema } from './reports.schema';

describe('custom range cap (#273)', () => {
  it('is 366 days', () => {
    expect(MAX_CUSTOM_RANGE_DAYS).toBe(366);
  });

  it('counts both picked dates: 366 days pass, 367 do not', () => {
    expect(customRangeWithinCap({ from: '2025-01-01', to: '2026-01-01' })).toBe(true); // 366
    expect(customRangeWithinCap({ from: '2025-01-01', to: '2026-01-02' })).toBe(false); // 367
    expect(customRangeWithinCap({ from: '2024-01-01', to: '2024-12-31' })).toBe(true); // a leap year
    expect(customRangeWithinCap({ from: '2026-12-13', to: '2026-12-13' })).toBe(true); // one day
    expect(customRangeWithinCap({ from: '0001-01-01', to: '9999-12-31' })).toBe(false); // the issue's example
  });

  it('leaves a missing bound and a reversed range to the other rules', () => {
    expect(customRangeWithinCap({})).toBe(true);
    expect(customRangeWithinCap({ from: '2020-01-01' })).toBe(true);
    expect(customRangeWithinCap({ from: '2026-12-31', to: '2020-01-01' })).toBe(true);
  });

  const cases = [
    ['analytics', analyticsQuerySchema, { category: 'appointments', range: 'custom' }],
    ['insights', insightsQuerySchema, { range: 'custom' }],
    ['export', exportSchema, { category: 'appointments', format: 'csv', range: 'custom' }],
  ] as const;

  for (const [name, schema, base] of cases) {
    it(`${name}: refuses 367 days on \`to\`, accepts 366, and leaves presets alone`, () => {
      const over = schema.safeParse({ ...base, from: '2025-01-01', to: '2026-01-02' });
      expect(over.success).toBe(false);
      expect(over.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
        ['to', 'A custom range may span at most 366 days'],
      ]);

      expect(schema.safeParse({ ...base, from: '2025-01-01', to: '2026-01-01' }).success).toBe(true);
      expect(schema.safeParse({ ...base, range: 'year' }).success).toBe(true);
    });
  }

  it('saved report filters: refuses 367 days on `customTo`, accepts 366, and allows no range', () => {
    const filters = (customFrom: string | null, customTo: string | null) => ({
      category: 'appointments',
      range: 'custom',
      customFrom,
      customTo,
    });
    const over = reportFiltersSchema.safeParse(filters('2025-01-01', '2026-01-02'));
    expect(over.error?.issues.map((issue) => [issue.path.join('.'), issue.message])).toEqual([
      ['customTo', 'A custom range may span at most 366 days'],
    ]);
    expect(reportFiltersSchema.safeParse(filters('2025-01-01', '2026-01-01')).success).toBe(true);
    expect(reportFiltersSchema.safeParse(filters(null, null)).success).toBe(true);
    expect(reportFiltersSchema.safeParse(filters('2020-01-01', null)).success).toBe(true);
  });

  it('a reversed range still gets only the order message', () => {
    const reversed = analyticsQuerySchema.safeParse({
      category: 'appointments',
      range: 'custom',
      from: '2026-12-31',
      to: '2020-01-01',
    });
    expect(reversed.error?.issues.map((issue) => issue.message)).toEqual(['`from` must not be after `to`']);
  });
});

describe('insights holds a custom range to the same rules as analytics', () => {
  const issues = (query: Record<string, string>) =>
    insightsQuerySchema.safeParse(query).error?.issues.map((issue) => [issue.path.join('.'), issue.message]);

  it('needs both bounds', () => {
    const missing = [['from', 'A custom range requires both `from` and `to`']];
    expect(issues({ range: 'custom' })).toEqual(missing);
    expect(issues({ range: 'custom', from: '2026-01-01' })).toEqual(missing);
  });

  it('needs them in order, and on the calendar', () => {
    expect(issues({ range: 'custom', from: '2026-02-02', to: '2026-02-01' })).toEqual([
      ['from', '`from` must not be after `to`'],
    ]);
    expect(issues({ range: 'custom', from: '2026-02-01', to: '2026-02-30' })).toEqual([['to', 'Not a real date']]);
  });

  it('still accepts a preset, or no filter at all', () => {
    expect(issues({})).toBeUndefined();
    expect(issues({ range: 'quarter' })).toBeUndefined();
  });
});
