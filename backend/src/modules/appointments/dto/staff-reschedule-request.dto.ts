/**
 * The staff side of the reschedule-request queue (issue #83).
 *
 * `StaffRescheduleRequestView` is deliberately a separate type from the
 * patient's `RescheduleRequestView`: the patient routes (`/me/*`) keep
 * serving the narrow shape, and only the doctor's queue carries the
 * appointment, patient and place the doctor needs to decide. It *extends*
 * the patient shape, so a client that already reads a request keeps
 * reading it.
 */

import type { AppointmentPatientSnapshot } from './appointment.dto';
import type { RescheduleRequestView } from './patient-appointment.dto';

export interface StaffRescheduleRequestView extends RescheduleRequestView {
  /**
   * The request's version, ISO-8601 — the `ETag` an `If-Match` on approve /
   * reject must carry is `W/"<epoch ms of this>"` (ADR-055).
   */
  readonly updatedAt: string;
  /**
   * Same snapshot the doctor's own book embeds (API §5.1). For reception,
   * `name`, `mrn` and `phone` hold masked values; `id` identifies the patient.
   */
  readonly patient: AppointmentPatientSnapshot;
  /** The appointment as it stands now — what approving would move. */
  readonly appointment: {
    readonly startsAt: string;
    readonly durationMin: number;
    /** Wire status, as `AppointmentView.status`. */
    readonly status: string;
  };
  readonly doctor: { readonly id: string; readonly name: string };
  /** `timezone` is the hospital's served IANA zone, for rendering `startsAt` (M3). */
  readonly hospital: { readonly id: string; readonly name: string; readonly timezone: string };
}

/** The standard list envelope (`PaginatedAppointments` and the other lists). */
export interface StaffRescheduleRequestPage {
  readonly items: readonly StaffRescheduleRequestView[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}
