import { Stack } from '@/components/layout';
import { Button, Drawer, Select, type SelectOption } from '@/components/ui';
import {
  BLOOD_TYPES,
  CHRONIC_CONDITIONS,
  PATIENT_STATUSES,
  PATIENT_STATUS_META,
} from '@/features/shared-domain/patient-identity';
import { type MessageKey, type TranslateFn, useT } from '@/i18n';

import {
  AGE_RANGE_LABEL_KEYS,
  ALLERGY_LABEL_KEYS,
  LAST_VISIT_LABEL_KEYS,
  UPCOMING_LABEL_KEYS,
  type PatientListFilters,
} from '../model/filters';

/**
 * Advanced filters drawer (UX P1: the filter button opens a filter
 * drawer). Selections apply immediately to the URL state, so the list
 * updates live behind the drawer; "Clear filters" resets everything.
 */

const ALL = 'all';

/** Prepend the "All …" reset option to a value list. */
function withAll(allLabel: string, options: readonly SelectOption[]): readonly SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...options];
}

function fromRecord(t: TranslateFn, keys: Record<string, MessageKey>): readonly SelectOption[] {
  return Object.entries(keys).map(([value, key]) => ({ value, label: t(key) }));
}

export interface PatientFiltersDrawerProps {
  open: boolean;
  onClose: () => void;
  filters: PatientListFilters;
  onFilterChange: <K extends keyof PatientListFilters>(
    key: K,
    value: PatientListFilters[K] | null,
  ) => void;
  onClear: () => void;
}

export function PatientFiltersDrawer({
  open,
  onClose,
  filters,
  onFilterChange,
  onClear,
}: PatientFiltersDrawerProps) {
  const t = useT();
  const bind = <K extends keyof PatientListFilters>(key: K) => ({
    value: filters[key] ?? ALL,
    onChange: (value: string) =>
      onFilterChange(key, value === ALL ? null : (value as NonNullable<PatientListFilters[K]>)),
  });

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('patients.filters.title')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClear}>
            {t('ui.clearFilters')}
          </Button>
          <Button onClick={onClose}>{t('ui.done')}</Button>
        </>
      }
    >
      <Stack gap={5}>
        <Select
          label={t('patients.field.gender')}
          options={withAll(t('patients.filters.allGenders'), [
            { value: 'female', label: t('appointments.patient.female') },
            { value: 'male', label: t('appointments.patient.male') },
          ])}
          {...bind('gender')}
        />
        <Select
          label={t('patients.filters.ageRange')}
          options={withAll(t('patients.filters.allAges'), fromRecord(t, AGE_RANGE_LABEL_KEYS))}
          {...bind('ageRange')}
        />
        <Select
          label={t('patients.field.bloodType')}
          options={withAll(
            t('patients.filters.allBloodTypes'),
            BLOOD_TYPES.map((type) => ({
              value: type,
              label: t('patients.bloodTypeOption', { type }),
            })),
          )}
          {...bind('bloodType')}
        />
        <Select
          label={t('patients.filters.status')}
          options={withAll(
            t('patients.filters.allStatuses'),
            PATIENT_STATUSES.map((status) => ({
              value: status,
              label: t(PATIENT_STATUS_META[status].labelKey),
            })),
          )}
          {...bind('status')}
        />
        <Select
          label={t('patients.field.lastVisit')}
          options={withAll(t('patients.filters.anyTime'), fromRecord(t, LAST_VISIT_LABEL_KEYS))}
          {...bind('lastVisit')}
        />
        <Select
          label={t('patients.filters.upcoming')}
          options={withAll(t('patients.filters.any'), fromRecord(t, UPCOMING_LABEL_KEYS))}
          {...bind('upcoming')}
        />
        <Select
          label={t('patients.filters.chronic')}
          options={withAll(
            t('patients.filters.allConditions'),
            CHRONIC_CONDITIONS.map((condition) => ({ value: condition, label: condition })),
          )}
          {...bind('condition')}
        />
        <Select
          label={t('patients.field.allergies')}
          options={withAll(t('patients.filters.any'), fromRecord(t, ALLERGY_LABEL_KEYS))}
          {...bind('allergy')}
        />
      </Stack>
    </Drawer>
  );
}
