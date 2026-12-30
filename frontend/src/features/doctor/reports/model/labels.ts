import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import type { MessageKey, TranslateFn } from '@/i18n';

import { MEDICATION_VALUE_KEY, STATUS_VALUE_KEY, type AnalyticsSnapshot, type KpiDatum } from './types';

/**
 * The analytics API sends its labels in English. The fixed ones are worded
 * here for display; the names of departments and medications are data. The
 * export reads the snapshot as it was sent.
 */
const KPI_LABEL_KEY: Readonly<Record<string, MessageKey>> = {
  revenue: 'reports.category.revenue',
  patients: 'nav.patients',
  appointments: 'nav.appointments',
  'lab-orders': 'reports.kpi.labOrders',
  prescriptions: 'nav.pharmacyAll',
  growth: 'reports.kpi.growth',
};

const CHART_LABEL_KEY: Readonly<Record<string, MessageKey>> = {
  Patients: 'nav.patients',
  Appointments: 'nav.appointments',
  'Revenue (k)': 'reports.series.revenue',
  Mon: 'admin.shifts.day.mon',
  Tue: 'admin.shifts.day.tue',
  Wed: 'admin.shifts.day.wed',
  Thu: 'admin.shifts.day.thu',
  Fri: 'admin.shifts.day.fri',
  Sat: 'admin.shifts.day.sat',
  Sun: 'admin.shifts.day.sun',
  Early: 'reports.block.early',
  Morning: 'reports.block.morning',
  Afternoon: 'reports.block.afternoon',
  Evening: 'reports.block.evening',
  ordered: 'lab.status.ordered',
  collected: 'lab.status.collected',
  processing: 'lab.status.processing',
  completed: 'lab.status.completed',
  cancelled: 'lab.status.cancelled',
  ...STATUS_VALUE_KEY,
  ...MEDICATION_VALUE_KEY,
};

const lookUp = (map: Readonly<Record<string, MessageKey>>, key: string) =>
  Object.hasOwn(map, key) ? map[key] : undefined;

export function kpiLabel(t: TranslateFn, kpi: KpiDatum): string {
  const key = lookUp(KPI_LABEL_KEY, kpi.id);
  return key === undefined ? kpi.label : t(key);
}

export function chartLabel(t: TranslateFn, label: string): string {
  const key = lookUp(CHART_LABEL_KEY, label);
  return key === undefined ? visitTypeLabel(t, label) : t(key);
}

/** The snapshot's charts with their labels worded; departments are left as sent. */
export function withChartLabels(t: TranslateFn, snapshot: AnalyticsSnapshot): AnalyticsSnapshot {
  const word = <T extends { readonly label: string }>(items: readonly T[]): readonly T[] =>
    items.map((item) => ({ ...item, label: chartLabel(t, item.label) }));
  return {
    ...snapshot,
    trend: snapshot.trend.map((series) => ({ ...series, name: chartLabel(t, series.name) })),
    weekday: { ...snapshot.weekday, points: word(snapshot.weekday.points) },
    labStatus: word(snapshot.labStatus),
    heatmap: {
      ...snapshot.heatmap,
      rows: snapshot.heatmap.rows.map((row) => chartLabel(t, row)),
      columns: snapshot.heatmap.columns.map((column) => chartLabel(t, column)),
    },
    pharmacy: { ...snapshot.pharmacy, points: word(snapshot.pharmacy.points) },
    messages: { ...snapshot.messages, points: word(snapshot.messages.points) },
    records: { ...snapshot.records, points: word(snapshot.records.points) },
  };
}
