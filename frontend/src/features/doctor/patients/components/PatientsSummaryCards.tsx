import { CalendarClock, ShieldAlert, UserPlus, UserRound, Users } from 'lucide-react';

import { MetricStrip, type MetricStripItem } from '@/components/patterns';
import { formatNumber, useT } from '@/i18n';

import type { PatientsSummary } from '../model/selectors';

/**
 * Patients summary — practice-wide figures (whole roster, not the
 * filtered view) rendered as one compact metric band so the registry
 * table stays the hero of the page.
 */
export function PatientsSummaryCards({
  summary,
  loading,
}: {
  summary: PatientsSummary;
  loading: boolean;
}) {
  const t = useT();
  const format = (value: number) => formatNumber(value);

  const items: readonly MetricStripItem[] = [
    {
      id: 'total',
      label: t('patients.summary.total'),
      value: format(summary.total),
      icon: Users,
      tone: 'primary',
    },
    {
      id: 'active',
      label: t('patients.summary.active'),
      value: format(summary.active),
      icon: UserRound,
      tone: 'success',
    },
    {
      id: 'high-risk',
      label: t('patients.summary.highRisk'),
      value: format(summary.highRisk),
      icon: ShieldAlert,
      tone: 'error',
    },
    {
      id: 'today',
      label: t('patients.summary.today'),
      value: format(summary.todaysVisits),
      icon: CalendarClock,
      tone: 'info',
    },
    {
      id: 'new',
      label: t('patients.summary.new'),
      value: format(summary.newThisMonth),
      icon: UserPlus,
      tone: 'primary',
    },
  ];

  return <MetricStrip items={items} loading={loading} />;
}
