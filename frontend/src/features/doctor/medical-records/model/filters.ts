import type { ActiveFilter } from '@/components/patterns';
import type { TranslateFn } from '@/i18n';
import { formatDate } from '@/utils/dates';

import { inline, visitTypeLabel } from './localize';
import {
  RECORD_PRIORITY_META,
  RECORD_STATUS_META,
  type MedicalRecordPriority,
  type MedicalRecordStatus,
} from './types';

/**
 * Medical-records list filter contract — mirrors the URL params for
 * /doctor/medical-records so every filtered view is shareable and
 * restorable. `null` = filter not applied. `patient` is the deep-link
 * filter used by the Patient Profile "Medical record" entry point.
 */
export interface MedicalRecordListFilters {
  readonly status: MedicalRecordStatus | null;
  readonly diagnosis: string | null;
  readonly department: string | null;
  readonly doctor: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly visitType: string | null;
  readonly priority: MedicalRecordPriority | null;
  readonly patient: string | null;
}

/** YYYY-MM-DD guard for the date-range params. */
export function isValidDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value).getTime());
}

/**
 * `patientName` resolves the `patient` filter's id for its chip — from the
 * records on screen, which carry their patient's name — and falls back to
 * the id itself when none of them is that patient's.
 */
export function toActiveFilterChips(
  filters: MedicalRecordListFilters,
  t: TranslateFn,
  patientName: (patientId: string) => string | undefined = () => undefined,
): readonly ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  if (filters.patient) {
    chips.push({
      id: 'patient',
      label: t('records.chip.patient', {
        value: inline(patientName(filters.patient) ?? filters.patient),
      }),
    });
  }
  if (filters.status) {
    chips.push({
      id: 'status',
      label: t('appointments.filterChip.status', {
        value: t(RECORD_STATUS_META[filters.status].labelKey),
      }),
    });
  }
  if (filters.diagnosis) {
    chips.push({
      id: 'diagnosis',
      label: t('records.chip.diagnosis', { value: inline(filters.diagnosis) }),
    });
  }
  if (filters.department) {
    chips.push({
      id: 'department',
      label: t('appointments.filterChip.department', { value: inline(filters.department) }),
    });
  }
  if (filters.doctor) {
    chips.push({
      id: 'doctor',
      label: t('appointments.filterChip.doctor', { value: inline(filters.doctor) }),
    });
  }
  if (filters.from) {
    chips.push({
      id: 'from',
      label: t('appointments.filterChip.from', { value: formatDate(filters.from) }),
    });
  }
  if (filters.to) {
    chips.push({
      id: 'to',
      label: t('appointments.filterChip.to', { value: formatDate(filters.to) }),
    });
  }
  if (filters.visitType) {
    chips.push({
      id: 'visitType',
      label: t('appointments.filterChip.visitType', {
        value: visitTypeLabel(t, filters.visitType),
      }),
    });
  }
  if (filters.priority) {
    chips.push({
      id: 'priority',
      label: t('appointments.filterChip.priority', {
        value: t(RECORD_PRIORITY_META[filters.priority].labelKey),
      }),
    });
  }
  return chips;
}
