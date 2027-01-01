import { Stack } from '@/components/layout';
import { Button, Drawer, Input, Select, type SelectOption } from '@/components/ui';
import { isolateLtr, useT, type MessageKey, type TranslateFn } from '@/i18n';

import { appliedFilters, type AdvancedFilterKey } from '../model/reports-service';
import { MEDICATION_VALUE_KEY, STATUS_VALUE_KEY, type ReportFilters } from '../model/types';
import { reportsService } from '../service';

/**
 * Advanced filters drawer — the analytics slice controls (department, status,
 * medication, lab test, age, gender) plus the custom date range. Patient and
 * Doctor filters are intentionally excluded: a doctor only sees their own
 * analytics. Each change updates the URL-owned filters, so the charts refetch
 * a narrower snapshot immediately.
 */

const LAB_TEST_OPTIONS = ['CBC', 'Lipid panel', 'HbA1c', 'Metabolic panel', 'Thyroid'];

const ALL_FILTERS: readonly AdvancedFilterKey[] = [
  'department',
  'status',
  'medication',
  'labTest',
  'age',
  'gender',
];

function options(all: readonly string[], allLabel: string): SelectOption[] {
  return [{ value: 'all', label: allLabel }, ...all.map((value) => ({ value, label: value }))];
}

/** `options` for the values the app names itself: the value stays, its label is translated. */
function keyedOptions(
  all: Readonly<Record<string, MessageKey>>,
  allLabel: string,
  t: TranslateFn,
): SelectOption[] {
  return [
    { value: 'all', label: allLabel },
    ...Object.entries(all).map(([value, key]) => ({ value, label: t(key) })),
  ];
}

export interface ReportsFiltersDrawerProps {
  open: boolean;
  onClose: () => void;
  filters: ReportFilters;
  onFilter: (key: keyof ReportFilters, value: string) => void;
  onCustomRange: (from: string | null, to: string | null) => void;
  onClear: () => void;
}

export function ReportsFiltersDrawer({
  open,
  onClose,
  filters,
  onFilter,
  onCustomRange,
  onClear,
}: ReportsFiltersDrawerProps) {
  const t = useT();
  // Only what the source applies is offered: an unapplied filter would draw
  // an unfiltered chart under a filter the doctor believes is on.
  const supported = appliedFilters(reportsService.capabilities, filters.category);
  const applies = (key: AdvancedFilterKey) => supported.includes(key);
  const unapplied = ALL_FILTERS.filter((key) => !applies(key));
  const byPatient = applies('age') && applies('gender');
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title={t('reports.filter.title')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClear}>
            {t('ui.clearAll')}
          </Button>
          <Button onClick={onClose}>{t('ui.done')}</Button>
        </>
      }
    >
      <Stack gap={4}>
        {unapplied.length > 0 ? (
          <p className="text-body-sm text-text-secondary">
            {t(byPatient ? 'reports.filter.limited' : 'reports.filter.notByPatient')}
          </p>
        ) : null}
        {filters.range === 'custom' ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Input
              type="date"
              label={t('admin.audit.filter.from')}
              value={filters.customFrom ?? ''}
              onChange={(event) => onCustomRange(event.target.value || null, filters.customTo)}
            />
            <Input
              type="date"
              label={t('admin.audit.filter.to')}
              value={filters.customTo ?? ''}
              onChange={(event) => onCustomRange(filters.customFrom, event.target.value || null)}
            />
          </div>
        ) : null}

        {applies('department') ? (
          <Select
            label={t('appointments.column.department')}
            value={filters.department}
            onChange={(value) => onFilter('department', value)}
            options={options(
              reportsService.capabilities.departmentOptions,
              t('appointments.filters.allDepartments'),
            )}
          />
        ) : null}
        {applies('status') ? (
          <Select
            label={t('appointments.column.status')}
            value={filters.status}
            onChange={(value) => onFilter('status', value)}
            options={keyedOptions(STATUS_VALUE_KEY, t('reports.filter.anyStatus'), t)}
          />
        ) : null}
        {applies('medication') ? (
          <Select
            label={t('reports.filter.medication')}
            value={filters.medication}
            onChange={(value) => onFilter('medication', value)}
            options={keyedOptions(MEDICATION_VALUE_KEY, t('reports.filter.allMedications'), t)}
          />
        ) : null}
        {applies('labTest') ? (
          <Select
            label={t('reports.filter.labTest')}
            value={filters.labTest}
            onChange={(value) => onFilter('labTest', value)}
            options={options(LAB_TEST_OPTIONS, t('reports.filter.allLabTests'))}
          />
        ) : null}
        {byPatient ? (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Select
              label={t('reports.filter.age')}
              value={filters.age}
              onChange={(value) => onFilter('age', value)}
              options={[
                { value: 'all', label: t('reports.filter.allAges') },
                { value: '0-17', label: '0–17' },
                { value: '18-39', label: '18–39' },
                { value: '40-64', label: '40–64' },
                // "65+" ends in a sign, so an RTL page would show "+65" (NEW-32).
                { value: '65+', label: isolateLtr('65+') },
              ]}
            />
            <Select
              label={t('reports.filter.gender')}
              value={filters.gender}
              onChange={(value) => onFilter('gender', value)}
              options={[
                { value: 'all', label: t('reports.filter.allGenders') },
                { value: 'female', label: t('appointments.patient.female') },
                { value: 'male', label: t('appointments.patient.male') },
              ]}
            />
          </div>
        ) : null}
      </Stack>
    </Drawer>
  );
}
