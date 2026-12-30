import { useEffect, useRef, useState } from 'react';

import { Link } from 'react-router-dom';

import { Alert, ErrorState, Skeleton } from '@/components/feedback';
import { Stack } from '@/components/layout';
import { Select } from '@/components/ui';
import { isolateLtr, useT, useTx, type TranslateFn } from '@/i18n';
import { routes } from '@/routes';
import { cn } from '@/utils/cn';

import type { BookingScheduleState } from '../../hooks/useBookingSchedule';
import { WEEKDAY_LABEL_KEYS, type AvailabilityDay } from '../../model/availability';
import {
  BOOKING_DURATIONS,
  SLOT_STATE_LABEL_KEYS,
  hasWorkingHours,
  type BookingFailure,
  type BookingIssues,
} from '../../model/booking';
import type { DateKey } from '../../model/calendar';

import { BookingCalendar } from './BookingCalendar';

/**
 * Step 2 — Date & time.
 *
 * A calendar of the clinic's dates, the doctor's weekly hours, and the day's
 * slots for the chosen duration. A slot is disabled only for a reason the
 * server would also refuse it for (or because it is already past), and says
 * which; everything else is offered, and the server checks it on booking.
 *
 * The slot grid is a native radio group: one choice, arrow keys move it, and
 * a disabled radio is skipped — no custom keyboard handling to get wrong.
 */
export interface BookingScheduleStepProps {
  readonly scheduling: BookingScheduleState;
  readonly date: DateKey | null;
  readonly time: string | null;
  readonly durationMin: number;
  readonly onDateChange: (date: DateKey) => void;
  readonly onTimeChange: (time: string) => void;
  readonly onDurationChange: (durationMin: number) => void;
  /** The chosen time stopped being bookable (duration changed, the book refreshed). */
  readonly onTimeInvalidated: () => void;
  readonly issues: BookingIssues;
  /** The server's last refusal of a time, shown here until another time is chosen. */
  readonly failure: Extract<BookingFailure, { kind: 'slot' }> | null;
}

function rangesLabel(t: TranslateFn, day: AvailabilityDay): string {
  const windows = day.windows.map((range) => `${range.start}–${range.end}`).join(', ');
  const breaks = day.breaks.map((range) => `${range.start}–${range.end}`).join(', ');
  return breaks === ''
    ? isolateLtr(windows)
    : t('appt.schedule.withBreaks', { windows: isolateLtr(windows), breaks: isolateLtr(breaks) });
}

