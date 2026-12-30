import { Stack } from '@/components/layout';
import { Button, Checkbox, Drawer, Input, Select, type SelectOption } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { useT } from '@/i18n';

import { isValidDateKey } from '../model/calendar';
import type { AppointmentListFilters } from '../model/filters';
import {
  APPOINTMENT_PRIORITIES,
  APPOINTMENT_PRIORITY_META,
  APPOINTMENT_STATUSES,
  APPOINTMENT_STATUS_META,
  DEPARTMENTS,
  VISIT_TYPES,
} from '../model/types';

/**
 * Advanced filters drawer (UX P1). Selections apply immediately to the
 * URL state; "Clear filters" resets everything.
 */

const ALL = 'all';

function withAll(allLabel: string, options: readonly SelectOption[]): readonly SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...options];
}

export interface AppointmentFiltersDrawerProps {
  open: boolean;
  /** The doctors the loaded rows name — the options, so none is invented. */
  doctors: readonly string[];
  onClose: () => void;
  filters: AppointmentListFilters;
  onFilterChange: <K extends keyof AppointmentListFilters>(
    key: K,
    value: AppointmentListFilters[K] | null,
  ) => void;
  onClear: () => void;
}

export function AppointmentFiltersDrawer({
  doctors,
  open,
  onClose,
  filters,
  onFilterChange,
  onClear,
}: AppointmentFiltersDrawerProps) {
  const t = useT();
  const bindSelect = <K extends 'status' | 'doctor' | 'department' | 'visitType' | 'priority'>(
    key: K,
  ) => ({
    value: filters[key] ?? ALL,
    onChange: (value: string) =>
      onFilterChange(key, value === ALL ? null : (value as NonNullable<AppointmentListFilters[K]>)),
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
      title={t('appointments.filters.title')}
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
          label={t('appointments.column.status')}
          options={withAll(
            t('oversight.status.all'),
            APPOINTMENT_STATUSES.map((status) => ({
              value: status,
              label: t(APPOINTMENT_STATUS_META[status].labelKey),
            })),
          )}
          {...bindSelect('status')}
        />
        <Select
          label={t('appointmentDetail.doctor')}
          options={withAll(
            t('appointments.filters.allDoctors'),
            doctors.map((doctor) => ({ value: doctor, label: doctor })),
          )}
          {...bindSelect('doctor')}
        />
        <Select
          label={t('appointments.column.department')}
          options={withAll(
            t('appointments.filters.allDepartments'),
            DEPARTMENTS.map((department) => ({ value: department, label: department })),
          )}
          {...bindSelect('department')}
        />
        <Input type="date" label={t('appointments.filters.fromDate')} {...bindDate('from')} />
        <Input type="date" label={t('appointments.filters.toDate')} {...bindDate('to')} />
        <Select
          label={t('appointments.column.visitType')}
          options={withAll(
            t('appointments.filters.allTypes'),
            VISIT_TYPES.map((type) => ({ value: type, label: visitTypeLabel(t, type) })),
          )}
          {...bindSelect('visitType')}
        />
        <Select
          label={t('appointments.column.priority')}
          options={withAll(
            t('appointments.filters.allPriorities'),
            APPOINTMENT_PRIORITIES.map((priority) => ({
              value: priority,
              label: t(APPOINTMENT_PRIORITY_META[priority].labelKey),
            })),
          )}
          {...bindSelect('priority')}
        />
        <Checkbox
          label={t('appointments.filters.newPatientsOnly')}
          checked={filters.newPatient}
          onChange={(event) => onFilterChange('newPatient', event.target.checked ? true : null)}
        />
        <Checkbox
          label={t('appointments.filters.followUpsOnly')}
          checked={filters.followUp}
          onChange={(event) => onFilterChange('followUp', event.target.checked ? true : null)}
        />
      </Stack>
    </Drawer>
  );
}
