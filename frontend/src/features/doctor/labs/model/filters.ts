import type { ActiveFilter } from '@/components/patterns';
import type { MessageKey, TranslateFn } from '@/i18n';
import { formatDate } from '@/utils/dates';

import {
  LAB_CATEGORY_KEYS,
  LAB_PRIORITY_META,
  LAB_STATUS_META,
  type LabPriority,
  type LabTestCategory,
  type LabTestStatus,
} from './types';

/**
 * Laboratory list filter contract — mirrors the URL params for
 * /doctor/labs so every filtered view is shareable and restorable.
 * `null` = filter not applied. `patient` is the deep-link filter used by
 * the Patient Profile and Medical Records "Lab results" entry points.
 *
 * `flag` and `review` are D-10's two additions, and they are the two the
 * UX §2.6 toolbar names that the Phase-7 build never had. `flag` replaced a
 * `critical` boolean: one three-valued control beats a select plus a toggle
 * that overlap on one of the three values, and `?critical=1` is still read as
 * `flag=critical` so links written before the change still resolve.
 */
export interface LabListFilters {
  readonly status: LabTestStatus | null;
  readonly category: LabTestCategory | null;
  readonly priority: LabPriority | null;
  readonly department: string | null;
  readonly doctor: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly flag: LabFlagFilter | null;
  readonly review: LabReviewFilter | null;
  readonly patient: string | null;
}

/**
 * Result-flag bands, as a reader thinks of them rather than as the six
 * `LabResultFlag` values: "is anything out of range, and is any of it
 * dangerous". Low/High/Abnormal collapse into `abnormal` deliberately —
 * a doctor filtering a worklist wants the boundary, not the direction.
 */
export type LabFlagFilter = 'normal' | 'abnormal' | 'critical';

export const LAB_FLAG_FILTER_META: Record<LabFlagFilter, { readonly labelKey: MessageKey }> = {
  normal: { labelKey: 'labs.flagFilter.normal' },
  abnormal: { labelKey: 'labs.flagFilter.abnormal' },
  critical: { labelKey: 'labs.flagFilter.critical' },
};

export const LAB_FLAG_FILTERS = Object.keys(LAB_FLAG_FILTER_META) as readonly LabFlagFilter[];

/** UX §2.6's "review status" filter. */
export type LabReviewFilter = 'unreviewed' | 'reviewed';

export const LAB_REVIEW_FILTER_META: Record<LabReviewFilter, { readonly labelKey: MessageKey }> = {
  unreviewed: { labelKey: 'labs.review.awaiting' },
  reviewed: { labelKey: 'labs.review.reviewed' },
};

export const LAB_REVIEW_FILTERS = Object.keys(
  LAB_REVIEW_FILTER_META,
) as readonly LabReviewFilter[];

/** YYYY-MM-DD guard for the date-range params. */
export function isValidDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value).getTime());
}

/**
 * `patientName` resolves the `patient` filter's id for its chip — from the
 * orders on screen, which carry their patient's name — and falls back to
 * the id itself.
 */
export function toActiveFilterChips(
  filters: LabListFilters,
  t: TranslateFn,
  patientName: (patientId: string) => string | undefined = () => undefined,
): readonly ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  const add = (id: string, key: MessageKey, value: string) =>
    chips.push({ id, label: t(key, { value }) });
  if (filters.patient) add('patient', 'labs.chip.patient', patientName(filters.patient) ?? filters.patient);
  if (filters.status) add('status', 'labs.chip.status', t(LAB_STATUS_META[filters.status].labelKey));
  if (filters.category) add('category', 'labs.chip.category', t(LAB_CATEGORY_KEYS[filters.category]));
  if (filters.priority) add('priority', 'labs.chip.priority', t(LAB_PRIORITY_META[filters.priority].labelKey));
  if (filters.department) add('department', 'labs.chip.department', filters.department);
  if (filters.doctor) add('doctor', 'labs.chip.doctor', filters.doctor);
  if (filters.from) add('from', 'labs.chip.from', formatDate(filters.from));
  if (filters.to) add('to', 'labs.chip.to', formatDate(filters.to));
  if (filters.flag) add('flag', 'labs.chip.flag', t(LAB_FLAG_FILTER_META[filters.flag].labelKey));
  if (filters.review) add('review', 'labs.chip.review', t(LAB_REVIEW_FILTER_META[filters.review].labelKey));
  return chips;
}
