import { Stack } from '@/components/layout';
import { Button, Drawer, Input, Select, type SelectOption } from '@/components/ui';
import { useT } from '@/i18n';

import { isValidDateKey, type MedicalRecordListFilters } from '../model/filters';
import { visitTypeLabel } from '../model/localize';
import {
  DIAGNOSES,
  RECORD_DEPARTMENTS,
  RECORD_PRIORITIES,
  RECORD_PRIORITY_META,
  RECORD_STATUSES,
  RECORD_STATUS_META,
  RECORD_VISIT_TYPES,
} from '../model/types';

/**
 * Advanced filters drawer (UX P1). Selections apply immediately to the
 * URL state; "Clear filters" resets everything (including the Patient
 * Profile deep-link `patient` filter, whose chip lives in the FilterBar).
 */

const ALL = 'all';

function withAll(allLabel: string, options: readonly SelectOption[]): readonly SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...options];
}

export interface MedicalRecordFiltersDrawerProps {
  open: boolean;
  /** The doctors the loaded rows name — the options, so none is invented. */
  doctors: readonly string[];
  onClose: () => void;
  filters: MedicalRecordListFilters;
  onFilterChange: <K extends keyof MedicalRecordListFilters>(
    key: K,
    value: MedicalRecordListFilters[K] | null,
  ) => void;
  onClear: () => void;
}

export function MedicalRecordFiltersDrawer({
  doctors,
  open,
  onClose,
  filters,
  onFilterChange,
  onClear,
}: MedicalRecordFiltersDrawerProps) {
  const t = useT();
  const bindSelect = <
    K extends 'status' | 'diagnosis' | 'department' | 'doctor' | 'visitType' | 'priority',
  >(
    key: K,
  ) => ({
    value: filters[key] ?? ALL,
    onChange: (value: string) =>
      onFilterChange(
        key,
        value === ALL ? null : (value as NonNullable<MedicalRecordListFilters[K]>),
      ),
  });

  const bindDate = (key: 'from' | 'to') => ({
    value: filters[key] ?? '',
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const raw = event.target.value;
      onFilterChange(key, raw !== '' && isValidDateKey(raw) ? raw : null);
    },
  });

  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('records.filter.title')}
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
          label={t('records.filter.status')}
          options={withAll(
            t('records.filter.allStatuses'),
            RECORD_STATUSES.map((status) => ({
              value: status,
              label: t(RECORD_STATUS_META[status].labelKey),
            })),
          )}
          {...bindSelect('status')}
        />
        <Select
          label={t('records.field.diagnosis')}
          options={withAll(
            t('records.filter.allDiagnoses'),
            DIAGNOSES.map((diagnosis) => ({
              value: diagnosis.label,
              label: `${diagnosis.label} (${diagnosis.code})`,
            })),
          )}
          {...bindSelect('diagnosis')}
        />
        <Select
          label={t('appointments.column.department')}
          options={withAll(
            t('appointments.filters.allDepartments'),
            RECORD_DEPARTMENTS.map((department) => ({ value: department, label: department })),
          )}
          {...bindSelect('department')}
        />
        <Select
          label={t('records.field.doctor')}
          options={withAll(
            t('appointments.filters.allDoctors'),
            doctors.map((doctor) => ({ value: doctor, label: doctor })),
          )}
          {...bindSelect('doctor')}
        />
        <Input type="date" label={t('records.filter.from')} {...bindDate('from')} />
        <Input type="date" label={t('records.filter.to')} {...bindDate('to')} />
        <Select
          label={t('appointments.column.visitType')}
          options={withAll(
            t('appointments.filters.allTypes'),
            RECORD_VISIT_TYPES.map((type) => ({ value: type, label: visitTypeLabel(t, type) })),
          )}
          {...bindSelect('visitType')}
        />
        <Select
          label={t('appointments.column.priority')}
          options={withAll(
            t('appointments.filters.allPriorities'),
            RECORD_PRIORITIES.map((priority) => ({
              value: priority,
              label: t(RECORD_PRIORITY_META[priority].labelKey),
            })),
          )}
          {...bindSelect('priority')}
        />
      </Stack>
    </Drawer>
  );
}
