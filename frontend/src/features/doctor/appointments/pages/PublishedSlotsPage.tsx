import { useRef, useState } from 'react';

import { ArrowLeft, CalendarPlus, X } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';

import { useToast } from '@/app/providers';
import { Alert, EmptyState, ErrorState, Skeleton } from '@/components/feedback';
import { ContentHeader, PageContainer, PageSections, Stack } from '@/components/layout';
import {
  Badge,
  Breadcrumb,
  Button,
  Card,
  ConfirmationDialog,
  Input,
  Pagination,
  Radio,
  RadioGroup,
  type BadgeVariant,
} from '@/components/ui';
import { formatDateWith, isolateLtr, useT, type MessageKey, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';

import {
  useAvailabilityQuery,
  usePublishedSlotsQuery,
  usePublishSlotsMutation,
  useWithdrawSlotMutation,
} from '../api/useAppointmentsQuery';
import { zoneOrDevice, type WeeklyAvailability } from '../model/availability';
import { clinicToday, hasWorkingHours, instantForWallClock } from '../model/booking';
import { addDays, type DateKey } from '../model/calendar';
import {
  MAX_SLOTS_PER_REQUEST,
  SLOT_DURATION_MAX,
  SLOT_DURATION_MIN,
  type PublishedSlot,
  type PublishedSlotStatus,
} from '../model/published-slot-service';
import {
  planSlots,
  publishRefusal,
  toPublishInput,
  withdrawRefusal,
  type DraftField,
  type Refusal,
  type SeriesMode,
  type SlotDraft,
} from '../model/published-slots';

/**
 * Published slots (DR-10, OD-08) — the online times this doctor offers
 * patients, at the active hospital the server derives from the session.
 *
 * Reads `GET /me/published-slots` for a date window, publishes one slot or a
 * back-to-back series with `POST /me/published-slots` (all or nothing, at
 * most 100), and withdraws an open slot with `DELETE …/:slotId`.
 *
 * Every time is entered and shown in the clinic's zone (`clinicTimezone`,
 * `GET /me/availability`), as the booking flow does; the page says which
 * zone, and says so too when the server named none and the device's is used.
 */

const STATUS_KEY: Readonly<Record<PublishedSlotStatus, MessageKey>> = {
  published: 'publishedSlots.status.published',
  booked: 'publishedSlots.status.booked',
  withdrawn: 'publishedSlots.status.withdrawn',
  past: 'publishedSlots.status.past',
};

const STATUS_VARIANT: Readonly<Record<PublishedSlotStatus, BadgeVariant>> = {
  published: 'success',
  booked: 'info',
  withdrawn: 'neutral',
  past: 'neutral',
};

const PAGE_SIZE = 20;
const DEFAULT_WINDOW_DAYS = 28;

function formatIn(iso: string, timeZone: string | null, options: Intl.DateTimeFormatOptions) {
  return formatDateWith(iso, timeZone === null ? options : { ...options, timeZone });
}

const slotDate = (iso: string, zone: string | null) =>
  formatIn(iso, zone, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });

const slotTime = (iso: string, zone: string | null) =>
  isolateLtr(formatIn(iso, zone, { hour: '2-digit', minute: '2-digit', hour12: false }));

function refusalText(t: TranslateFn, refusal: Refusal, times: readonly string[]): string {
  const base = t(refusal.key, refusal.params);
  // An unknown reason keeps the server's own sentence as the fallback.
  const sentence = refusal.detail === undefined ? base : `${base} (${refusal.detail})`;
  if (refusal.slotNumber === undefined) return sentence;
  const time = times[refusal.slotNumber - 1];
  return time === undefined
    ? t('publishedSlots.conflict.inSlot', { number: refusal.slotNumber, reason: sentence })
    : t('publishedSlots.conflict.atTime', { time: isolateLtr(time), reason: sentence });
}

