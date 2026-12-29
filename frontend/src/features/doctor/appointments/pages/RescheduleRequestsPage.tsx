import { useEffect, useMemo, useState } from 'react';

import { ArrowLeft, CalendarClock, Check, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { failureTitle, writeRefusal } from '@/api/write-refusal';
import { useToast } from '@/app/providers';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections, Stack } from '@/components/layout';
import {
  Badge,
  Breadcrumb,
  Button,
  Card,
  ConfirmationDialog,
  Modal,
  Pagination,
  Select,
  Textarea,
  type BadgeVariant,
} from '@/components/ui';
import { isolate, useT, type MessageKey, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';

import {
  useAppointmentsQuery,
  useRescheduleRequestDecisionMutation,
  useRescheduleRequestsQuery,
} from '../api/useAppointmentsQuery';
import { useClinicZone } from '../hooks/useClinicZone';
import { formatDateIn, formatTimeIn } from '../model/clinic-time';
import {
  REJECT_REASON_MAX,
  REJECT_REASON_MIN,
  RESCHEDULE_REQUEST_STATUSES,
  type RescheduleRequest,
  type RescheduleRequestStatus,
} from '../model/reschedule-request-service';
import type { Appointment } from '../model/types';

/**
 * Reschedule requests (ADR-049) — the patients who asked, from the app, to
 * move an appointment on this doctor's book to another published slot.
 *
 * Reads `GET /appointments/reschedule-requests` (pending), one page at a
 * time, and decides each with `…/:id/approve` or `…/:id/reject`. Each row
 * embeds its patient, the appointment as it stands and the hospital with
 * its timezone (#94), so no second read is needed. Only a row without them
 * (an older server) falls back to the doctor's own book (`GET
 * /appointments`, the same ids), which is then the only reason the book is
 * read; a request the book does not hold either shows its reference.
 *
 * A request lapses after 48 hours: deciding it is `409 request_expired`,
 * and the re-read queue no longer lists it.
 *
 * Approving can meet `409 slot_taken`: someone took the requested slot while
 * the request waited. The server then moves nothing and the request stays
 * pending — the row says so and keeps offering Reject.
 *
 * Times are shown on the wall clock of the request's hospital when the row
 * names it, else on the clinic's (`clinicTimezone`), as the published slots
 * they were requested from are.
 *
 * The reception desk serves the same screen at `/reception/reschedule-requests`
 * (`workspace="reception"`, #94). The endpoint is the same; the server answers
 * with the desk's hospital's queue only, or 403 `hospital_scope_required` for a
 * receptionist with no hospital. The page never sends or chooses a hospital.
 */

const STATUS_KEY: Readonly<Record<RescheduleRequestStatus, MessageKey>> = {
  pending: 'rescheduleRequests.status.pending',
  approved: 'rescheduleRequests.status.approved',
  rejected: 'rescheduleRequests.status.rejected',
  withdrawn: 'rescheduleRequests.status.withdrawn',
  superseded: 'rescheduleRequests.status.superseded',
};

const STATUS_VARIANT: Readonly<Record<RescheduleRequestStatus, BadgeVariant>> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'error',
  withdrawn: 'neutral',
  superseded: 'neutral',
};

/**
 * The badge for a request. A lapsed request is stored `superseded` with
 * `decisionReason: 'expired'` (D7, no `expired` status exists): it reads
 * "Expired", not as a request some other change replaced.
 */
function statusBadge(request: RescheduleRequest): { key: MessageKey; variant: BadgeVariant } {
  if (request.status === 'superseded' && request.decisionReason === 'expired') {
    return { key: 'rescheduleRequests.status.expired', variant: 'neutral' };
  }
  return { key: STATUS_KEY[request.status], variant: STATUS_VARIANT[request.status] };
}

const atIn = (iso: string, zone: string | null) =>
  `${formatDateIn(iso, zone)} ${formatTimeIn(iso, zone)}`;

