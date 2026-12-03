import { Link } from 'react-router-dom';

import { Alert, Skeleton } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { useT } from '@/i18n';
import { routes } from '@/routes';

import { usePendingRescheduleRequestQuery } from '../api/useAppointmentsQuery';
import { appointmentZone, formatDateIn, formatTimeIn } from '../model/clinic-time';
import type { Appointment } from '../model/types';

/**
 * The patient's open reschedule request on this appointment (#94), read from
 * `GET /appointments/:id` when the drawer opens. The requested slot and the
 * filing time are shown on the APPOINTMENT's own hospital clock. Deciding
 * stays in the queue (a link), where the reasons and confirmations live.
 *
 * A failed read is a small note with a retry — it never blocks the drawer.
 * Nothing is rendered while there is no request.
 */
export function PendingRescheduleSection({
  appointment,
  fallbackZone,
}: {
  readonly appointment: Appointment;
  readonly fallbackZone: string | null;
}) {
  const t = useT();
  const query = usePendingRescheduleRequestQuery(appointment.id);
  const zone = appointmentZone(appointment, fallbackZone);

  if (query.isPending) {
    return (
      <Stack gap={2} aria-busy="true" aria-label={t('appointments.pendingReschedule.loading')}>
        <Skeleton className="h-12 w-full" />
      </Stack>
    );
  }
  if (query.isError) {
    return (
      <Alert
        variant="info"
        title={t('appointments.pendingReschedule.error')}
        actions={
          <button
            type="button"
            className="text-body-sm font-medium text-primary underline"
            onClick={() => void query.refetch()}
          >
            {t('appointments.pendingReschedule.retry')}
          </button>
        }
      />
    );
  }
  const request = query.data;
  if (request === null || request.status !== 'pending') return null;

  const at = (iso: string) => `${formatDateIn(iso, zone)} ${formatTimeIn(iso, zone)}`;
  return (
    <section
      aria-label={t('appointments.pendingReschedule.title')}
      className="rounded-surface border border-warning bg-warning-subtle p-3"
    >
      <h3 className="text-body-sm font-semibold text-text-primary">
        {t('appointments.pendingReschedule.title')}
      </h3>
      <p className="mt-1 text-body-sm text-text-primary">
        {t('appointments.pendingReschedule.requested', {
          time: at(request.requestedSlot.startsAt),
          minutes: request.requestedSlot.durationMin,
        })}
      </p>
      <p className="text-caption text-text-secondary">
        {t('appointments.pendingReschedule.filed', { time: at(request.createdAt) })}
      </p>
      <Link
        to={routes.doctor.rescheduleRequests}
        className="mt-2 inline-block text-body-sm font-medium text-primary underline"
      >
        {t('appointments.pendingReschedule.review')}
      </Link>
    </section>
  );
}