export function PublishedSlotsPage() {
  const t = useT();
  const navigate = useNavigate();
  const availability = useAvailabilityQuery();

  return (
    <PageContainer width="lg">
      <PageSections>
        <ContentHeader
          title={t('route.publishedSlots')}
          caption={t('publishedSlots.caption')}
          icon={CalendarPlus}
          tone="primary"
          breadcrumb={
            <Breadcrumb
              items={[
                { label: t('nav.overview'), href: routes.doctor.overview },
                { label: t('nav.appointments'), href: routes.doctor.appointments },
                { label: t('route.publishedSlots') },
              ]}
            />
          }
          actions={
            <Button
              variant="ghost"
              leadingIcon={ArrowLeft}
              onClick={() => navigate(routes.doctor.appointments)}
            >
              {t('timeOff.back')}
            </Button>
          }
        />

        {/*
         * The clinic's zone comes with the working hours. Every time on this
         * page is read and entered in it, so nothing is shown until it is known.
         */}
        {availability.isPending ? (
          <Card>
            <Stack gap={3} aria-busy="true" aria-label={t('publishedSlots.zone.loading')}>
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
            </Stack>
          </Card>
        ) : availability.isError ? (
          <Card>
            <ErrorState
              title={t('publishedSlots.zone.error')}
              error={availability.error}
              onRetry={() => void availability.refetch()}
              headingLevel="h2"
            />
          </Card>
        ) : (
          <PublishedSlotsBody availability={availability.data} recheck={availability} />
        )}
      </PageSections>
    </PageContainer>
  );
}

