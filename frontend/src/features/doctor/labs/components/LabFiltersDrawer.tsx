import { Stack } from '@/components/layout';
import { Button, Drawer, Input, Select, type SelectOption } from '@/components/ui';
import { useT } from '@/i18n';

import {
  LAB_FLAG_FILTERS,
  LAB_FLAG_FILTER_META,
  LAB_REVIEW_FILTERS,
  LAB_REVIEW_FILTER_META,
  isValidDateKey,
  type LabListFilters,
} from '../model/filters';
import {
  LAB_CATEGORIES,
  LAB_CATEGORY_KEYS,
  LAB_DEPARTMENTS,
  LAB_PRIORITIES,
  LAB_PRIORITY_META,
  LAB_STATUSES,
  LAB_STATUS_META,
} from '../model/types';

/**
 * Advanced filters drawer (UX P1). Selections apply immediately to the
 * URL state; "Clear filters" resets everything (including the deep-link
 * `patient` filter, whose chip lives in the FilterBar).
 *
 * D-10 added the two controls UX §2.6's toolbar names and this drawer never
 * had: **result flag** and **review status**. Flag replaced the old
 * "Critical results only" switch — same idea, one more useful value, and one
 * control instead of a select and a toggle that overlapped.
 */

const ALL = 'all';

function withAll(allLabel: string, options: readonly SelectOption[]): readonly SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...options];
}

export interface LabFiltersDrawerProps {
  open: boolean;
  /** The doctors the loaded orders name — the options, so none is invented. */
  doctors: readonly string[];
  onClose: () => void;
  filters: LabListFilters;
  onFilterChange: <
    K extends
      | 'status'
      | 'category'
      | 'priority'
      | 'department'
      | 'doctor'
      | 'flag'
      | 'review'
      | 'from'
      | 'to',
  >(
    key: K,
    value: LabListFilters[K] | null,
  ) => void;
  onClear: () => void;
}

export function LabFiltersDrawer({
  doctors,
  open,
  onClose,
  filters,
  onFilterChange,
  onClear,
}: LabFiltersDrawerProps) {
  const t = useT();
  const bindSelect = <
    K extends 'status' | 'category' | 'priority' | 'department' | 'doctor' | 'flag' | 'review',
  >(
    key: K,
  ) => ({
    value: filters[key] ?? ALL,
    onChange: (value: string) =>
      onFilterChange(key, value === ALL ? null : (value as NonNullable<LabListFilters[K]>)),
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
      title={t('labs.filters.title')}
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
          label={t('labs.field.status')}
          options={withAll(
            t('labs.filters.allStatuses'),
            LAB_STATUSES.map((status) => ({
              value: status,
              label: t(LAB_STATUS_META[status].labelKey),
            })),
          )}
          {...bindSelect('status')}
        />
        <Select
          label={t('labs.filters.category')}
          options={withAll(
            t('labs.filters.allCategories'),
            LAB_CATEGORIES.map((category) => ({ value: category, label: t(LAB_CATEGORY_KEYS[category]) })),
          )}
          {...bindSelect('category')}
        />
        <Select
          label={t('labs.field.priority')}
          options={withAll(
            t('labs.filters.allPriorities'),
            LAB_PRIORITIES.map((priority) => ({
              value: priority,
              label: t(LAB_PRIORITY_META[priority].labelKey),
            })),
          )}
          {...bindSelect('priority')}
        />
        <Select
          label={t('labs.field.department')}
          options={withAll(
            t('labs.filters.allDepartments'),
            LAB_DEPARTMENTS.map((department) => ({ value: department, label: department })),
          )}
          {...bindSelect('department')}
        />
        <Select
          label={t('labs.field.orderedBy')}
          options={withAll(
            t('labs.filters.allDoctors'),
            doctors.map((doctor) => ({ value: doctor, label: doctor })),
          )}
          {...bindSelect('doctor')}
        />
        <Select
          label={t('labs.filters.flag')}
          helperText={t('labs.filters.flagHelp')}
          options={withAll(
            t('labs.filters.anyFlag'),
            LAB_FLAG_FILTERS.map((flag) => ({
              value: flag,
              label: t(LAB_FLAG_FILTER_META[flag].labelKey),
            })),
          )}
          {...bindSelect('flag')}
        />
        <Select
          label={t('labs.filters.review')}
          options={withAll(
            t('labs.filters.anyReview'),
            LAB_REVIEW_FILTERS.map((review) => ({
              value: review,
              label: t(LAB_REVIEW_FILTER_META[review].labelKey),
            })),
          )}
          {...bindSelect('review')}
        />
        <Input type="date" label={t('labs.filters.from')} {...bindDate('from')} />
        <Input type="date" label={t('labs.filters.to')} {...bindDate('to')} />
      </Stack>
    </Drawer>
  );
}
