import type { ActiveFilter } from '@/components/patterns';
import type { TranslateFn } from '@/i18n';
import { formatDate } from '@/utils/dates';

import {
  NOTIFICATION_CATEGORY_META,
  NOTIFICATION_KIND_META,
  NOTIFICATION_PRIORITY_META,
  type NotificationCategory,
  type NotificationKind,
  type NotificationPriority,
  type NotificationStatusFilter,
} from './types';

/**
 * Notification list filter contract — mirrors the URL params for
 * /doctor/notifications so every filtered view is shareable and
 * restorable. `status` defaults to 'active' (inbox = unarchived); the
 * other facets are `null` = not applied.
 */
export interface NotificationListFilters {
  readonly status: NotificationStatusFilter;
  readonly category: NotificationCategory | null;
  readonly priority: NotificationPriority | null;
  readonly kind: NotificationKind | null;
  readonly from: string | null;
  readonly to: string | null;
}

export const DEFAULT_STATUS: NotificationStatusFilter = 'active';

/** YYYY-MM-DD guard for the date-range params. */
export function isValidDateKey(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(new Date(value).getTime());
}

/**
 * Chips for the facets that narrow the current view. The view itself
 * (`status`) is the page's navigation, which already shows it selected, so
 * it is not repeated as a removable chip.
 */
export function toActiveFilterChips(
  filters: NotificationListFilters,
  t: TranslateFn,
): readonly ActiveFilter[] {
  const chips: ActiveFilter[] = [];
  if (filters.category) {
    const value = t(NOTIFICATION_CATEGORY_META[filters.category].labelKey);
    chips.push({ id: 'category', label: t('notifications.chip.category', { value }) });
  }
  if (filters.priority) {
    const value = t(NOTIFICATION_PRIORITY_META[filters.priority].labelKey);
    chips.push({ id: 'priority', label: t('notifications.chip.priority', { value }) });
  }
  if (filters.kind) {
    const value = t(NOTIFICATION_KIND_META[filters.kind].labelKey);
    chips.push({ id: 'kind', label: t('notifications.chip.kind', { value }) });
  }
  if (filters.from) {
    chips.push({ id: 'from', label: t('notifications.chip.from', { value: formatDate(filters.from) }) });
  }
  if (filters.to) {
    chips.push({ id: 'to', label: t('notifications.chip.to', { value: formatDate(filters.to) }) });
  }
  return chips;
}
