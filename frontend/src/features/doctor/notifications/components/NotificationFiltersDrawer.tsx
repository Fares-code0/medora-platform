import { Stack } from '@/components/layout';
import { Button, Drawer, Input, Select, type SelectOption } from '@/components/ui';
import { useT } from '@/i18n';

import { isValidDateKey, type NotificationListFilters } from '../model/filters';
import {
  NOTIFICATION_KINDS,
  NOTIFICATION_KIND_META,
  NOTIFICATION_PRIORITIES,
  NOTIFICATION_PRIORITY_META,
} from '../model/types';

/**
 * Advanced filters drawer (UX P1) — priority, type and received dates.
 * Selections apply immediately to the URL state. The view (inbox, unread…)
 * is the page's navigation and the category is in the toolbar, so neither
 * is repeated here; "Clear filters" clears the facets and keeps the view.
 */

const ALL = 'all';

function withAll(allLabel: string, options: readonly SelectOption[]): readonly SelectOption[] {
  return [{ value: ALL, label: allLabel }, ...options];
}

export interface NotificationFiltersDrawerProps {
  open: boolean;
  onClose: () => void;
  filters: NotificationListFilters;
  onFilterChange: <K extends keyof NotificationListFilters>(
    key: K,
    value: NotificationListFilters[K] | null,
  ) => void;
  onClear: () => void;
}

export function NotificationFiltersDrawer({
  open,
  onClose,
  filters,
  onFilterChange,
  onClear,
}: NotificationFiltersDrawerProps) {
  const t = useT();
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
      title={t('notifications.filtersDrawer.title')}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClear}>
            {t('notifications.clearFilters')}
          </Button>
          <Button onClick={onClose}>{t('ui.done')}</Button>
        </>
      }
    >
      <Stack gap={5}>
        <Select
          label={t('notifications.filtersDrawer.priority')}
          options={withAll(
            t('notifications.filtersDrawer.allPriorities'),
            NOTIFICATION_PRIORITIES.map((priority) => ({
              value: priority,
              label: t(NOTIFICATION_PRIORITY_META[priority].labelKey),
            })),
          )}
          value={filters.priority ?? ALL}
          onChange={(value) =>
            onFilterChange(
              'priority',
              value === ALL ? null : (value as NotificationListFilters['priority']),
            )
          }
        />
        <Select
          label={t('notifications.filtersDrawer.type')}
          options={withAll(
            t('notifications.filtersDrawer.allTypes'),
            NOTIFICATION_KINDS.map((kind) => ({
              value: kind,
              label: t(NOTIFICATION_KIND_META[kind].labelKey),
            })),
          )}
          value={filters.kind ?? ALL}
          onChange={(value) =>
            onFilterChange(
              'kind',
              value === ALL ? null : (value as NotificationListFilters['kind']),
            )
          }
        />
        <Input type="date" label={t('notifications.filtersDrawer.receivedFrom')} {...bindDate('from')} />
        <Input type="date" label={t('notifications.filtersDrawer.receivedTo')} {...bindDate('to')} />
      </Stack>
    </Drawer>
  );
}