function PublishedSlotsBody({
  availability,
  recheck,
}: {
  readonly availability: WeeklyAvailability;
  readonly recheck: {
    readonly isFetching: boolean;
    readonly refetch: () => Promise<{ readonly isError: boolean }>;
  };
}) {
  const t = useT();
  const { toast } = useToast();
  const zone = zoneOrDevice(availability.clinicTimezone);
  const now = new Date();
  const today = clinicToday(now, zone);

  /* ── The list window ─────────────────────────────────────────── */
  const [from, setFrom] = useState<DateKey>(today);
  const [to, setTo] = useState<DateKey>(addDays(today, DEFAULT_WINDOW_DAYS));
  const [page, setPage] = useState(1);
  const windowInvalid = from === '' || to === '' || to < from;
  const fromInstant = windowInvalid ? null : instantForWallClock(from, '00:00', zone);
  // `to` is exclusive on the server: the window ends at the start of the day after.
  const toInstant = windowInvalid ? null : instantForWallClock(addDays(to, 1), '00:00', zone);
  const list = usePublishedSlotsQuery(
    {
      from: fromInstant?.toISOString(),
      to: toInstant?.toISOString(),
      page,
      pageSize: PAGE_SIZE,
    },
    fromInstant !== null && toInstant !== null,
  );

  /* ── The publish form ────────────────────────────────────────── */
  const [draft, setDraft] = useState<SlotDraft>({
    date: today,
    firstStart: '09:00',
    mode: 'single',
    lastStart: '12:00',
    count: '4',
    durationMin: String(availability.defaultDurationMin),
  });
  const [touched, setTouched] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // The employment ending is not an input problem: it stays until re-checked.
  const [employmentEnded, setEmploymentEnded] = useState(false);
  const noGrid = !hasWorkingHours(availability);
  /* "Check again": the session's employment is re-read; the page unlocks only if it is back. */
  const recheckEmployment = () => {
    // `/me/availability` answers 404 for an account with no active employment, so a
    // successful re-read is the evidence it is back; a failed one keeps the lock.
    void recheck.refetch().then((result) => {
      if (result.isError) return;
      setEmploymentEnded(false);
      setRefusal(null);
    });
  };
  const publish = usePublishSlotsMutation();
  const plan = planSlots(draft, {
    timeZone: zone,
    bufferMin: availability.bufferMin,
    now,
  });
  const fieldIssue = (field: DraftField): string | undefined => {
    const fromServer = refusal?.fields?.[field];
    if (fromServer !== undefined) return t(fromServer);
    const local = plan.issues[field];
    return touched && local !== undefined ? t(local) : undefined;
  };

  /* One key per publish intent — reused for a retry of the same slots only. */
  const intent = useRef<{ signature: string; key: string } | null>(null);
  const keyFor = (signature: string): string => {
    if (intent.current?.signature !== signature) {
      intent.current = { signature, key: crypto.randomUUID() };
    }
    return intent.current.key;
  };

  const edit = (patch: Partial<SlotDraft>) => {
    setDraft((current) => ({ ...current, ...patch }));
    setRefusal(null);
  };

  /* The times of the request a refusal refers to, for "at 09:30: …". */
  const refusalTimes = useRef<readonly string[]>([]);

  const submit = () => {
    setTouched(true);
    if (plan.slots.length === 0 || publish.isPending || employmentEnded) return;
    const slots = toPublishInput(plan.slots);
    const times = plan.slots.map((slot) => slot.time);
    publish.mutate(
      { slots, idempotencyKey: keyFor(JSON.stringify(slots)) },
      {
        onSuccess: (created) => {
          setRefusal(null);
          setTouched(false);
          intent.current = null;
          toast({
            variant: 'success',
            title: t('publishedSlots.toast.published', { count: created.length }),
          });
        },
        onError: (error) => {
          refusalTimes.current = times;
          const next = publishRefusal(error);
          setRefusal(next);
          if (next.employmentEnded === true) setEmploymentEnded(true);
        },
      },
    );
  };

  /* ── Withdrawing ─────────────────────────────────────────────── */
  const [withdrawing, setWithdrawing] = useState<PublishedSlot | null>(null);
  const withdraw = useWithdrawSlotMutation();
  const confirmWithdraw = () => {
    const slot = withdrawing;
    if (slot === null || withdraw.isPending) return;
    withdraw.mutate(slot.id, {
      onSuccess: () => {
        setWithdrawing(null);
        toast({ variant: 'success', title: t('publishedSlots.toast.withdrawn') });
      },
      onError: (error) => {
        setWithdrawing(null);
        toast({
          variant: 'error',
          title: t('publishedSlots.toast.withdrawFailed'),
          description: t(withdrawRefusal(error)),
        });
      },
    });
  };

  const zoneNote =
    zone === null
      ? t('publishedSlots.zone.device')
      : t('publishedSlots.zone.clinic', { zone: isolateLtr(zone) });

  return (
    <>
      <Card>
        <Stack gap={4}>
          {noGrid ? (
            <Alert variant="info" title={t('publishedSlots.emptyGrid.title')}>
              {t('publishedSlots.emptyGrid.body')}{' '}
              <Link
                className="font-medium text-primary underline"
                to={routes.doctor.settings('availability')}
              >
                {t('publishedSlots.conflict.availabilityLink')}
              </Link>
            </Alert>
          ) : null}
          <div>
            <h2 className="text-h5 font-semibold text-text-primary">
              {t('publishedSlots.form.title')}
            </h2>
            <p className="mt-0.5 text-caption text-text-secondary">{zoneNote}</p>
          </div>

          <form
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <Stack gap={4}>
              <div className="grid gap-4 sm:grid-cols-3">
                <Input
                  type="date"
                  label={t('publishedSlots.form.date')}
                  value={draft.date}
                  min={today}
                  required
                  error={fieldIssue('date')}
                  onChange={(event) => edit({ date: event.target.value })}
                />
                <Input
                  type="time"
                  label={t('publishedSlots.form.firstStart')}
                  value={draft.firstStart}
                  required
                  error={fieldIssue('firstStart')}
                  onChange={(event) => edit({ firstStart: event.target.value })}
                />
                <Input
                  type="number"
                  inputMode="numeric"
                  label={t('publishedSlots.form.duration')}
                  helperText={t('publishedSlots.form.durationHint', {
                    min: SLOT_DURATION_MIN,
                    max: SLOT_DURATION_MAX,
                  })}
                  min={SLOT_DURATION_MIN}
                  max={SLOT_DURATION_MAX}
                  value={draft.durationMin}
                  required
                  error={fieldIssue('durationMin')}
                  onChange={(event) => edit({ durationMin: event.target.value })}
                />
              </div>

              <RadioGroup
                label={t('publishedSlots.form.mode')}
                name="published-slot-mode"
                value={draft.mode}
                orientation="horizontal"
                onChange={(value) => edit({ mode: value as SeriesMode })}
              >
                <Radio value="single" label={t('publishedSlots.form.mode.single')} />
                <Radio value="until" label={t('publishedSlots.form.mode.until')} />
                <Radio value="count" label={t('publishedSlots.form.mode.count')} />
              </RadioGroup>

              {draft.mode === 'until' ? (
                <Input
                  type="time"
                  label={t('publishedSlots.form.lastStart')}
                  value={draft.lastStart}
                  required
                  error={fieldIssue('lastStart')}
                  containerClassName="sm:max-w-xs"
                  onChange={(event) => edit({ lastStart: event.target.value })}
                />
              ) : draft.mode === 'count' ? (
                <Input
                  type="number"
                  inputMode="numeric"
                  label={t('publishedSlots.form.count')}
                  helperText={t('publishedSlots.form.countHint', {
                    max: MAX_SLOTS_PER_REQUEST,
                  })}
                  min={1}
                  max={MAX_SLOTS_PER_REQUEST}
                  value={draft.count}
                  required
                  error={fieldIssue('count')}
                  containerClassName="sm:max-w-xs"
                  onChange={(event) => edit({ count: event.target.value })}
                />
              ) : null}

              {draft.mode === 'single' ? null : (
                <p className="text-caption text-text-secondary">
                  {t('publishedSlots.form.seriesHint', {
                    buffer: availability.bufferMin,
                  })}
                </p>
              )}

              {plan.overCap === null ? null : (
                <Alert variant="warning" title={t('publishedSlots.preview.overCapTitle')}>
                  {t('publishedSlots.preview.overCap', {
                    count: plan.overCap,
                    max: MAX_SLOTS_PER_REQUEST,
                  })}
                </Alert>
              )}

              {plan.slots.length === 0 ? null : (
                <section aria-label={t('publishedSlots.preview.label')}>
                  <p className="text-body-sm font-medium text-text-primary">
                    {t('publishedSlots.preview.count', { count: plan.slots.length })}
                  </p>
                  <ul className="mt-2 flex flex-wrap gap-2">
                    {plan.slots.map((slot, index) => {
                      const refused = refusal?.slotIndex === index;
                      return (
                        <li
                          key={slot.startsAt}
                          data-refused={refused ? 'true' : undefined}
                          className={
                            refused
                              ? 'rounded-control border border-error bg-error-subtle px-2 py-1 text-caption tabular-nums text-text-primary'
                              : 'rounded-control border border-border px-2 py-1 text-caption tabular-nums text-text-primary'
                          }
                        >
                          {isolateLtr(`${slot.time}–${slot.endTime}`)}
                          {refused ? (
                            <span className="ms-1 font-medium">
                              {t('publishedSlots.preview.refused')}
                            </span>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              )}

              {refusal === null ? null : (
                <Alert variant="error" title={t('publishedSlots.error.publishTitle')}>
                  {refusalText(t, refusal, refusalTimes.current)}
                  {refusal.linkToAvailability === true ? (
                    <>
                      {' '}
                      <Link
                        className="font-medium text-primary underline"
                        to={routes.doctor.settings('availability')}
                      >
                        {t('publishedSlots.conflict.availabilityLink')}
                      </Link>
                    </>
                  ) : null}
                  {employmentEnded ? (
                    <div className="mt-2">
                      <Button
                        size="sm"
                        variant="secondary"
                        loading={recheck.isFetching}
                        onClick={recheckEmployment}
                      >
                        {t('publishedSlots.error.employmentEndedAction')}
                      </Button>
                    </div>
                  ) : null}
                </Alert>
              )}

              <div>
                <Button
                  type="submit"
                  leadingIcon={CalendarPlus}
                  loading={publish.isPending}
                  disabled={(plan.slots.length === 0 && touched) || employmentEnded}
                >
                  {plan.slots.length > 1
                    ? t('publishedSlots.form.submitMany', { count: plan.slots.length })
                    : t('publishedSlots.form.submit')}
                </Button>
              </div>
            </Stack>
          </form>
        </Stack>
      </Card>

      <Card>
        <Stack gap={4}>
          <h2 className="text-h5 font-semibold text-text-primary">
            {t('publishedSlots.list.title')}
          </h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Input
              type="date"
              label={t('publishedSlots.list.from')}
              value={from}
              onChange={(event) => {
                setFrom(event.target.value);
                setPage(1);
              }}
            />
            <Input
              type="date"
              label={t('publishedSlots.list.to')}
              value={to}
              error={windowInvalid ? t('publishedSlots.list.windowInvalid') : undefined}
              onChange={(event) => {
                setTo(event.target.value);
                setPage(1);
              }}
            />
          </div>

          {list.isPending ? (
            <Stack gap={3} aria-busy="true" aria-label={t('publishedSlots.list.loading')}>
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </Stack>
          ) : list.isError ? (
            <ErrorState
              title={t('publishedSlots.list.error')}
              error={list.error}
              onRetry={() => void list.refetch()}
              headingLevel="h3"
            />
          ) : list.data.items.length === 0 ? (
            <EmptyState
              icon={CalendarPlus}
              title={t('publishedSlots.list.empty')}
              description={t('publishedSlots.list.emptyHint')}
              headingLevel="h3"
            />
          ) : (
            <>
              <ul
                className="flex flex-col divide-y divide-border"
                aria-label={t('publishedSlots.list.label')}
              >
                {list.data.items.map((slot) => {
                  const time = slotTime(slot.startsAt, zone);
                  const date = slotDate(slot.startsAt, zone);
                  return (
                    <li
                      key={slot.id}
                      className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                    >
                      <div className="min-w-0">
                        <p className="text-body-sm font-medium tabular-nums text-text-primary">
                          {t('publishedSlots.list.when', { date, time })}
                        </p>
                        <p className="text-caption text-text-secondary">
                          {slot.appointmentId === null
                            ? t('publishedSlots.list.duration', { minutes: slot.durationMin })
                            : t('publishedSlots.list.durationBooked', {
                                minutes: slot.durationMin,
                                reference: isolateLtr(slot.appointmentId),
                              })}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <Badge variant={STATUS_VARIANT[slot.status]}>
                          {t(STATUS_KEY[slot.status])}
                        </Badge>
                        {slot.status === 'published' ? (
                          <Button
                            size="sm"
                            variant="secondary"
                            leadingIcon={X}
                            disabled={withdraw.isPending}
                            onClick={() => setWithdrawing(slot)}
                            aria-label={t('publishedSlots.withdrawLabel', { date, time })}
                          >
                            {t('publishedSlots.withdraw')}
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
              {list.data.totalPages > 1 ? (
                <Pagination
                  page={list.data.page}
                  pageSize={list.data.pageSize}
                  totalItems={list.data.totalItems}
                  onPageChange={setPage}
                  disabled={list.isFetching}
                />
              ) : null}
            </>
          )}
        </Stack>
      </Card>

      <ConfirmationDialog
        open={withdrawing !== null}
        onClose={() => {
          if (!withdraw.isPending) setWithdrawing(null);
        }}
        onConfirm={confirmWithdraw}
        title={t('publishedSlots.confirmWithdraw.title')}
        description={
          withdrawing === null
            ? undefined
            : t('publishedSlots.confirmWithdraw.body', {
                date: slotDate(withdrawing.startsAt, zone),
                time: slotTime(withdrawing.startsAt, zone),
              })
        }
        confirmLabel={t('publishedSlots.confirmWithdraw.confirm')}
        cancelLabel={t('publishedSlots.confirmWithdraw.keep')}
        tone="destructive"
        loading={withdraw.isPending}
      />
    </>
  );
}
