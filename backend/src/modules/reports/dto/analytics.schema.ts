/**
 * Request validation for the analytics endpoint (API §12.1).
 *
 * M17.2 accepted only `category` and `range`, deliberately: a schema
 * that advertised filters nothing applied would be a promise the server
 * could not keep. **M21.1 completes the parameter list** — `custom` with
 * its bounds, `compare`, `gender` and `ageBand` — because the snapshot
 * behind them now exists.
 */

import { z } from 'zod';

import { calendarDate } from '../../../common/validation/calendar-date';

/** API §12.1's nine categories, verbatim from `ReportCategory`. */
export const REPORT_CATEGORY_VALUES = [
  'overview',
  'revenue',
  'patients',
  'appointments',
  'laboratory',
  'records',
  'pharmacy',
  'messages',
  'ai',
] as const;

/** §12.1's six ranges, verbatim from `DateRangeKey`. */
export const REPORT_RANGE_VALUES = ['today', 'week', 'month', 'quarter', 'year', 'custom'] as const;

/** `ReportFilters.gender` and `.age`, verbatim. */
export const GENDER_VALUES = ['all', 'female', 'male'] as const;
export const AGE_BAND_VALUES = ['all', '0-17', '18-39', '40-64', '65+'] as const;

/**
 * `YYYY-MM-DD`. A date, not an instant: the picker emits a day.
 *
 * Exported for `exportSchema`, which takes the same `from`/`to` into the
 * same snapshot and so needs the same rule.
 */
export const isoDate = calendarDate;

/**
 * The longest custom range, in days, counting both picked dates (#273): a
 * leap year, the longest preset (`year`). Owner decision, 2026-12-13.
 */
export const MAX_CUSTOM_RANGE_DAYS = 366;

/**
 * True unless both bounds are present and they span more than
 * `MAX_CUSTOM_RANGE_DAYS` days, both included. A reversed range is left to
 * the "`from` must not be after `to`" rule, so it gets that message.
 */
export function customRangeWithinCap(value: { readonly from?: string | undefined; readonly to?: string | undefined }): boolean {
  if (value.from === undefined || value.to === undefined) return true;
  const days = (Date.parse(`${value.to}T00:00:00Z`) - Date.parse(`${value.from}T00:00:00Z`)) / 86_400_000 + 1;
  return days <= MAX_CUSTOM_RANGE_DAYS;
}

/** The refinement's issue, shared so every route reports it the same way. */
export const CUSTOM_RANGE_CAP_ISSUE = {
  message: `A custom range may span at most ${MAX_CUSTOM_RANGE_DAYS} days`,
  path: ['to'],
};

const analyticsFilters = z.object({
  category: z.enum(REPORT_CATEGORY_VALUES),
  range: z.enum(REPORT_RANGE_VALUES).default('month'),
  from: isoDate.optional(),
  to: isoDate.optional(),
  compare: z
    .enum(['true', 'false'])
    .default('false')
    .transform((value) => value === 'true'),
  gender: z.enum(GENDER_VALUES).default('all'),
  ageBand: z.enum(AGE_BAND_VALUES).default('all'),
});

interface RangeFilters {
  readonly range: (typeof REPORT_RANGE_VALUES)[number];
  readonly from?: string | undefined;
  readonly to?: string | undefined;
}

/**
 * A custom range without bounds would silently become "this month", which is
 * a different report than the one the user asked for.
 */
const customRangeHasBounds = (value: RangeFilters): boolean =>
  value.range !== 'custom' || (value.from !== undefined && value.to !== undefined);
const CUSTOM_RANGE_BOUNDS_ISSUE = {
  message: 'A custom range requires both `from` and `to`',
  path: ['from'],
};

const rangeInOrder = (value: RangeFilters): boolean =>
  value.from === undefined || value.to === undefined || value.from <= value.to;
const RANGE_ORDER_ISSUE = { message: '`from` must not be after `to`', path: ['from'] };

export const analyticsQuerySchema = analyticsFilters
  .refine(customRangeHasBounds, CUSTOM_RANGE_BOUNDS_ISSUE)
  .refine(rangeInOrder, RANGE_ORDER_ISSUE)
  .refine(customRangeWithinCap, CUSTOM_RANGE_CAP_ISSUE);

export type AnalyticsQuery = z.infer<typeof analyticsQuerySchema>;

/**
 * `GET /reports/insights` — the same filters with `category` optional, and
 * the same range rules: it resolves `from` and `to` into the same kind of
 * window, and `resolveRange` throws on a custom range without them.
 */
export const insightsQuerySchema = analyticsFilters
  .partial({ category: true })
  .refine(customRangeHasBounds, CUSTOM_RANGE_BOUNDS_ISSUE)
  .refine(rangeInOrder, RANGE_ORDER_ISSUE)
  .refine(customRangeWithinCap, CUSTOM_RANGE_CAP_ISSUE);
