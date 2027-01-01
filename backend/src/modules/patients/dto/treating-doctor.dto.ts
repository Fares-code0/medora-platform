/** Wire shapes of `/patients/:patientId/treating-doctors` (ADR-065, D-065-05). */

/**
 * Whether the doctor is there for the patient today. `available`: a critical
 * lab result goes to them. `on_vacation`: it does, and to the Hospital Admin
 * as well. `unavailable`: the account, the verification or a permission stands
 * in the way, and nothing reaches them.
 */
export type TreatingDoctorAvailability = 'available' | 'on_vacation' | 'unavailable';

export interface TreatingDoctorView {
  /** The assignment. */
  readonly id: string;
  readonly doctorId: string;
  readonly fullName: string;
  readonly specialty: string;
  readonly role: 'primary' | 'consulting';
  readonly assignedAt: string;
  readonly availability: TreatingDoctorAvailability;
}

/** `POST …/:assignmentId/end`. */
export interface TreatingDoctorEndedView {
  readonly id: string;
  readonly endedAt: string;
}
