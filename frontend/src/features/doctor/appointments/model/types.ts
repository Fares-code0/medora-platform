import {
  Ban,
  CalendarClock,
  CalendarRange,
  Check,
  CheckCheck,
  UserRoundX,
  X,
  type LucideIcon,
} from 'lucide-react';

import type { StatusKind } from '@/components/patterns';
import type { Gender } from '@/features/shared-domain/patient-identity';
import { formatLocale, translate, type MessageKey } from '@/i18n';
import { dayDiffFromToday } from '@/utils/dates';

/**
 * Appointments domain model — feature-local types mirroring the future
 * appointments list DTO (patient fields arrive denormalized on the list
 * payload). Statuses and priorities map onto the sanctioned P8
 * StatusBadge vocabulary; the action availability map is the typed
 * status machine (FRONTEND_ARCHITECTURE §9.2) — an illegal transition
 * button cannot render.
 */

export type AppointmentStatus =
  | 'scheduled'
  | 'confirmed'
  | 'pending'
  | 'completed'
  | 'cancelled'
  | 'rescheduled'
  | 'no-show'
  /** A reschedule has been proposed and the patient has not answered (API §5.8). */
  | 'awaiting-patient';

export type AppointmentPriority = 'low' | 'normal' | 'high' | 'urgent';

/**
 * A status's badge kind, and its label read in the active UI locale each time
 * it is read (a getter), so every consumer of `.label` is translated as is.
 */
function statusMeta(key: MessageKey, kind: StatusKind) {
  return {
    labelKey: key,
    get label(): string {
      return translate(formatLocale(), key);
    },
    kind,
  } as const;
}

export const APPOINTMENT_STATUS_META: Record<
  AppointmentStatus,
  { readonly labelKey: MessageKey; readonly label: string; readonly kind: StatusKind }
> = {
  scheduled: statusMeta('appointmentStatus.scheduled', 'scheduled'),
  confirmed: statusMeta('appointmentStatus.confirmed', 'confirmed'),
  pending: statusMeta('appointmentStatus.pending', 'pending'),
  completed: statusMeta('appointmentStatus.completed', 'completed'),
  cancelled: statusMeta('appointmentStatus.cancelled', 'cancelled'),
  /*
   * `scheduled`, not `awaiting`. A rescheduled appointment is not waiting on
   * anyone — the move already happened — and mapping it to `awaiting` painted
   * it the same amber as Pending in the column right beside it, so the one
   * status that needs a decision looked identical to one that does not.
   */
  rescheduled: statusMeta('appointmentStatus.rescheduled', 'scheduled'),
  'no-show': statusMeta('appointmentStatus.noShow', 'rejected'),
  'awaiting-patient': statusMeta('appointmentStatus.awaitingPatient', 'awaiting'),
};

/** A priority's badge kind and its label key, rendered with `t(meta.labelKey)`. */
export const APPOINTMENT_PRIORITY_META: Record<
  AppointmentPriority,
  { readonly labelKey: MessageKey; readonly kind: StatusKind }
> = {
  low: { labelKey: 'appointmentPriority.low', kind: 'archived' },
  normal: { labelKey: 'appointmentPriority.normal', kind: 'normal' },
  high: { labelKey: 'appointmentPriority.high', kind: 'expiring' },
  urgent: { labelKey: 'appointmentPriority.urgent', kind: 'critical' },
};

export const APPOINTMENT_STATUSES = Object.keys(
  APPOINTMENT_STATUS_META,
) as readonly AppointmentStatus[];
export const APPOINTMENT_PRIORITIES = Object.keys(
  APPOINTMENT_PRIORITY_META,
) as readonly AppointmentPriority[];

/** Denormalized patient display fields, as the list DTO will carry them. */
export interface AppointmentPatientSnapshot {
  readonly id: string;
  readonly name: string;
  readonly mrn: string;
  readonly phone: string;
  readonly age: number;
  readonly gender: Gender;
}

