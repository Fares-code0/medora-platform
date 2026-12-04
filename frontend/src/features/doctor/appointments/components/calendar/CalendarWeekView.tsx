import { formatDateWith, useT } from '@/i18n';
import { cn } from '@/utils/cn';

import { clinicToday } from '../../model/booking';
import { parseDateKey, groupByDate, weekDays, type DateKey } from '../../model/calendar';
import type { Appointment } from '../../model/types';

import { CalendarAppointmentCard } from './CalendarAppointmentCard';

/**
 * Week view — Monday-first, seven day columns of appointment cards.
 * Today's column is highlighted; the grid scrolls horizontally below
 * lg so no day is lost on small screens (UX §5.2).
 */

const DAY_LABEL: Intl.DateTimeFormatOptions = {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
};

export function CalendarWeekView({
  date,
  appointments,
  onOpen,
  onOpenDay,
  timeZone = null,
}: {
  date: DateKey;
  appointments: readonly Appointment[];
  onOpen: (appointment: Appointment) => void;
  onOpenDay: (date: DateKey) => void;
  /** The clinic's zone the days are read in (the zone the server windows by); `null` for the device's. */
  timeZone?: string | null;
}) {
  const t = useT();
  const byDate = groupByDate(appointments, timeZone);
  const days = weekDays(date);
  const today = clinicToday(new Date(), timeZone);

  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-[840px] grid-cols-7 gap-2">
        {days.map((day) => {
          const dayAppointments = byDate.get(day) ?? [];
          const isToday = day === today;
          return (
            <section
              key={day}
              aria-label={formatDateWith(parseDateKey(day), DAY_LABEL)}
              className={cn(
                'flex min-h-40 flex-col gap-1.5 rounded-surface border border-border bg-background p-1.5',
                isToday && 'border-primary bg-primary-subtle',
              )}
            >
              <button
                type="button"
                onClick={() => onOpenDay(day)}
                aria-label={t('appointments.calendar.openDay', {
                  date: formatDateWith(parseDateKey(day), DAY_LABEL),
                })}
                className={cn(
                  'flex items-baseline justify-between rounded-control px-1 text-caption font-semibold',
                  'transition-colors duration-fast hover:text-primary',
                  isToday ? 'text-primary' : 'text-text-secondary',
                )}
              >
                <span>{formatDateWith(parseDateKey(day), { weekday: 'short' })}</span>
                <span className="tabular-nums">
                  {formatDateWith(parseDateKey(day), { day: 'numeric' })}
                </span>
              </button>
              {dayAppointments.map((appointment) => (
                <CalendarAppointmentCard
                  key={appointment.id}
                  appointment={appointment}
                  density="full"
                  onOpen={onOpen}
                  timeZone={timeZone}
                />
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}
