import { EmptyState } from '@/components/feedback';
import { Section, Stack } from '@/components/layout';
import { StatusBadge } from '@/components/patterns';
import { DataTable, type DataTableColumn } from '@/components/ui';
import { visitTypeLabel } from '@/features/shared-domain/visit-types';
import { type TranslateFn, useT } from '@/i18n';
import { dayDiffFromToday, formatDate, formatTime } from '@/utils/dates';

import { APPOINTMENT_STATUS_META, type AppointmentRecord } from '../../model/profile-types';

/**
 * Appointments tab — upcoming and previous appointments for this
 * patient. Scheduling flows live in the Phase 7 appointments feature;
 * this view is read-only history and outlook.
 */

const buildColumns = (t: TranslateFn): ReadonlyArray<DataTableColumn<AppointmentRecord>> => [
  {
    id: 'dateTime',
    header: t('patients.appointments.dateTime'),
    cell: (appointment) => (
      <span className="whitespace-nowrap tabular-nums">
        {formatDate(appointment.dateTime)} · {formatTime(appointment.dateTime)}
      </span>
    ),
  },
  { id: 'type', header: t('patients.appointments.type'), cell: (appointment) => visitTypeLabel(t, appointment.type) },
  {
    id: 'doctor',
    header: t('appointmentDetail.doctor'),
    cell: (appointment) => (
      <span className="whitespace-nowrap text-text-secondary">{appointment.doctor}</span>
    ),
  },
  {
    id: 'department',
    header: t('appointments.column.department'),
    cell: (appointment) => appointment.department ?? '—',
  },
  {
    id: 'status',
    header: t('appointments.column.status'),
    cell: (appointment) => {
      const meta = APPOINTMENT_STATUS_META[appointment.status];
      return <StatusBadge status={meta.kind} label={meta.label} />;
    },
  },
];

export function AppointmentsTab({ appointments }: { appointments: readonly AppointmentRecord[] }) {
  const t = useT();
  const columns = buildColumns(t);
  const upcoming = appointments.filter(
    (appointment) => dayDiffFromToday(appointment.dateTime) >= 0,
  );
  const previous = appointments.filter((appointment) => dayDiffFromToday(appointment.dateTime) < 0);

  return (
    <Stack gap={8}>
      <Section
        title={t('patients.appointments.upcoming')}
        headingAs="h3"
        caption={t('patients.appointments.scheduledCount', { count: upcoming.length })}
      >
        <DataTable
          caption={t('patients.appointments.upcomingCaption')}
          columns={columns}
          rows={upcoming}
          getRowId={(appointment) => appointment.id}
          emptyState={
            <EmptyState
              title={t('patients.appointments.nothingTitle')}
              description={t('patients.appointments.nothingBody')}
              className="py-8"
            />
          }
        />
      </Section>
      <Section
        title={t('patients.appointments.previous')}
        headingAs="h3"
        caption={t('patients.appointments.pastCount', { count: previous.length })}
      >
        <DataTable
          caption={t('patients.appointments.previousCaption')}
          columns={columns}
          rows={previous}
          getRowId={(appointment) => appointment.id}
          emptyState={
            <EmptyState
              title={t('patients.appointments.noPastTitle')}
              description={t('patients.appointments.noPastBody')}
              className="py-8"
            />
          }
        />
      </Section>
    </Stack>
  );
}
