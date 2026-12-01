import { ChevronLeft, ChevronRight } from 'lucide-react';

import { Button, IconButton, Input } from '@/components/ui';
import { formatDateRangeWith, formatDateWith, useT } from '@/i18n';

import type { AppointmentsView } from '../../hooks/useAppointmentListState';
import { clinicToday } from '../../model/booking';
import {
  addDays,
  addMonths,
  isValidDateKey,
  parseDateKey,
  startOfWeek,
  type DateKey,
} from '../../model/calendar';

/**
 * ‹ Today › date navigator for the calendar views (UX 2.4). Steps by
 * day/week/month depending on the active view; the native date input is
 * the toolbar date picker (jump anywhere).
 *
 * "Today" is the clinic's today (`timeZone`, #101), the same civil day the
 * day/week/month grids are laid out on — not the device's, which near
 * midnight can be a day either side of it.
 */

const MONTH_LABEL: Intl.DateTimeFormatOptions = { month: 'long', year: 'numeric' };
const DAY_LABEL: Intl.DateTimeFormatOptions = {
  weekday: 'long',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
};
const WEEK_RANGE: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short', year: 'numeric' };

function rangeLabel(view: AppointmentsView, date: DateKey): string {
  if (view === 'month') return formatDateWith(parseDateKey(date), MONTH_LABEL);
  if (view === 'week') {
    const start = startOfWeek(date);
    // Intl shapes the range: the language's own separator and punctuation.
    return formatDateRangeWith(parseDateKey(start), parseDateKey(addDays(start, 6)), WEEK_RANGE);
  }
  return formatDateWith(parseDateKey(date), DAY_LABEL);
}

export function CalendarDateNavigator({
  view,
  date,
  onDateChange,
  timeZone = null,
}: {
  view: AppointmentsView;
  date: DateKey;
  onDateChange: (date: DateKey) => void;
  /** The clinic's zone; `null` (default) for the device's. */
  timeZone?: string | null;
}) {
  const t = useT();
  const step = (direction: 1 | -1) => {
    if (view === 'month') onDateChange(addMonths(date, direction));
    else if (view === 'week') onDateChange(addDays(date, direction * 7));
    else onDateChange(addDays(date, direction));
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      <IconButton
        icon={ChevronLeft}
        size="sm"
        aria-label={t('appointments.calendar.previous')}
        onClick={() => step(-1)}
      />
      <Button
        variant="secondary"
        size="sm"
        onClick={() => onDateChange(clinicToday(new Date(), timeZone))}
      >
        {t('appointments.calendar.today')}
      </Button>
      <IconButton
        icon={ChevronRight}
        size="sm"
        aria-label={t('appointments.calendar.next')}
        onClick={() => step(1)}
      />
      <p aria-live="polite" className="min-w-0 text-body-sm font-semibold text-text-primary">
        {rangeLabel(view, date)}
      </p>
      <Input
        type="date"
        aria-label={t('appointments.calendar.jumpTo')}
        value={date}
        onChange={(event) => {
          if (isValidDateKey(event.target.value)) onDateChange(event.target.value);
        }}
        containerClassName="w-40"
      />
    </div>
  );
}