/** The empty state for each status the filter can show (#94). */
const EMPTY_KEY: Readonly<Record<RescheduleRequestStatus, MessageKey>> = {
  pending: 'rescheduleRequests.empty',
  approved: 'rescheduleRequests.empty.approved',
  rejected: 'rescheduleRequests.empty.rejected',
  withdrawn: 'rescheduleRequests.empty.withdrawn',
  superseded: 'rescheduleRequests.empty.superseded',
};

/**
 * A 403 by its stable code (#94, D6): `hospital_scope_required` is a desk
 * account with no hospital, and says so; every other 403 (`forbidden`,
 * `clinical_standing_required`) is the general permission refusal.
 */
function forbiddenMessage(t: TranslateFn, code: string | undefined): string {
  return code === 'hospital_scope_required'
    ? t('rescheduleRequests.forbidden.noHospital')
    : t('rescheduleRequests.forbidden.body');
}

function isRequestExpired(error: unknown): boolean {
  return isApiError(error) && error.code === 'request_expired';
}

function isSlotTaken(error: unknown): boolean {
  return isApiError(error) && error.kind === 'conflict' && error.code === 'slot_taken';
}

/**
 * Whose queue the page is serving. `doctor` is the doctor's own book under
 * `/doctor/appointments`; `reception` is the front desk's, under
 * `/reception`, where the server scopes the same endpoint to the hospital the
 * receptionist works at. The desk has no appointment-detail page, no
 * practitioner availability and no book of its own, so in that form the page
 * links nowhere doctor-only and reads only the queue.
 */
export type RescheduleQueueWorkspace = 'doctor' | 'reception';

/** The sentence for a refusal other than `slot_taken`. */
function refusalMessage(
  t: TranslateFn,
  error: unknown,
  workspace: RescheduleQueueWorkspace = 'doctor',
): string {
  if (isApiError(error)) {
    // 503 `service_unavailable`: the doctor's schedule is locked mid-change.
    if (error.code === 'service_unavailable') return t('appointments.error.scheduleBusy');
    if (error.kind === 'forbidden') return forbiddenMessage(t, error.code);
    if (error.kind === 'not_found') {
      return t(
        workspace === 'reception'
          ? 'rescheduleRequests.error.notFoundDesk'
          : 'rescheduleRequests.error.notFound',
      );
    }
    if (error.code === 'request_expired') return t('rescheduleRequests.error.expired');
    if (error.kind === 'conflict') {
      return error.code === 'stale_write'
        ? t('rescheduleRequests.error.stale')
        : t('rescheduleRequests.error.notPending');
    }
  }
  return writeRefusal(error) ?? t('rescheduleRequests.error.generic');
}

function patientLabel(
  t: TranslateFn,
  request: RescheduleRequest,
  appointment: Appointment | undefined,
) {
  return (
    request.context?.patientName ??
    appointment?.patient.name ??
    t('rescheduleRequests.unknownPatient', { reference: request.appointmentId })
  );
}

