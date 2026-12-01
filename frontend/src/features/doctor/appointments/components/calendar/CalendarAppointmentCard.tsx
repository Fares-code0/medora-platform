import { StatusBadge } from '@/components/patterns';
import { isolate, isolateLtr, useT } from '@/i18n';
import { cn } from '@/utils/cn';

import { formatTimeIn } from '../../model/clinic-time';
import {
  APPOINTMENT_PRIORITY_META,
  APPOINTMENT_STATUS_META,
  type Appointment,
} from '../../model/types';
import { AppointmentHospitalLine } from '../AppointmentCells';

/**
 * Appointment card for the calendar views (UX 2.4). Two densities:
 * `full` (Day/Week — time, patient, hospital, status) and `chip` (Month
 * cells — one line; the hospital in its label and tooltip). Every card is a real button (keyboard-operable) opening
 * the details drawer; urgent/high priority carries a visible badge,
 * never color alone.
 */
export interface CalendarAppointmentCardProps {
  appointment: Appointment;
  density: 'full' | 'chip';
  onOpen: (appointment: Appointment) => void;
  /** The calendar's zone (the clinic's); `null`/absent for the device's. */
  timeZone?: string | null;
}

export function CalendarAppointmentCard({
  appointment,
  density,
  onOpen,
  timeZone = null,
}: CalendarAppointmentCardProps) {
  const t = useT();
  const formatTime = (iso: string) => formatTimeIn(iso, appointment.timeZone ?? timeZone);
  /*
   * QA M3: the calendar files and rows every card on its own (the clinic's)
   * clock, but a visit at a hospital in another zone reads its time on that
   * hospital's clock, as the table and drawer do. Rather than show one
   * visit at two different times across views, the card keeps the hospital's
   * time and says whose clock it is.
   */
  const ownZone = appointment.timeZone;
  const zoneNote =
    ownZone !== undefined && ownZone !== timeZone
      ? t('appointments.calendar.otherZone', { zone: isolateLtr(ownZone) })
      : null;
  const statusMeta = APPOINTMENT_STATUS_META[appointment.status];
  const statusLabel = t(statusMeta.labelKey);
  const isMuted = appointment.status === 'cancelled' || appointment.status === 'no-show';
  const showPriority = appointment.priority === 'high' || appointment.priority === 'urgent';

  if (density === 'chip') {
    /*
     * #101: a month cell is ~110px wide and already truncates the patient,
     * so a visible hospital line would only ever read "Riy…". The chip names
     * the hospital in its accessible label and its tooltip instead; a click
     * opens the drawer, which shows it in full. Absent (an older server) adds
     * nothing, as everywhere else. Names travel first-strong isolated, so an
     * Arabic name keeps its order inside the label and vice versa.
     */
    const hospitalText = (named: (name: string) => string): string[] =>
      appointment.hospital === undefined
        ? []
        : appointment.hospital === null
          ? [t('appointmentDetail.hospitalNone')]
          : [named(appointment.hospital.name)];
    // The locale's own list punctuation ("، " in Arabic and Persian), not a
    // hard-coded Latin comma.
    const separator = t('appointments.calendar.labelSeparator');
    const when = `${formatTime(appointment.dateTime)}${zoneNote === null ? '' : ` (${zoneNote})`}`;
    const label = [
      `${when} ${isolate(appointment.patient.name)}`,
      ...hospitalText(isolate),
      statusLabel,
    ].join(separator);
    // The tooltip is for sighted pointer users, so it carries no invisible
    // isolates; it sits on the content, not the button, so a screen reader
    // (which names the button from aria-label) does not hear it twice.
    const tooltip = [
      `${when} ${appointment.patient.name}`,
      ...hospitalText((name) => name),
      statusLabel,
    ].join(separator);
    return (
      <button
        type="button"
        onClick={() => onOpen(appointment)}
        aria-label={label}
        className={cn(
          'flex w-full items-center gap-1 truncate rounded-control border border-border bg-surface px-1.5 py-0.5 text-start text-caption',
          'transition-colors duration-fast ease-out hover:border-primary hover:bg-primary-subtle',
          isMuted && 'opacity-60',
        )}
      >
        <span
          data-chip-tooltip=""
          title={tooltip}
          className="flex min-w-0 flex-1 items-center gap-1"
        >
          <span className="shrink-0 font-mono text-text-secondary">
            {formatTime(appointment.dateTime)}
          </span>
          {zoneNote === null ? null : (
            <span data-zone-note="" className="shrink-0 text-text-secondary">
              {zoneNote}
            </span>
          )}
          <span dir="auto" className="truncate font-medium text-text-primary">
            {appointment.patient.name}
          </span>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => onOpen(appointment)}
      className={cn(
        'flex w-full flex-col gap-1 rounded-surface border border-border bg-surface p-2 text-start',
        // `hover:border-primary` is the whole hover affordance. The aliased
        // `hover:shadow-sm` added a second, border-coloured ring outside the
        // primary border on hover — a muddy double edge, not a lift.
        'transition-[border-color] duration-fast ease-out hover:border-primary',
        isMuted && 'opacity-60',
      )}
    >
      <span className="flex items-center justify-between gap-2">
        <span className="font-mono text-caption text-text-secondary tabular-nums">
          {t('appointments.calendar.timeAndDuration', {
            time: formatTime(appointment.dateTime),
            duration: t('appointments.durationMinutes', {
              minutes: appointment.durationMin,
              count: appointment.durationMin,
            }),
          })}
        </span>
        {showPriority ? (
          <StatusBadge
            status={APPOINTMENT_PRIORITY_META[appointment.priority].kind}
            label={t(APPOINTMENT_PRIORITY_META[appointment.priority].labelKey)}
          />
        ) : null}
      </span>
      {zoneNote === null ? null : (
        <span data-zone-note="" className="text-caption text-text-secondary">
          {zoneNote}
        </span>
      )}
      <span dir="auto" className="truncate text-body-sm font-medium text-text-primary">
        {appointment.patient.name}
      </span>
      {/* #101: Day/Week cards have the width for the hospital as its own line. */}
      <AppointmentHospitalLine appointment={appointment} className="max-w-full" />
      <span className="flex items-center justify-between gap-2">
        <span className="truncate text-caption text-text-tertiary">{appointment.visitType}</span>
        <StatusBadge status={statusMeta.kind} label={statusLabel} />
      </span>
    </button>
  );
}
