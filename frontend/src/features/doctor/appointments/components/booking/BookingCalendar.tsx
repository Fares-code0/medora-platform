import { useState } from 'react';

import { ChevronLeft, ChevronRight } from 'lucide-react';

import { IconButton } from '@/components/ui';
import { formatDateWith, useT } from '@/i18n';
import { cn } from '@/utils/cn';

import type { WeeklyAvailability } from '../../model/availability';
import { dateKeyAsUtcNoon, dateState } from '../../model/booking';
import { addMonths, monthGrid, type DateKey } from '../../model/calendar';

/**
 * The booking calendar: one month of the clinic's civil dates.
 *
 * Every date is a real button. A date before the clinic's today, or on a
 * weekday the doctor does not work, is disabled and says why in its name —
 * state is never carried by colour alone (ADR-0001). Dates are formatted as
 * UTC noon with `timeZone: 'UTC'`, so the label is the date key itself and
 * no device zone can shift it across midnight.
 */
export interface BookingCalendarProps {
  readonly selected: DateKey | null;
  readonly onSelect: (date: DateKey) => void;
  readonly availability: WeeklyAvailability;
  /** The clinic's today — the first bookable date. */
  readonly today: DateKey;
  readonly error?: string | undefined;
}

function firstOfMonth(date: DateKey): DateKey {
  return `${date.slice(0, 7)}-01`;
}

export function BookingCalendar({
  selected,
  onSelect,
  availability,
  today,
  error,
}: BookingCalendarProps) {
  const t = useT();
  const [month, setMonth] = useState<DateKey>(() => firstOfMonth(selected ?? today));
  const atFirstMonth = month <= firstOfMonth(today);
  const errorId = 'booking-date-error';

  return (
    <div
      className={cn(
        'rounded-surface border bg-surface p-3 sm:p-4',
        error === undefined ? 'border-border' : 'border-error',
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <IconButton
          icon={ChevronLeft}
          aria-label={t('appt.calendar.previousMonth')}
          variant="ghost"
          size="sm"
          disabled={atFirstMonth}
          onClick={() => setMonth((current) => addMonths(current, -1))}
        />
        <p className="text-body-sm font-semibold text-text-primary" aria-live="polite">
          {formatDateWith(dateKeyAsUtcNoon(month), {
            month: 'long',
            year: 'numeric',
            timeZone: 'UTC',
          })}
        </p>
        <IconButton
          icon={ChevronRight}
          aria-label={t('appt.calendar.nextMonth')}
          variant="ghost"
          size="sm"
          onClick={() => setMonth((current) => addMonths(current, 1))}
        />
      </div>

      <div
        role="group"
        aria-label={t('appt.calendar.label')}
        aria-describedby={error === undefined ? undefined : errorId}
        className="mt-3"
      >
        <div className="grid grid-cols-7 gap-1" aria-hidden="true">
          {(monthGrid(month)[0] ?? []).map((day) => (
            <span
              key={day.key}
              className="py-1 text-center text-caption font-medium text-text-tertiary"
            >
              {formatDateWith(dateKeyAsUtcNoon(day.key), { weekday: 'short', timeZone: 'UTC' })}
            </span>
          ))}
        </div>
        {monthGrid(month).map((week) => (
          <div key={week[0]?.key} className="mt-1 grid grid-cols-7 gap-1">
            {week.map((cell) => {
              if (!cell.inMonth) return <span key={cell.key} aria-hidden="true" />;
              const state = dateState(cell.key, availability, today);
              const isSelected = cell.key === selected;
              const isToday = cell.key === today;
              const dateLabel = formatDateWith(dateKeyAsUtcNoon(cell.key), {
                weekday: 'long',
                day: 'numeric',
                month: 'long',
                year: 'numeric',
                timeZone: 'UTC',
              });
              return (
                <button
                  key={cell.key}
                  type="button"
                  disabled={state !== 'open'}
                  aria-pressed={isSelected}
                  aria-label={t(`appt.calendar.${isToday ? 'today' : 'day'}.${state}`, {
                    date: dateLabel,
                  })}
                  onClick={() => onSelect(cell.key)}
                  className={cn(
                    'relative flex h-10 items-center justify-center rounded-control text-body-sm tabular-nums',
                    'transition-colors duration-fast',
                    state === 'open' &&
                      !isSelected &&
                      'font-medium text-text-primary hover:bg-primary-subtle',
                    state === 'closed' && 'cursor-not-allowed text-text-disabled line-through',
                    state === 'past' && 'cursor-not-allowed text-text-disabled',
                    isSelected && 'bg-primary font-semibold text-text-inverse',
                    isToday && !isSelected && 'ring-1 ring-inset ring-primary',
                  )}
                >
                  {Number(cell.key.slice(8))}
                </button>
              );
            })}
          </div>
        ))}
      </div>

      <p className="mt-3 text-caption text-text-secondary">{t('appt.calendar.hint')}</p>

      {error === undefined ? null : (
        <p id={errorId} className="mt-2 text-body-sm text-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
