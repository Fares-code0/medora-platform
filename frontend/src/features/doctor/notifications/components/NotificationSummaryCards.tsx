import { useT } from '@/i18n';

import type { NotificationsSummary } from '../model/selectors';

/**
 * Notifications summary — one quiet line under the header ("4 unread ·
 * 1 critical · 6 today") over the unarchived dataset, rather than a band of
 * cards: the inbox itself stays the page's focal point.
 *
 * Each part is a whole message with its count inside it, so a language puts
 * the number where its grammar wants it: Arabic reads «اليوم: 3», which an
 * English "3 today" laid into a right-to-left line had scrambled to
 * "today 3".
 */
export function NotificationSummaryLine({
  summary,
  loading,
}: {
  summary: NotificationsSummary;
  loading: boolean;
}) {
  const t = useT();
  if (loading) return null;
  const parts: { id: string; label: string; strong?: boolean; tone?: string }[] = [
    {
      id: 'unread',
      label:
        summary.unread === 0
          ? t('notifications.summary.noUnread')
          : t('notifications.summary.unread', { count: summary.unread }),
      strong: summary.unread > 0,
    },
  ];
  if (summary.critical > 0) {
    parts.push({
      id: 'critical',
      label: t('notifications.summary.critical', { count: summary.critical }),
      tone: 'text-error',
    });
  }
  parts.push({ id: 'today', label: t('notifications.summary.today', { count: summary.today }) });
  parts.push({
    id: 'week',
    label: t('notifications.summary.thisWeek', { count: summary.thisWeek }),
  });

  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-body-sm text-text-secondary">
      {parts.map((part, index) => (
        <span key={part.id} className="inline-flex items-center gap-2">
          {index > 0 ? <span aria-hidden="true">·</span> : null}
          <span
            className={part.strong ? 'font-semibold text-text-primary' : (part.tone ?? undefined)}
          >
            {part.label}
          </span>
        </span>
      ))}
    </p>
  );
}