export interface Appointment {
  readonly id: string;
  readonly patient: AppointmentPatientSnapshot;
  readonly dateTime: string;
  readonly durationMin: number;
  readonly visitType: string;
  readonly department: string;
  readonly doctor: string;
  readonly status: AppointmentStatus;
  readonly priority: AppointmentPriority;
  readonly isNewPatient: boolean;
  readonly isFollowUp: boolean;
  readonly reason: string;
  readonly notes: string | null;
  /**
   * The transitions the server says this appointment allows, when the
   * source says — the API returns them on every appointment so the client
   * never computes them (API §5). Absent for the mock, which has no server
   * to ask; `availableActions` then falls back to the local machine.
   */
  readonly allowedActions?: readonly AppointmentAction[] | undefined;
  /**
   * The IANA zone this appointment's own hospital keeps (`timezone`, #101),
   * when the server sent a usable one. Its date and time are shown on that
   * wall clock: an appointment at a hospital other than the doctor's current
   * one must not borrow the current hospital's zone. Absent for the mock and
   * an older server, which fall back to the clinic's zone.
   */
  readonly timeZone?: string | undefined;
  /**
   * Where `timeZone` came from (`timezoneSource`, #101): the hospital's own
   * zone, or the platform's default because the appointment has no hospital
   * or its hospital's stored zone is unusable. Absent for the mock and an
   * older server, which say neither.
   */
  readonly timeZoneSource?: 'hospital' | 'platform_fallback' | undefined;
  /**
   * The appointment's hospital as the server names it (`hospital`, #101), or
   * `null` when the server says it has none or cannot read it. Absent when
   * the server did not send the field. Never inferred from the doctor's
   * current hospital.
   */
  readonly hospital?: { readonly id: string; readonly name: string } | null | undefined;
}

export const VISIT_TYPES: readonly string[] = [
  'Consultation',
  'Follow-up',
  'Annual check-up',
  'Lab review',
  'Medication review',
  'Procedure',
];

export const DEPARTMENTS: readonly string[] = [
  'General Medicine',
  'Cardiology',
  'Endocrinology',
  'Pulmonology',
  'Orthopedics',
];

/* ── Action availability (the status machine) ───────────────────── */

export type AppointmentAction =
  'approve' | 'reject' | 'propose-slots' | 'cancel' | 'reschedule' | 'complete' | 'no-show';

/** Each transition's label key (rendered with `t(meta.labelKey)`), tone and icon. */
export const APPOINTMENT_ACTION_META: Record<
  AppointmentAction,
  { readonly labelKey: MessageKey; readonly destructive: boolean; readonly icon: LucideIcon }
> = {
  approve: { labelKey: 'appointments.action.approve', destructive: false, icon: Check },
  reject: { labelKey: 'appointments.action.reject', destructive: true, icon: X },
  'propose-slots': {
    labelKey: 'appointments.action.proposeSlots',
    destructive: false,
    icon: CalendarRange,
  },
  cancel: { labelKey: 'appointments.action.cancel', destructive: true, icon: Ban },
  reschedule: {
    labelKey: 'appointments.action.reschedule',
    destructive: false,
    icon: CalendarClock,
  },
  complete: { labelKey: 'appointments.action.complete', destructive: false, icon: CheckCheck },
  'no-show': { labelKey: 'appointments.action.noShow', destructive: true, icon: UserRoundX },
};

/**
 * Which actions a doctor may take given status + time. Completion and
 * no-show only make sense once the slot has started (today or past);
 * terminal states offer nothing.
 */
export function availableActions(appointment: Appointment): readonly AppointmentAction[] {
  if (appointment.allowedActions !== undefined) return appointment.allowedActions;
  const diff = dayDiffFromToday(appointment.dateTime);
  switch (appointment.status) {
    case 'pending':
      // A request the doctor cannot take at the asked time can be answered
      // with alternatives rather than only declined (API §5.8).
      return ['approve', 'propose-slots', 'reject'];
    case 'scheduled':
    case 'confirmed':
    case 'rescheduled':
      return diff <= 0 ? ['complete', 'no-show', 'reschedule', 'cancel'] : ['reschedule', 'cancel'];
    case 'awaiting-patient':
      // A proposal is outstanding; it can only be resolved, not re-proposed.
      return ['reschedule', 'cancel'];
    case 'completed':
    case 'cancelled':
    case 'no-show':
      return [];
  }
}