export function RescheduleRequestsPage({
  workspace = 'doctor',
}: {
  readonly workspace?: RescheduleQueueWorkspace;
} = {}) {
  const atDesk = workspace === 'reception';
  const t = useT();
  const navigate = useNavigate();
  const { toast } = useToast();
  const [status, setStatus] = useState<RescheduleRequestStatus>('pending');
  const [page, setPage] = useState(1);
  const query = useRescheduleRequestsQuery(status, page);
  const refused = query.isError && isApiError(query.error) && query.error.kind === 'forbidden';
  const rows = query.data?.items ?? [];
  /*
   * A page emptied under the doctor — the last row on page 2 decided, the
   * re-read answering `items: []` — is not an empty queue: the server does
   * not clamp, so step back to the last page that still has rows.
   */
  const strandedPage = page > 1 && query.data !== undefined && query.data.items.length === 0;
  useEffect(() => {
    if (!strandedPage || query.data === undefined) return;
    setPage(Math.max(1, Math.min(query.data.totalPages, page - 1)));
  }, [strandedPage, query.data, page]);
  /*
   * The book is read only for rows the server sent without their embeds —
   * and never at the desk, which has no book of its own (`GET /appointments`
   * is the doctor's). There such a row names its appointment by reference.
   */
  const needsBook = !atDesk && rows.some((request) => request.context === undefined);
  const book = useAppointmentsQuery({ enabled: needsBook });
  const decide = useRescheduleRequestDecisionMutation();
  // The desk has no practitioner availability to read a clinic zone from.
  const clinic = useClinicZone({ enabled: !atDesk });
  const home = atDesk ? routes.reception.root : routes.doctor.overview;
  const at = (iso: string, request?: RescheduleRequest) =>
    atIn(iso, request?.context?.hospital.timezone ?? clinic.zone);

  const [approving, setApproving] = useState<RescheduleRequest | null>(null);
  const [rejecting, setRejecting] = useState<RescheduleRequest | null>(null);
  const [reason, setReason] = useState('');
  const [reasonTouched, setReasonTouched] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);
  /** Requests whose approval met `409 slot_taken` — still pending, flagged in place. */
  const [slotTaken, setSlotTaken] = useState<ReadonlySet<string>>(new Set());

  const appointments = useMemo(
    () => new Map((book.data ?? []).map((appointment) => [appointment.id, appointment])),
    [book.data],
  );

  const reasonTrimmed = reason.trim();
  const reasonInvalid = reasonTrimmed.length < REJECT_REASON_MIN;

  const closeReject = () => {
    if (decide.isPending) return;
    setRejecting(null);
    setReason('');
    setReasonTouched(false);
    setRejectError(null);
  };

  const confirmApprove = () => {
    const request = approving;
    if (request === null || decide.isPending) return;
    decide.mutate(
      { kind: 'approve', requestId: request.id },
      {
        onSuccess: () => {
          setApproving(null);
          toast({ variant: 'success', title: t('rescheduleRequests.toast.approved') });
        },
        onError: (error) => {
          setApproving(null);
          if (isSlotTaken(error)) {
            setSlotTaken((current) => new Set(current).add(request.id));
            return;
          }
          toast({
            variant: 'error',
            title: failureTitle(error, t('rescheduleRequests.toast.failed')),
            description: refusalMessage(t, error, workspace),
          });
        },
      },
    );
  };

  const confirmReject = () => {
    const request = rejecting;
    setReasonTouched(true);
    if (request === null || reasonInvalid || decide.isPending) return;
    decide.mutate(
      { kind: 'reject', requestId: request.id, reason: reasonTrimmed },
      {
        onSuccess: () => {
          setRejecting(null);
          setReason('');
          setReasonTouched(false);
          setRejectError(null);
          setSlotTaken((current) => {
            const next = new Set(current);
            next.delete(request.id);
            return next;
          });
          toast({ variant: 'success', title: t('rescheduleRequests.toast.rejected') });
        },
        onError: (error) => {
          if (isRequestExpired(error)) {
            // Nothing is left to reject (D7): close the dialog; the re-read list drops it.
            setRejecting(null);
            setReason('');
            setReasonTouched(false);
            setRejectError(null);
            toast({
              variant: 'error',
              title: t('rescheduleRequests.toast.failed'),
              description: refusalMessage(t, error, workspace),
            });
            return;
          }
          setRejectError(refusalMessage(t, error, workspace));
        },
      },
    );
  };

  const approvingAppointment =
    approving === null ? undefined : appointments.get(approving.appointmentId);

  return (
    <PageContainer width="lg">
      <PageSections>
        <ContentHeader
          title={t('route.rescheduleRequests')}
          caption={t('rescheduleRequests.caption')}
          icon={CalendarClock}
          tone="warning"
          breadcrumb={
            <Breadcrumb
              items={[
                { label: t('nav.overview'), href: home },
                // The desk's queue is a sidebar destination of its own, not a page of the book.
                ...(atDesk
                  ? []
                  : [{ label: t('nav.appointments'), href: routes.doctor.appointments }]),
                { label: t('route.rescheduleRequests') },
              ]}
            />
          }
          actions={
            atDesk ? undefined : (
              <Button
                variant="ghost"
                leadingIcon={ArrowLeft}
                onClick={() => navigate(routes.doctor.appointments)}
              >
                {t('timeOff.back')}
              </Button>
            )
          }
        />

        {/*
         * The book names each request's patient and current time. A failed
         * read would otherwise leave every row saying "Not available" with
         * no reason given, so it is reported once, with a retry.
         */}
        {needsBook && book.isError ? (
          <Alert
            variant="warning"
            title={t('rescheduleRequests.bookError.title')}
            actions={
              <Button size="sm" variant="secondary" onClick={() => void book.refetch()}>
                {t('rescheduleRequests.bookError.retry')}
              </Button>
            }
          >
            {t('rescheduleRequests.bookError.body')}
          </Alert>
        ) : null}

        <Card>
          <Stack gap={4}>
            {/* A refused queue (403) has nothing to filter: the filter is not offered. */}
            {refused ? null : (
              <Select
                label={t('rescheduleRequests.filter.status')}
                containerClassName="sm:max-w-xs"
                options={RESCHEDULE_REQUEST_STATUSES.map((value) => ({
                  value,
                  label: t(STATUS_KEY[value]),
                }))}
                value={status}
                onChange={(value) => {
                  const next = RESCHEDULE_REQUEST_STATUSES.find((known) => known === value);
                  if (next === undefined) return;
                  setStatus(next);
                  setPage(1);
                }}
              />
            )}
            {query.isPending || strandedPage || (rows.length === 0 && query.isPlaceholderData) ? (
              <Stack gap={3} aria-busy="true" aria-label={t('rescheduleRequests.loading')}>
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-20 w-full" />
              </Stack>
            ) : query.isError && isApiError(query.error) && query.error.kind === 'forbidden' ? (
              /*
               * 403 (`forbidden`, `hospital_scope_required`,
               * `clinical_standing_required`): this account may not use the
               * queue. Retrying cannot change that, so no Retry is offered.
               */
              <ErrorState
                title={t('rescheduleRequests.forbidden.title')}
                // A desk account with no hospital affiliation: say what is missing.
                description={forbiddenMessage(t, query.error.code)}
                headingLevel="h2"
              />
            ) : query.isError ? (
              <ErrorState
                title={t('rescheduleRequests.error')}
                // 404: a doctor account with no doctor profile has no queue to
                // read (the server answers 404 to doctors only), and a retry
                // cannot create one.
                {...(isApiError(query.error) && query.error.kind === 'not_found'
                  ? atDesk
                    ? {}
                    : { description: t('rescheduleRequests.error.noProfile') }
                  : {})}
                error={query.error}
                {...(isApiError(query.error) && query.error.kind === 'not_found'
                  ? {}
                  : { onRetry: () => void query.refetch() })}
                headingLevel="h2"
              />
            ) : rows.length === 0 ? (
              <EmptyState
                icon={CalendarClock}
                title={t(EMPTY_KEY[status])}
                // The hint describes a new request arriving: pending only.
                {...(status === 'pending'
                  ? { description: t('rescheduleRequests.emptyHint') }
                  : {})}
                headingLevel="h2"
              />
            ) : (
              <>
                <ul
                  className="flex flex-col divide-y divide-border"
                  aria-label={
                    status === 'pending'
                      ? t('rescheduleRequests.listLabel')
                      : t('route.rescheduleRequests')
                  }
                >
                  {rows.map((request) => {
                    const appointment = appointments.get(request.appointmentId);
                    const patient = patientLabel(t, request, appointment);
                    const taken = slotTaken.has(request.id);
                    return (
                      <li
                        key={request.id}
                        className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p dir="auto" className="text-body-sm font-medium text-text-primary">
                              {patient}
                            </p>
                            {atDesk && request.context === undefined ? null : atDesk ? (
                              /*
                               * The desk has no appointment-detail page, and the
                               * doctor's is not one it may open: the reference
                               * is shown, not linked. A bare row (no embedded
                               * details) is already named "Appointment APT-…"
                               * above, so the reference is not repeated.
                               */
                              <span
                                className="mt-0.5 inline-block font-mono text-caption text-text-secondary"
                                dir="ltr"
                              >
                                {request.appointmentId}
                              </span>
                            ) : (
                              <Link
                                to={routes.doctor.appointment(request.appointmentId)}
                                className="mt-0.5 inline-block rounded font-mono text-caption text-primary underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring"
                                dir="ltr"
                                aria-label={t('rescheduleRequests.openAppointment', {
                                  reference: request.appointmentId,
                                })}
                              >
                                {request.appointmentId}
                              </Link>
                            )}
                          </div>
                          <Badge variant={statusBadge(request).variant}>
                            {t(statusBadge(request).key)}
                          </Badge>
                        </div>

                        <dl className="grid grid-cols-[fit-content(50%)_minmax(0,1fr)] gap-x-4 gap-y-1 text-body-sm">
                          {/* The server sends `name: ''` when the hospital row is gone. */}
                          {request.context === undefined ||
                          request.context.hospital.name === '' ? null : (
                            <>
                              <dt className="text-text-secondary">
                                {t('rescheduleRequests.field.hospital')}
                              </dt>
                              <dd dir="auto" className="text-text-primary">
                                {request.context.hospital.name}
                              </dd>
                            </>
                          )}
                          {request.context?.doctor === undefined ? null : (
                            <>
                              <dt className="text-text-secondary">
                                {t('rescheduleRequests.field.doctor')}
                              </dt>
                              <dd dir="auto" className="text-text-primary">
                                {request.context.doctor.name}
                              </dd>
                            </>
                          )}
                          <dt className="text-text-secondary">
                            {t('rescheduleRequests.field.current')}
                          </dt>
                          <dd className="tabular-nums text-text-primary">
                            {request.context !== undefined
                              ? at(request.context.appointment.startsAt, request)
                              : appointment === undefined
                                ? t('rescheduleRequests.unavailable')
                                : at(appointment.dateTime)}
                          </dd>
                          <dt className="text-text-secondary">
                            {t('rescheduleRequests.field.requested')}
                          </dt>
                          <dd className="tabular-nums text-text-primary">
                            {t('rescheduleRequests.requestedValue', {
                              time: at(request.requestedSlot.startsAt, request),
                              minutes: request.requestedSlot.durationMin,
                            })}
                          </dd>
                          <dt className="text-text-secondary">
                            {t('rescheduleRequests.field.received')}
                          </dt>
                          <dd className="tabular-nums text-text-primary">
                            {at(request.createdAt, request)}
                          </dd>
                          {atDesk ? (
                            request.hasNote === true || request.note !== null ? (
                              <>
                                <dt className="text-text-secondary">
                                  {t('rescheduleRequests.field.note')}
                                </dt>
                                <dd className="text-text-primary">
                                  {t('rescheduleRequests.noteForDoctor')}
                                </dd>
                              </>
                            ) : null
                          ) : request.note === null ? null : (
                            <>
                              <dt className="text-text-secondary">
                                {t('rescheduleRequests.field.note')}
                              </dt>
                              <dd className="whitespace-pre-line text-text-primary">
                                {request.note}
                              </dd>
                            </>
                          )}
                        </dl>

                        {atDesk && request.context === undefined ? (
                          /*
                           * The desk reads no clinic zone, so a row without its
                           * hospital's falls to the device clock. Say so rather
                           * than let it pass for the hospital's time.
                           */
                          <p data-zone-note="device" className="text-caption text-text-secondary">
                            {t('rescheduleRequests.zone.device')}
                          </p>
                        ) : null}

                        {taken ? (
                          <Alert variant="warning" title={t('rescheduleRequests.slotTaken.title')}>
                            {t('rescheduleRequests.slotTaken.body')}
                          </Alert>
                        ) : null}

                        {request.status === 'pending' ? (
                          <div className="flex flex-wrap gap-2">
                            {taken ? null : (
                              <Button
                                size="sm"
                                leadingIcon={Check}
                                disabled={decide.isPending}
                                onClick={() => setApproving(request)}
                                aria-label={t('rescheduleRequests.approveLabel', {
                                  patient: isolate(patient),
                                })}
                              >
                                {t('rescheduleRequests.approve')}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="secondary"
                              leadingIcon={X}
                              disabled={decide.isPending}
                              onClick={() => {
                                setRejectError(null);
                                setRejecting(request);
                              }}
                              aria-label={t('rescheduleRequests.rejectLabel', {
                                patient: isolate(patient),
                              })}
                            >
                              {t('rescheduleRequests.reject')}
                            </Button>
                          </div>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
                {query.data.totalPages > 1 ? (
                  <Pagination
                    page={query.data.page}
                    pageSize={query.data.pageSize}
                    totalItems={query.data.totalItems}
                    onPageChange={setPage}
                    disabled={query.isFetching}
                  />
                ) : null}
              </>
            )}
          </Stack>
        </Card>
      </PageSections>

      <ConfirmationDialog
        open={approving !== null}
        onClose={() => {
          if (!decide.isPending) setApproving(null);
        }}
        onConfirm={confirmApprove}
        title={t('rescheduleRequests.confirmApprove.title')}
        description={
          approving === null
            ? undefined
            : t('rescheduleRequests.confirmApprove.body', {
                patient: isolate(patientLabel(t, approving, approvingAppointment)),
                requested: at(approving.requestedSlot.startsAt, approving),
              })
        }
        confirmLabel={t('rescheduleRequests.confirmApprove.confirm')}
        cancelLabel={t('rescheduleRequests.confirmApprove.keep')}
        tone="primary"
        loading={decide.isPending}
      />

      <Modal
        open={rejecting !== null}
        onClose={closeReject}
        size="sm"
        title={t('rescheduleRequests.rejectDialog.title')}
        description={t('rescheduleRequests.rejectDialog.body')}
        dismissible={!decide.isPending}
        footer={
          <>
            <Button variant="ghost" onClick={closeReject} disabled={decide.isPending}>
              {t('rescheduleRequests.rejectDialog.cancel')}
            </Button>
            <Button variant="destructive" loading={decide.isPending} onClick={confirmReject}>
              {t('rescheduleRequests.rejectDialog.confirm')}
            </Button>
          </>
        }
      >
        <Stack gap={3}>
          {rejectError === null ? null : (
            <Alert variant="error" title={t('rescheduleRequests.toast.failed')}>
              {rejectError}
            </Alert>
          )}
          <Textarea
            label={t('rescheduleRequests.rejectDialog.reasonLabel')}
            helperText={t('rescheduleRequests.rejectDialog.reasonHint', {
              min: REJECT_REASON_MIN,
              max: REJECT_REASON_MAX,
            })}
            error={
              reasonTouched && reasonInvalid
                ? t('rescheduleRequests.rejectDialog.reasonTooShort', { min: REJECT_REASON_MIN })
                : undefined
            }
            required
            value={reason}
            maxLength={REJECT_REASON_MAX}
            showCount
            rows={3}
            onChange={(event) => setReason(event.target.value)}
            onBlur={() => setReasonTouched(true)}
          />
        </Stack>
      </Modal>
    </PageContainer>
  );
}
