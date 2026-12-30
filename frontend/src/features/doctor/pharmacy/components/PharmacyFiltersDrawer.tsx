import { Stack } from '@/components/layout';
import { Button, Drawer, Input, Select, Switch, type SelectOption } from '@/components/ui';
import { useT } from '@/i18n';

import { isValidDateKey, type PharmacyListFilters } from '../model/filters';
import {
  MEDICATION_CATEGORIES,
  PRESCRIPTION_STATUSES,
  PRESCRIPTION_STATUS_META,
  REFILL_STATUSES,
  REFILL_STATUS_META,
} from '../model/types';
import { MEDICATION_CATEGORY_KEY } from '../model/vocabulary';

/**
 * Advanced filters drawer (UX P1). Selections apply immediately to the
 * URL state; "Clear filters" resets everything (including the deep-link
 * `patient` filter and the two boolean toggles, whose chips live in the
 * FilterBar).
 */

const ALL = 'all';

function withAll(allLabel: string, options: readonly SelectOption[]): readonly SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...options];
}

export interface PharmacyFiltersDrawerProps {
  open: boolean;
  /** The doctors the loaded rows name — the options, so none is invented. */
  doctors: readonly string[];
  onClose: () => void;
  filters: PharmacyListFilters;
  onFilterChange: <K extends 'status' | 'category' | 'doctor' | 'refillStatus' | 'from' | 'to'>(
    key: K,
    value: PharmacyListFilters[K] | null,
  ) => void;
  onBooleanChange: (key: 'highRisk' | 'controlled', value: boolean) => void;
  onClear: () => void;
}

export function PharmacyFiltersDrawer({
  doctors,
  open,
  onClose,
  filters,
  onFilterChange,
  onBooleanChange,
  onClear,
}: PharmacyFiltersDrawerProps) {
  const t = useT();
  const bindSelect = <K extends 'status' | 'category' | 'doctor' | 'refillStatus'>(key: K) => ({
    value: filters[key] ?? ALL,
    onChange: (value: string) =>
      onFilterChange(key, value === ALL ? null : (value as NonNullable<PharmacyListFilters[K]>)),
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
      title={t('pharmacy.filter.title')}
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
          label={t('pharmacy.filter.status')}
          options={withAll(
            t('pharmacy.filter.allStatuses'),
            PRESCRIPTION_STATUSES.map((status) => ({
              value: status,
              label: t(PRESCRIPTION_STATUS_META[status].labelKey),
            })),
          )}
          {...bindSelect('status')}
        />
        <Select
          label={t('pharmacy.filter.category')}
          options={withAll(
            t('pharmacy.filter.allCategories'),
            MEDICATION_CATEGORIES.map((category) => ({
              value: category,
              label: t(MEDICATION_CATEGORY_KEY[category]),
            })),
          )}
          {...bindSelect('category')}
        />
        <Select
          label={t('pharmacy.filter.doctor')}
          options={withAll(
            t('pharmacy.filter.allDoctors'),
            doctors.map((doctor) => ({ value: doctor, label: doctor })),
          )}
          {...bindSelect('doctor')}
        />
        <Select
          label={t('pharmacy.filter.refill')}
          options={withAll(
            t('pharmacy.filter.allRefills'),
            REFILL_STATUSES.map((status) => ({
              value: status,
              label: t(REFILL_STATUS_META[status].labelKey),
            })),
          )}
          {...bindSelect('refillStatus')}
        />
        <Input type="date" label={t('pharmacy.filter.from')} {...bindDate('from')} />
        <Input type="date" label={t('pharmacy.filter.to')} {...bindDate('to')} />
        <Switch
          label={t('pharmacy.filter.highRisk')}
          description={t('pharmacy.filter.highRiskHint')}
          checked={filters.highRisk}
          onCheckedChange={(value) => onBooleanChange('highRisk', value)}
        />
        <Switch
          label={t('pharmacy.filter.controlled')}
          description={t('pharmacy.filter.controlledHint')}
          checked={filters.controlled}
          onCheckedChange={(value) => onBooleanChange('controlled', value)}
        />
      </Stack>
    </Drawer>
  );
}
