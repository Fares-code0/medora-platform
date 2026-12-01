import { AlertTriangle, ArrowUp } from 'lucide-react';

import { StatusBadge } from '@/components/patterns';
import { Avatar, Badge } from '@/components/ui';
import { useT } from '@/i18n';
import { cn } from '@/utils/cn';

import {
  APPOINTMENT_PRIORITY_META,
  APPOINTMENT_STATUS_META,
  type Appointment,
} from '../model/types';

/**
 * Small presentational cells shared by the table, the mobile cards, and
 * the details drawer — one implementation per visual.
 */

export function AppointmentPatientCell({ appointment }: { appointment: Appointment }) {
  const t = useT();
  /*
   * One line, not two. The stacked name-over-demographics block was the
   * tallest cell in the row and set the height of the whole worklist; age
   * and sex are metadata a clinician glances at, so they sit inline after
   * the name rather than claiming a second line of every row.
   */
  return (
    <div className="flex items-center gap-2">
      <Avatar name={appointment.patient.name} size="xs" decorative />
      <span dir="auto" className="truncate text-body-sm font-medium text-text-primary">
        {appointment.patient.name}
      </span>
      <span className="shrink-0 text-caption text-text-tertiary tabular-nums">
        {t('appointments.patient.ageSex', {
          age: t('appointments.patient.age', { count: appointment.patient.age }),
          sex: t(
            appointment.patient.gender === 'female'
              ? 'appointments.patient.femaleShort'
              : 'appointments.patient.maleShort',
          ),
        })}
      </span>
      {appointment.isNewPatient ? (
        <Badge variant="info">{t('appointments.patient.newBadge')}</Badge>
      ) : null}
    </div>
  );
}

/**
 * The appointment's hospital as a compact secondary line (#101) — the table's
 * Time cell and the Day/Week calendar cards. Same semantics as the details
 * drawer: a name the server sent is shown as sent, `null` (the server saying
 * there is none) reads "No hospital recorded", and absent (an older server)
 * draws nothing rather than borrowing the doctor's current hospital.
 *
 * A long name truncates; the full name stays in the `title` tooltip. `<bdi>`
 * keeps an Arabic name in its own order inside an LTR row, and a Latin one in
 * an RTL row.
 */
export function AppointmentHospitalLine({
  appointment,
  className,
}: {
  appointment: Appointment;
  className?: string;
}) {
  const t = useT();
  if (appointment.hospital === undefined) return null;
  if (appointment.hospital === null) {
    return (
      <span
        data-hospital="none"
        // Secondary, not tertiary: "no hospital recorded" is a statement about
        // the record, and the faintest tint is one a reader skips (see
        // styles/text-roles.test.ts). Italic keeps it apart from a real name.
        className={cn('block truncate text-caption italic text-text-secondary', className)}
      >
        {t('appointmentDetail.hospitalNone')}
      </span>
    );
  }
  const { name } = appointment.hospital;
  return (
    <span
      data-hospital=""
      title={name}
      className={cn('block truncate text-caption text-text-secondary', className)}
    >
      <bdi>{name}</bdi>
    </span>
  );
}

export function AppointmentStatusBadge({ appointment }: { appointment: Appointment }) {
  const t = useT();
  const meta = APPOINTMENT_STATUS_META[appointment.status];
  return <StatusBadge status={meta.kind} label={t(meta.labelKey)} />;
}

/**
 * Priority is an ordinal ramp (low → urgent), not a set of semantic states,
 * so badging all four values borrowed the status palette for a second
 * purpose: in adjacent columns, Normal rendered the same green as Confirmed
 * and High the same amber as Pending, and a reader could not tell which
 * column a colour belonged to.
 *
 * Two things separate the columns now. Only the exceptional values are
 * marked at all — Normal and Low, the great majority of rows, stay quiet
 * text — and the marked ones carry an ICON ON BARE GROUND rather than a
 * filled pill. Urgent still has to share amber and red with the status
 * vocabulary (both columns mean "needs attention", and inventing a hue for
 * priority would undo the palette reduction), so form carries what hue
 * cannot. It also keeps priority off colour alone, per WCAG 1.4.1.
 */
export function AppointmentPriorityBadge({ appointment }: { appointment: Appointment }) {
  const t = useT();
  const meta = APPOINTMENT_PRIORITY_META[appointment.priority];
  const label = t(meta.labelKey);

  if (appointment.priority !== 'high' && appointment.priority !== 'urgent') {
    return <span className="text-caption text-text-tertiary">{label}</span>;
  }

  const isUrgent = appointment.priority === 'urgent';
  const Icon = isUrgent ? AlertTriangle : ArrowUp;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 whitespace-nowrap text-caption font-semibold',
        isUrgent ? 'text-error' : 'text-warning',
      )}
    >
      <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" strokeWidth={2.25} />
      {label}
    </span>
  );
}
