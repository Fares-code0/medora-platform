import { useEffect, useState } from 'react';

import { ArrowLeft, CalendarClock, Check, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { useAuth, useCan, useToast } from '@/app/providers';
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
import { useT, type MessageKey, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';
import { isApiError } from '@/types/api';

import {
  useRescheduleRequestDecisionMutation,
  useRescheduleRequestsQuery,
} from '../api/useAppointmentsQuery';
import { formatDateIn, formatTimeIn } from '../model/clinic-time';
import {
  isExpired,
  REJECT_REASON_MAX,
  REJECT_REASON_MIN,
  RESCHEDULE_REQUEST_STATUSES,
  type RescheduleRequest,
  type RescheduleRequestStatus,
} from '../model/reschedule-request-service';

/**
 * Reschedule requests (ADR-049) — the patients who asked, from the app, to
 * move an appointment on this doctor's book to another published slot.
 *
 * Reads one page of `GET /appointments/reschedule-requests` for the chosen
 * status (pending by default) and decides each with `…/:id/approve` or
 * `…/:id/reject`. Each item carries its patient, the appointment as it stands,
 * the doctor and the hospital, so no row looks anything up elsewhere.
 *
 * Answered by the appointment's doctor and by reception staff of its
 * hospital (D6): the same page serves both workspaces, and only its links
 * and wording follow the role.
 *
 * Every time of an item is shown on its own hospital's wall clock
 * (`hospital.timezone`) — a doctor of two hospitals reads each request in
 * the zone of the hospital it belongs to.
 *
 * Approving can meet `409 slot_taken`: someone took the requested slot while
 * the request waited. The server then moves nothing and the request stays
 * pending — the row says so and keeps offering Reject. A request older than
 * 48 hours is expired (D7): it reads "Expired" and a late decision answers
 * `409 request_expired`.
 */

const STATUS_KEY: Readonly<Record<RescheduleRequestStatus, MessageKey>> = {
  pending: 'rescheduleRequests.status.pending',
  approved: 'rescheduleRequests.status.approved',
  rejected: 'rescheduleRequests.status.rejected',
  withdrawn: 'rescheduleRequests.status.withdrawn',
  superseded: 'rescheduleRequests.status.superseded',
};

const EMPTY_KEY: Readonly<Record<RescheduleRequestStatus, MessageKey>> = {
  pending: 'rescheduleRequests.empty',
  approved: 'rescheduleRequests.empty.approved',
  rejected: 'rescheduleRequests.empty.rejected',
  withdrawn: 'rescheduleRequests.empty.withdrawn',
  superseded: 'rescheduleRequests.empty.superseded',
};

const STATUS_VARIANT: Readonly<Record<RescheduleRequestStatus, BadgeVariant>> = {
  pending: 'warning',
  approved: 'success',
  rejected: 'error',
  withdrawn: 'neutral',
  superseded: 'neutral',
};

const atIn = (iso: string, zone: string | null) =>
  `${formatDateIn(iso, zone)} ${formatTimeIn(iso, zone)}`;

/** The zone an item's times are shown in: its hospital's, else the device's. */
const zoneOf = (request: RescheduleRequest): string | null => request.hospital?.timezone ?? null;

function isSlotTaken(error: unknown): boolean {
  return isApiError(error) && error.kind === 'conflict' && error.code === 'slot_taken';
}

/** The sentence for a refusal other than `slot_taken`. */
function refusalMessage(t: TranslateFn, error: unknown): string {
  if (isApiError(error)) {
    // 503 `service_unavailable`: the doctor's schedule is locked mid-change.
    if (error.code === 'service_unavailable') return t('appointments.error.scheduleBusy');
    if (error.kind === 'forbidden') return forbiddenMessage(t, error.code);
    if (error.kind === 'not_found') return t('rescheduleRequests.error.notFound');
    if (error.kind === 'conflict') {
      // D7: 48 hours have passed; the row is refreshed and reads "Expired".
      if (error.code === 'request_expired') return t('rescheduleRequests.error.expired');
      return error.code === 'stale_write'
        ? t('rescheduleRequests.error.stale')
        : t('rescheduleRequests.error.notPending');
    }
  }
  return t('rescheduleRequests.error.generic');
}

/**
 * The 403s of the queue (D6), by their stable code. `hospital_scope_required`
 * is the queue's own answer for reception without an active hospital
 * affiliation; `clinical_standing_required` can only come from the global
 * authorization guard; anything else is the role refusal.
 */
function forbiddenMessage(t: TranslateFn, code: string | undefined): string {
  if (code === 'hospital_scope_required') return t('rescheduleRequests.error.noHospitalDesk');
  if (code === 'clinical_standing_required') return t('rescheduleRequests.error.noStanding');
  return t('rescheduleRequests.error.forbidden');
}

const descriptionProps = (description: string | undefined) =>
  description === undefined ? {} : { description };

/** Why the queue itself could not be read, when the reason is one worth naming. */
function queueErrorDescription(t: TranslateFn, error: unknown): string | undefined {
  if (!isApiError(error)) return undefined;
  if (error.kind === 'forbidden') return forbiddenMessage(t, error.code);
  if (error.kind === 'not_found') return t('rescheduleRequests.error.noProfile');
  return undefined;
}

function patientLabel(t: TranslateFn, request: RescheduleRequest) {
  return (
    request.patient?.name ??
    t('rescheduleRequests.unknownPatient', { reference: request.appointmentId })
  );
}

export function RescheduleRequestsPage() {
  const t = useT();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const reception = user?.role === 'reception';
  const can = useCan();
  // Reception's appointments page needs `appointments.reassign`; without it the
  // breadcrumb and back link go to the workspace home instead of a 403.
  const appointmentsHref = !reception
    ? routes.doctor.appointments
    : can('appointments.reassign')
      ? routes.reception.appointments
      : routes.reception.root;
  const [status, setStatus] = useState<RescheduleRequestStatus>('pending');
  const [page, setPage] = useState(1);
  const query = useRescheduleRequestsQuery(status, page);
  const decide = useRescheduleRequestDecisionMutation();
  // Deciding the last row of page N leaves it empty: step back to the last page
  // that exists rather than stranding the user on "no requests" at page N > 1.
  const totalPages = query.data?.totalPages;
  const itemCount = query.data?.items.length;
  useEffect(() => {
    if (page > 1 && itemCount === 0 && totalPages !== undefined && !query.isFetching) {
      setPage(Math.max(1, Math.min(page - 1, totalPages)));
    }
  }, [page, itemCount, totalPages, query.isFetching]);
  const at = (request: RescheduleRequest, iso: string) => atIn(iso, zoneOf(request));

  const [approving, setApproving] = useState<RescheduleRequest | null>(null);
  const [rejecting, setRejecting] = useState<RescheduleRequest | null>(null);
  const [reason, setReason] = useState('');
  const [reasonTouched, setReasonTouched] = useState(false);
  const [rejectError, setRejectError] = useState<string | null>(null);
  /** Requests whose approval met `409 slot_taken` — still pending, flagged in place. */
  const [slotTaken, setSlotTaken] = useState<ReadonlySet<string>>(new Set());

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
            title: t('rescheduleRequests.toast.failed'),
            description: refusalMessage(t, error),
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
          if (isApiError(error) && error.code === 'request_expired') {
            // Nothing left to reject: close the dialog; the list re-reads and shows "Expired".
            setRejecting(null);
            setReason('');
            setReasonTouched(false);
            setRejectError(null);
            toast({
              variant: 'error',
              title: t('rescheduleRequests.toast.failed'),
              description: refusalMessage(t, error),
            });
            return;
          }
          setRejectError(refusalMessage(t, error));
        },
      },
    );
  };

  return (
    <PageContainer width="lg">
      <PageSections>
        <ContentHeader
          title={t('route.rescheduleRequests')}
          caption={t(
            reception ? 'rescheduleRequests.captionReception' : 'rescheduleRequests.caption',
          )}
          icon={CalendarClock}
          tone="warning"
          breadcrumb={
            <Breadcrumb
              items={[
                {
                  label: t('nav.overview'),
                  href: reception ? routes.reception.root : routes.doctor.overview,
                },
                {
                  label: t('nav.appointments'),
                  href: appointmentsHref,
                },
                { label: t('route.rescheduleRequests') },
              ]}
            />
          }
          actions={
            <Button
              variant="ghost"
              leadingIcon={ArrowLeft}
              onClick={() => navigate(appointmentsHref)}
            >
              {t('timeOff.back')}
            </Button>
          }
        />

        <Card>
          <Stack gap={4}>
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

            {query.isPending ? (
              <Stack gap={3} aria-busy="true" aria-label={t('rescheduleRequests.loading')}>
                <Skeleton className="h-20 w-full" />
                <Skeleton className="h-20 w-full" />
              </Stack>
            ) : query.isError ? (
              <ErrorState
                title={t('rescheduleRequests.error')}
                {...descriptionProps(queueErrorDescription(t, query.error))}
                error={query.error}
                onRetry={() => void query.refetch()}
                headingLevel="h2"
              />
            ) : query.data.items.length === 0 ? (
              <EmptyState
                icon={CalendarClock}
                title={t(EMPTY_KEY[status])}
                description={t(
                  reception
                    ? 'rescheduleRequests.emptyHintReception'
                    : 'rescheduleRequests.emptyHint',
                )}
                headingLevel="h2"
              />
            ) : (
              <>
                <ul
                  className="flex flex-col divide-y divide-border"
                  aria-label={t('rescheduleRequests.listLabel')}
                >
                  {query.data.items.map((request) => {
                    const patient = patientLabel(t, request);
                    const taken = slotTaken.has(request.id);
                    const expired = isExpired(request);
                    const statusKey = expired
                      ? 'rescheduleRequests.status.expired'
                      : STATUS_KEY[request.status];
                    return (
                      <li
                        key={request.id}
                        className="flex flex-col gap-3 py-4 first:pt-0 last:pb-0"
                      >
                        <div className="flex flex-wrap items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-body-sm font-medium text-text-primary">
                              {patient}
                              {request.patient === undefined ? null : (
                                <span
                                  className="ms-2 font-mono text-caption text-text-secondary"
                                  dir="ltr"
                                >
                                  {request.patient.mrn}
                                </span>
                              )}
                            </p>
                            {reception ? (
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
                          <Badge variant={expired ? 'warning' : STATUS_VARIANT[request.status]}>
                            {t(statusKey)}
                          </Badge>
                        </div>

                        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1 text-body-sm">
                          {request.hospital === undefined ? null : (
                            <>
                              <dt className="text-text-secondary">
                                {t('rescheduleRequests.field.hospital')}
                              </dt>
                              <dd className="text-text-primary">{request.hospital.name}</dd>
                            </>
                          )}
                          {request.doctor === undefined ? null : (
                            <>
                              <dt className="text-text-secondary">
                                {t('rescheduleRequests.field.doctor')}
                              </dt>
                              <dd className="text-text-primary">{request.doctor.name}</dd>
                            </>
                          )}
                          <dt className="text-text-secondary">
                            {t('rescheduleRequests.field.current')}
                          </dt>
                          <dd className="tabular-nums text-text-primary">
                            {request.appointment === undefined
                              ? t('rescheduleRequests.unavailable')
                              : at(request, request.appointment.startsAt)}
                          </dd>
                          <dt className="text-text-secondary">
                            {t('rescheduleRequests.field.requested')}
                          </dt>
                          <dd className="tabular-nums text-text-primary">
                            {t('rescheduleRequests.requestedValue', {
                              time: at(request, request.requestedSlot.startsAt),
                              minutes: request.requestedSlot.durationMin,
                            })}
                          </dd>
                          <dt className="text-text-secondary">
                            {t('rescheduleRequests.field.received')}
                          </dt>
                          <dd className="tabular-nums text-text-primary">
                            {at(request, request.createdAt)}
                          </dd>
                          {request.note === null ? null : (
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

                        {expired ? (
                          <p className="text-caption text-text-secondary">
                            {t('rescheduleRequests.expiredHint')}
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
                                aria-label={t('rescheduleRequests.approveLabel', { patient })}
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
                              aria-label={t('rescheduleRequests.rejectLabel', { patient })}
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
                patient: patientLabel(t, approving),
                requested: at(approving, approving.requestedSlot.startsAt),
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
