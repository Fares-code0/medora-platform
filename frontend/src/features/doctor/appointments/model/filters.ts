import type { ActiveFilter } from '@/components/patterns';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { isolate, type TranslateFn } from '@/i18n';
import { formatDate } from '@/utils/dates';

import {
  APPOINTMENT_PRIORITY_META,
  APPOINTMENT_STATUS_META,
  type AppointmentPriority,
  type AppointmentStatus,
} from './types';

/**
 * Appointment list filter contract — mirrors the UX §1.3 URL params for
 * /doctor/appointments so every filtered view is shareable/restorable.
 * `null` (or `false` for the flags) = filter not applied.
 */
export interface AppointmentListFilters {
  readonly status: AppointmentStatus | null;
  readonly doctor: string | null;
  readonly department: string | null;
  readonly from: string | null;
  readonly to: string | null;
  readonly visitType: string | null;
  readonly priority: AppointmentPriority | null;
  readonly newPatient: boolean;
  readonly followUp: boolean;
}

/**
 * The active filters as removable chips, in the active language. Free-text
 * values (a doctor's or department's name) travel isolated, so a Latin name
 * keeps its order inside an Arabic chip and vice versa.
 */
export function toActiveFilterChips(
  filters: AppointmentListFilters,
  t: TranslateFn,
): readonly ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  if (filters.status) {
    chips.push({
      id: 'status',
      label: t('appointments.filterChip.status', {
        value: t(APPOINTMENT_STATUS_META[filters.status].labelKey),
      }),
    });
  }
  if (filters.doctor) {
    chips.push({
      id: 'doctor',
      label: t('appointments.filterChip.doctor', { value: isolate(filters.doctor) }),
    });
  }
  if (filters.department) {
    chips.push({
      id: 'department',
      label: t('appointments.filterChip.department', { value: isolate(filters.department) }),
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
      label: t('appointments.filterChip.visitType', { value: isolate(visitTypeLabel(t, filters.visitType)) }),
    });
  }
  if (filters.priority) {
    chips.push({
      id: 'priority',
      label: t('appointments.filterChip.priority', {
        value: t(APPOINTMENT_PRIORITY_META[filters.priority].labelKey),
      }),
    });
  }
  if (filters.newPatient)
    chips.push({ id: 'newPatient', label: t('appointments.filterChip.newPatients') });
  if (filters.followUp)
    chips.push({ id: 'followUp', label: t('appointments.filterChip.followUps') });
  return chips;
}