export function BookingScheduleStep({
  scheduling,
  date,
  time,
  durationMin,
  onDateChange,
  onTimeChange,
  onDurationChange,
  onTimeInvalidated,
  issues,
  failure,
}: BookingScheduleStepProps) {
  const t = useT();
  const tx = useTx();
  const { availability, schedule, timeZone, today, occupancyFailed } = scheduling;

  /*
   * A chosen time that stops being bookable — a longer duration no longer
   * fits before a break, or the refreshed book shows it taken — is cleared,
   * and the doctor is told which time and why, rather than left holding a
   * selection the server would refuse.
   */
  const [lostTime, setLostTime] = useState<string | null>(null);
  const selectedState =
    time === null || schedule === null
      ? null
      : (schedule.slots.find((slot) => slot.time === time)?.state ?? 'gone');
  useEffect(() => {
    if (time === null || selectedState === null || selectedState === 'available') return;
    setLostTime(time);
    onTimeInvalidated();
  }, [time, selectedState, onTimeInvalidated]);

  /* The refusal takes focus, so a screen reader hears it on arrival. */
  const failureRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (failure !== null) failureRef.current?.focus();
  }, [failure]);

  const zoneNote =
    timeZone === null
      ? t('publishedSlots.zone.device')
      : t('publishedSlots.zone.clinic', { zone: isolateLtr(timeZone) });

  return (
    <Stack gap={5}>
      {failure === null ? null : (
        <div ref={failureRef} tabIndex={-1} className="outline-none">
          <Alert variant="error" title={failure.title}>
            <p>{failure.message}</p>
            <p className="mt-1 text-caption">
              {failure.serverDetail === null
                ? null
                : `${
                    failure.refusedTime === null
                      ? t('appt.schedule.serverSaid', { detail: failure.serverDetail })
                      : t('appt.schedule.serverRefused', {
                          time: failure.refusedTime,
                          detail: failure.serverDetail,
                        })
                  } `}
              {t('appt.schedule.detailsKept')}
            </p>
          </Alert>
        </div>
      )}

      <p className="text-caption text-text-secondary">{zoneNote}</p>

      {availability.isPending ? (
        <div
          className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[repeat(2,minmax(0,1fr))]"
          aria-busy="true"
          aria-label={t('appt.schedule.loading')}
        >
          <Skeleton className="h-80 w-full" />
          <Skeleton className="h-80 w-full" />
        </div>
      ) : availability.isError ? (
        <ErrorState
          title={t('appt.hours.loadError')}
          error={availability.error}
          onRetry={() => void availability.refetch()}
        />
      ) : !hasWorkingHours(availability.data) ? (
        <Alert variant="warning" title={t('publishedSlots.emptyGrid.title')}>
          {tx('appt.schedule.noHoursBody', {
            link: (
              <Link
                className="font-medium text-primary underline"
                to={routes.doctor.settings('availability')}
              >
                {t('appt.schedule.setHours')}
              </Link>
            ),
          })}
        </Alert>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
          <Stack gap={4}>
            <BookingCalendar
              selected={date}
              onSelect={(next) => {
                setLostTime(null);
                onDateChange(next);
              }}
              availability={availability.data}
              today={today}
              error={issues.date}
            />

            <section aria-labelledby="booking-hours-heading">
              <h3
                id="booking-hours-heading"
                className="text-body-sm font-semibold text-text-primary"
              >
                {t('appt.schedule.yourHours')}
              </h3>
              <dl className="mt-2 divide-y divide-border rounded-surface border border-border">
                {availability.data.week.map((day) => {
                  const current = schedule?.weekday === day.weekday;
                  const open = day.open && day.windows.length > 0;
                  return (
                    <div
                      key={day.weekday}
                      className={cn(
                        'flex flex-wrap items-baseline justify-between gap-x-3 px-3 py-1.5 text-body-sm',
                        current && 'bg-primary-subtle',
                      )}
                    >
                      <dt
                        className={cn(
                          'font-medium',
                          open ? 'text-text-primary' : 'text-text-tertiary',
                        )}
                      >
                        {t(WEEKDAY_LABEL_KEYS[day.weekday])}
                        {current ? (
                          <span className="sr-only">{` ${t('appt.schedule.selectedDay')}`}</span>
                        ) : null}
                      </dt>
                      <dd
                        className={cn(
                          'tabular-nums',
                          open ? 'text-text-secondary' : 'text-text-tertiary',
                        )}
                      >
                        {open ? rangesLabel(t, day) : t('appt.schedule.notWorking')}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </section>
          </Stack>

          <Stack gap={4}>
            <Select
              label={t('appointments.column.duration')}
              required
              value={String(durationMin)}
              onChange={(value) => onDurationChange(Number(value))}
              options={BOOKING_DURATIONS.map((value) => ({
                value: String(value),
                label: t('appointments.durationMinutes', { minutes: value, count: value }),
              }))}
              helperText={t('appt.schedule.durationHint')}
              error={issues.duration}
              containerClassName="max-w-xs"
            />

            {lostTime === null || time !== null ? null : (
              <Alert variant="warning" title={t('appt.schedule.lostTitle', { time: lostTime })}>
                {t('appt.schedule.lostBody', { minutes: durationMin })}
              </Alert>
            )}

            {occupancyFailed ? (
              <Alert variant="warning" title={t('appt.schedule.uncheckedTitle')}>
                {t('appt.schedule.uncheckedBody')}
              </Alert>
            ) : null}

            {date === null ? (
              <p className="rounded-surface border border-dashed border-border p-6 text-center text-body-sm text-text-secondary">
                {t('appt.schedule.chooseDate')}
              </p>
            ) : schedule === null ? null : schedule.hours === null ? (
              <p className="rounded-surface border border-dashed border-border p-6 text-center text-body-sm text-text-secondary">
                {t('appt.schedule.closedDay', { weekday: t(WEEKDAY_LABEL_KEYS[schedule.weekday]) })}
              </p>
            ) : (
              <fieldset
                aria-describedby={issues.time === undefined ? undefined : 'booking-time-error'}
              >
                <legend className="text-body-sm font-semibold text-text-primary">
                  {t('appt.schedule.times')}
                  <span aria-hidden="true" className="text-error">
                    {' '}
                    *
                  </span>
                </legend>
                <p className="mt-0.5 text-caption text-text-secondary">
                  {t('appt.schedule.openCount', {
                    hours: rangesLabel(t, schedule.hours),
                    open: schedule.slots.filter((slot) => slot.state === 'available').length,
                    total: schedule.slots.length,
                  })}
                </p>

                {schedule.slots.length === 0 ||
                schedule.slots.every((slot) => slot.state !== 'available') ? (
                  <p className="mt-3 text-body-sm text-text-secondary" role="status">
                    {t('appt.schedule.noTimes', { minutes: durationMin })}
                  </p>
                ) : null}

                <div className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 xl:grid-cols-5">
                  {schedule.slots.map((slot) => {
                    const available = slot.state === 'available';
                    const checked = slot.time === time;
                    return (
                      <label
                        key={slot.time}
                        className={cn('block', !available && 'cursor-not-allowed')}
                      >
                        <input
                          type="radio"
                          name="booking-time"
                          className="peer sr-only"
                          value={slot.time}
                          checked={checked}
                          disabled={!available}
                          onChange={() => {
                            setLostTime(null);
                            onTimeChange(slot.time);
                          }}
                          aria-label={
                            available
                              ? t('appt.slot.range', { start: slot.time, end: slot.endTime })
                              : t('appt.slot.rangeState', {
                                  start: slot.time,
                                  end: slot.endTime,
                                  state: t(SLOT_STATE_LABEL_KEYS[slot.state]).toLowerCase(),
                                })
                          }
                        />
                        <span
                          className={cn(
                            'flex min-h-11 flex-col items-center justify-center rounded-control border px-2 py-1.5 text-center',
                            'transition-colors duration-fast',
                            'peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-primary',
                            available &&
                              !checked &&
                              'cursor-pointer border-border-strong bg-surface text-text-primary hover:border-primary hover:bg-primary-subtle',
                            checked && 'border-primary bg-primary text-text-inverse',
                            !available && 'border-border bg-surface-sunken text-text-disabled',
                          )}
                        >
                          <span className="text-body-sm font-semibold tabular-nums">
                            {slot.time}
                          </span>
                          <span className="text-caption">
                            {available
                              ? t('appt.slot.until', { end: slot.endTime })
                              : t(SLOT_STATE_LABEL_KEYS[slot.state])}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>

                {issues.time === undefined ? null : (
                  <p id="booking-time-error" className="mt-2 text-body-sm text-error" role="alert">
                    {issues.time}
                  </p>
                )}
              </fieldset>
            )}
          </Stack>
        </div>
      )}
    </Stack>
  );
}
