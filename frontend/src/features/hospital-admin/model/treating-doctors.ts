/**
 * Who treats a patient at this hospital (ADR-065, D-065-05; backend
 * `patients/controllers/treating-doctor.controller.ts`).
 *
 * Here because the Hospital Admin decides it. The server takes the hospital
 * from the session, so no request names one.
 */

/** `available`: receives the patient's critical results now. */
export type DoctorAvailability = 'available' | 'on_vacation' | 'unavailable';

export const DOCTOR_AVAILABILITIES: readonly DoctorAvailability[] = [
  'available',
  'on_vacation',
  'unavailable',
];

export type CareRole = 'primary' | 'consulting';

export const CARE_ROLES: readonly CareRole[] = ['primary', 'consulting'];

export interface TreatingDoctor {
  /** The assignment, which the end route takes. */
  readonly id: string;
  readonly doctorId: string;
  readonly fullName: string;
  readonly specialty: string;
  /** The primary doctor is neither chosen nor ended here. */
  readonly role: CareRole;
  readonly assignedAt: string;
  readonly availability: DoctorAvailability;
}

export interface AssignDoctorInput {
  readonly doctorId: string;
  readonly reason: string;
}

export interface EndAssignmentInput {
  readonly assignmentId: string;
  readonly reason: string;
}
