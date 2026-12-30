import type { ActiveFilter } from '@/components/patterns';
import {
  PATIENT_STATUS_META,
  type BloodType,
  type Gender,
  type PatientStatus,
} from '@/features/shared-domain/patient-identity';
import type { MessageKey, TranslateFn } from '@/i18n';

/**
 * Patient list filter contract — mirrors the UX §1.3 URL params for
 * /doctor/patients so every filtered view is shareable and restorable.
 * `null` = filter not applied.
 */

export type AgeRange = '0-17' | '18-39' | '40-64' | '65+';
export type LastVisitRange = '7d' | '30d' | '90d' | 'over-1y' | 'never';
export type UpcomingFilter = 'any' | 'none' | '7d';
export type AllergyFilter = 'any' | 'none' | 'severe';

export interface PatientListFilters {
  readonly gender: Gender | null;
  readonly ageRange: AgeRange | null;
  readonly bloodType: BloodType | null;
  readonly status: PatientStatus | null;
  readonly lastVisit: LastVisitRange | null;
  readonly upcoming: UpcomingFilter | null;
  readonly condition: string | null;
  readonly allergy: AllergyFilter | null;
}

export const EMPTY_FILTERS: PatientListFilters = {
  gender: null,
  ageRange: null,
  bloodType: null,
  status: null,
  lastVisit: null,
  upcoming: null,
  condition: null,
  allergy: null,
};

export const AGE_RANGE_LABEL_KEYS: Record<AgeRange, MessageKey> = {
  '0-17': 'patients.ageRange.0to17',
  '18-39': 'patients.ageRange.18to39',
  '40-64': 'patients.ageRange.40to64',
  '65+': 'patients.ageRange.65plus',
};

export const LAST_VISIT_LABEL_KEYS: Record<LastVisitRange, MessageKey> = {
  '7d': 'patients.within.7d',
  '30d': 'patients.within.30d',
  '90d': 'patients.within.90d',
  'over-1y': 'patients.lastVisit.overYear',
  never: 'patients.lastVisit.never',
};

export const UPCOMING_LABEL_KEYS: Record<UpcomingFilter, MessageKey> = {
  any: 'patients.upcoming.any',
  '7d': 'patients.within.7d',
  none: 'patients.upcoming.none',
};

export const ALLERGY_LABEL_KEYS: Record<AllergyFilter, MessageKey> = {
  any: 'patients.allergyFilter.any',
  severe: 'patients.allergyFilter.severe',
  none: 'patients.allergyFilter.none',
};

/** Active-filter chips for the FilterBar ("Gender: Female" …). */
export function toActiveFilterChips(
  filters: PatientListFilters,
  t: TranslateFn,
): readonly ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  const add = (id: keyof PatientListFilters, key: MessageKey, value: string) =>
    chips.push({ id, label: t(key, { value }) });

  if (filters.gender) {
    add(
      'gender',
      'patients.chip.gender',
      t(filters.gender === 'female' ? 'appointments.patient.female' : 'appointments.patient.male'),
    );
  }
  if (filters.ageRange) {
    add('ageRange', 'patients.chip.age', t(AGE_RANGE_LABEL_KEYS[filters.ageRange]));
  }
  if (filters.bloodType) add('bloodType', 'patients.chip.bloodType', filters.bloodType);
  if (filters.status) {
    add('status', 'patients.chip.status', t(PATIENT_STATUS_META[filters.status].labelKey));
  }
  if (filters.lastVisit) {
    add('lastVisit', 'patients.chip.lastVisit', t(LAST_VISIT_LABEL_KEYS[filters.lastVisit]));
  }
  if (filters.upcoming) {
    add('upcoming', 'patients.chip.appointment', t(UPCOMING_LABEL_KEYS[filters.upcoming]));
  }
  if (filters.condition) add('condition', 'patients.chip.condition', filters.condition);
  if (filters.allergy) {
    add('allergy', 'patients.chip.allergies', t(ALLERGY_LABEL_KEYS[filters.allergy]));
  }
  return chips;
}
