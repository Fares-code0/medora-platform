import {
  Ban,
  CalendarCheck2,
  CalendarClock,
  CalendarDays,
  CalendarSync,
  ClipboardList,
} from 'lucide-react';

import { MetricStrip, type MetricStripItem } from '@/components/patterns';
import { useT } from '@/i18n';

import type { AppointmentsSummary } from '../model/selectors';

/**
 * Appointments summary — one schedule band over the whole calendar (not
 * the filtered view) so the calendar/list view switcher stays the hero.
 */
export function AppointmentsSummaryCards({
  summary,
  loading,
}: {
  summary: AppointmentsSummary;
  loading: boolean;
}) {
  const t = useT();
  const items: readonly MetricStripItem[] = [
    {
      id: 'today',
      label: t('appointments.summary.today'),
      value: String(summary.today),
      icon: CalendarDays,
      tone: 'warning',
    },
    {
      id: 'upcoming',
      label: t('appointments.summary.upcoming'),
      value: String(summary.upcoming),
      icon: CalendarClock,
      tone: 'primary',
    },
    {
      id: 'completed',
      label: t('appointments.summary.completed'),
      value: String(summary.completed),
      icon: CalendarCheck2,
      tone: 'success',
    },
    {
      id: 'cancelled',
      label: t('appointments.summary.cancelled'),
      value: String(summary.cancelled),
      icon: Ban,
      tone: 'error',
    },
    {
      id: 'pending',
      label: t('appointments.summary.pending'),
      value: String(summary.pending),
      icon: ClipboardList,
      tone: 'neutral',
    },
    {
      id: 'rescheduled',
      label: t('appointments.summary.rescheduled'),
      value: String(summary.rescheduled),
      icon: CalendarSync,
      tone: 'info',
    },
  ];

  return <MetricStrip items={items} loading={loading} />;
}
