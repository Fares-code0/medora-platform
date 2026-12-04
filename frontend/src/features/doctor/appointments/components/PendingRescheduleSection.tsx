import { CalendarClock } from 'lucide-react';
import { Link } from 'react-router-dom';

import { Alert, Skeleton } from '@/components/feedback';
import { Fact, FactGrid } from '@/components/patterns';
import { Button } from '@/components/ui';
import { useT } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';

import { useAppointmentDetailQuery } from '../api/useAppointmentsQuery';
import { formatDateIn, formatTimeIn } from '../model/clinic-time';

/**
 * The patient's open reschedule request on one appointment (#94), read from
 * `GET /appointments/:id` → `pendingRescheduleRequest`: the requested slot and
 * when the request was filed, with a way to the queue where it is decided.
 *
 * The list row carries no request, so this is the drawer's one detail read;
 * it runs only while the drawer shows this appointment. The answer keeps the
 * patient's identity the list already holds — no new field is stored, and
 * nothing about the patient goes into an error or a log.
 *
 * Deciding stays on the queue page (`…/reschedule-requests`), which already
 * carries the confirmation, the `slot_taken` and `request_expired` handling
 * and the reason the server requires for a rejection.
 */
export function PendingRescheduleSection({
  appointmentId,
  timeZone,
}: {
  readonly appointmentId: string;
  /** The zone the drawer shows this appointment in; `null` for the device's. */
  readonly timeZone: string | null;
}) {
  const t = useT();
  const detail = useAppointmentDetailQuery(appointmentId);
  const at = (iso: string) => `${formatDateIn(iso, timeZone)} ${formatTimeIn(iso, timeZone)}`;

  const heading = (
    <h3 className="flex items-center gap-2 text-body-sm font-semibold text-text-primary">
      <CalendarClock aria-hidden="true" className="h-4 w-4" strokeWidth={1.75} />
      {t('appointmentDetail.reschedule.title')}
    </h3>
  );

  if (detail.isPending) {
    return (
      <section aria-busy="true" aria-label={t('appointmentDetail.reschedule.loading')}>
        {heading}
        <Skeleton className="mt-2 h-12 w-full" />
      </section>
    );
  }

  if (detail.isError && detail.data === undefined) {
    const error = detail.error;
    const refused = isApiError(error) && (error.kind === 'forbidden' || error.kind === 'not_found');
    return (
      <section>
        {heading}
        <div className="mt-2">
          {refused ? (
            <Alert variant="info" title={t('appointmentDetail.reschedule.unavailable')}>
              {error.kind === 'forbidden'
                ? t('appointmentDetail.reschedule.forbidden')
                : t('appointmentDetail.reschedule.notFound')}
            </Alert>
          ) : (
            <Alert
              variant="warning"
              title={t('appointmentDetail.reschedule.error')}
              actions={
                <Button size="sm" variant="secondary" onClick={() => void detail.refetch()}>
                  {t('appointmentDetail.reschedule.retry')}
                </Button>
              }
            />
          )}
        </div>
      </section>
    );
  }

  const request = detail.data?.pendingRescheduleRequest ?? null;

  return (
    <section>
      {heading}
      {/* A re-read that failed keeps the last answer, and says it may be out of date. */}
      {detail.isError ? (
        <p role="status" className="mt-1 text-caption text-text-secondary">
          {t('appointmentDetail.reschedule.stale')}
        </p>
      ) : null}
      {request === null ? (
        <p className="mt-1 text-body-sm text-text-secondary">
          {t('appointmentDetail.reschedule.none')}
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-3">
          <FactGrid>
            <Fact label={t('rescheduleRequests.field.requested')}>
              <span className="tabular-nums">
                {t('rescheduleRequests.requestedValue', {
                  time: at(request.requestedSlot.startsAt),
                  minutes: request.requestedSlot.durationMin,
                })}
              </span>
            </Fact>
            <Fact label={t('rescheduleRequests.field.received')}>
              <span className="tabular-nums">{at(request.createdAt)}</span>
            </Fact>
          </FactGrid>
          {request.note === null ? null : (
            <div>
              <p className="text-caption text-text-secondary">
                {t('rescheduleRequests.field.note')}
              </p>
              <p dir="auto" className="whitespace-pre-line text-body-sm text-text-primary">
                {request.note}
              </p>
            </div>
          )}
          <div>
            <Link
              to={routes.doctor.rescheduleRequests}
              className="inline-block rounded text-body-sm font-medium text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
            >
              {t('appointmentDetail.reschedule.review')}
            </Link>
          </div>
        </div>
      )}
    </section>
  );
}
