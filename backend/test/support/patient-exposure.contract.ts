/**
 * ADR-054 — the patient-visible projection contract.
 *
 * One place that enumerates, per patient-facing (`/me/*`) response, every
 * field it may carry, and per source table how every column is treated. The
 * contract test (`test/patient-exposure-contract.e2e-spec.ts`) fails when
 *
 *   · a DTO gains a field that is not listed here (compile time — the
 *     `Exhaustive` assertions below), or
 *   · a repository `select` reads a column that is not classified here, or
 *   · a table gains a column nobody has classified (schema scan).
 *
 * Adding to a list is therefore a deliberate, reviewed act, and the entry
 * must carry its ADR-054 status. **Listing a field here is not a decision to
 * expose it**: the lists record what is shipped today. Widening needs an
 * owner decision first (ADR-054 §4).
 */

import type {
  PatientAppointmentDetail,
  PatientAppointmentEvent,
  PatientAppointmentSummary,
  AppointmentDoctorView,
  AppointmentHospitalView,
  RescheduleRequestView,
} from '../../src/modules/appointments/dto/patient-appointment.dto';
import type { PatientLabOrderView } from '../../src/modules/labs/dto/patient-lab-status.dto';
import type { PatientInsuranceView } from '../../src/modules/patients/dto/patient-account-link.dto';
import type {
  PatientAccountView,
  PatientRecordView,
} from '../../src/modules/users/dto/self-profile.dto';

/** `true` only when `Keys` names every key of `T` — and nothing else. */
type Exhaustive<T, Keys extends PropertyKey> = [Exclude<keyof T, Keys>] extends [never]
  ? [Exclude<Keys, keyof T>] extends [never]
    ? true
    : false
  : false;

/**
 * Lists `Keys` and fails to compile when `T` has a field the list omits: the
 * missing names become a required second argument, so the call is an error.
 */
function keys<T>() {
  return <const K extends readonly (keyof T & string)[]>(
    list: K,
    ...missing: Exhaustive<T, K[number]> extends true ? [] : [unlisted: Exclude<keyof T, K[number]>]
  ): K => {
    void missing;
    return list;
  };
}

export type ExposureStatus = 'ESTABLISHED' | 'RESTRICTIVE-PRESERVED' | 'NEEDS OWNER CONFIRMATION';

/* ── Response allowlists ──────────────────────────────────────────── */

export const APPOINTMENT_DOCTOR_FIELDS = keys<AppointmentDoctorView>()([
  'id',
  'fullName',
  'title',
  'specialty',
  'photoUrl',
]);

export const APPOINTMENT_HOSPITAL_FIELDS = keys<AppointmentHospitalView>()([
  'id',
  'name',
  'timezone',
]);

/** `GET /me/appointments` item, and the head of the detail. */
export const APPOINTMENT_SUMMARY_FIELDS = keys<PatientAppointmentSummary>()([
  'id',
  'startsAt',
  'durationMin',
  'status',
  'priority',
  'reason',
  'isNewPatient',
  'isFollowUp',
  'visitType',
  'departmentName',
  'doctor',
  'hospital',
  'availableActions',
]);

/** `GET /me/appointments/:id` — summary plus these (the service adds `clinicTimezone`). */
export const APPOINTMENT_DETAIL_EXTRA_FIELDS = keys<
  Omit<PatientAppointmentDetail, keyof PatientAppointmentSummary>
>()(['notes', 'cancelledReason', 'events', 'pendingRescheduleRequest']);

/** Appended by `PatientAppointmentService.ownById`, outside `PatientAppointmentDetail`. */
export const APPOINTMENT_DETAIL_ENVELOPE_FIELDS = ['clinicTimezone'] as const;

export const APPOINTMENT_EVENT_FIELDS = keys<PatientAppointmentEvent>()([
  'action',
  'fromStatus',
  'toStatus',
  'occurredAt',
  'actor',
  'reason',
]);

export const RESCHEDULE_REQUEST_FIELDS = keys<RescheduleRequestView>()([
  'id',
  'appointmentId',
  'status',
  'requestedSlot',
  'note',
  'decisionReason',
  'createdAt',
  'decidedAt',
]);

/** `GET /me/lab-orders` item (ADR-050). */
export const LAB_STATUS_FIELDS = keys<PatientLabOrderView>()([
  'id',
  'testName',
  'category',
  'specimenType',
  'status',
  'requestedAt',
  'collectedAt',
  'completedAt',
  'hospital',
  'results',
]);

/** `GET /me/profile` → `patient` (contract P2.1). */
export const PROFILE_PATIENT_FIELDS = keys<PatientRecordView>()([
  'id',
  'fullName',
  'dateOfBirth',
  'age',
  'gender',
  'bloodType',
  'phone',
  'email',
  'address',
  'photoUrl',
  'registeredAt',
  'lastVisitAt',
]);

export const PROFILE_ACCOUNT_FIELDS = keys<PatientAccountView>()([
  'id',
  'firstName',
  'lastName',
  'displayName',
  'email',
  'phone',
  'emailVerified',
  'twoFactorEnabled',
  'avatarUrl',
]);

/** `GET /me/insurance` (ADR-050). */
export const INSURANCE_FIELDS = keys<PatientInsuranceView>()(['insurance', 'authorizations']);

/* ── Source-column classification ─────────────────────────────────── */

/**
 * - `projected`     reaches a patient response (possibly renamed / mapped)
 * - `join`          read by the server for logic or joins, never projected
 * - `withheld`      never selected for a patient response
 *
 * `owner` carries the ADR-054 status for projected columns whose visibility
 * is a product question, so the table in the ADR and the code cannot drift.
 */
export type ColumnTreatment = 'projected' | 'join' | 'withheld';

export interface ColumnRule {
  readonly treatment: ColumnTreatment;
  readonly status?: ExposureStatus;
}

const P = (status: ExposureStatus = 'ESTABLISHED'): ColumnRule => ({
  treatment: 'projected',
  status,
});
const J: ColumnRule = { treatment: 'join' };
const W: ColumnRule = { treatment: 'withheld' };

/** Prisma field name → rule. Every scalar of the model must appear. */
export const COLUMN_RULES: Readonly<Record<string, Readonly<Record<string, ColumnRule>>>> = {
  Appointment: {
    id: J,
    hospitalId: J,
    doctorEmploymentId: J,
    publicId: P(),
    startsAt: P(),
    durationMin: P(),
    status: P(),
    priority: P(),
    isNewPatient: P(),
    isFollowUp: P(),
    // `reason`: the visit reason, required, patient-typed at self-booking (ADR-049) — shown back.
    reason: P('ESTABLISHED'),
    // `notes`: one column written by staff AND patient; returned verbatim (contract P4.2). Q1.
    notes: P('NEEDS OWNER CONFIRMATION'),
    cancelledReason: P('ESTABLISHED'),
    patientId: W,
    doctorId: W,
    departmentId: W,
    visitTypeId: W,
    endsAt: W,
    completedAt: W,
    cancelledAt: W,
    // Read for logic, never projected: `cancelledReason` only for the patient's own cancellation (#79).
    cancelledBy: J,
    noShowAt: W,
    checkedInAt: W,
    createdAt: W,
    updatedAt: W,
    deletedAt: W,
    // Read for logic, never projected: `reason`/`notes` only when the patient created the appointment (#79).
    createdBy: J,
    updatedBy: W,
    hospitalDepartmentId: W,
    hospitalMedicalRecordId: W,
    publishedSlotId: W,
  },
  AppointmentEvent: {
    actorId: J,
    action: P(),
    fromStatus: P(),
    toStatus: P(),
    occurredAt: P(),
    // `reason`: staff-typed free text on approve/reject/reschedule events. Not ruled on by any ADR.
    reason: P('NEEDS OWNER CONFIRMATION'),
    id: W,
    appointmentId: W,
    actorName: W,
    detail: W,
  },
  LabOrder: {
    hospitalId: J,
    publicId: P(),
    status: P(),
    requestedAt: P(),
    collectedAt: P(),
    completedAt: P(),
    clinicalIndication: W,
    interpretation: W,
    hasCriticalResult: W,
    reviewedAt: W,
    reviewedBy: W,
    // In the patient's view (#236) to find a row, never in a response.
    id: J,
    patientId: J,
    testId: W,
    departmentId: W,
    orderedBy: W,
    priority: W,
    createdAt: W,
    updatedAt: W,
    deletedAt: W,
    createdBy: W,
    updatedBy: W,
    hospitalDepartmentId: W,
    hospitalMedicalRecordId: W,
    doctorEmploymentId: W,
  },
  Patient: {
    publicId: P(),
    fullName: P(),
    dateOfBirth: P(),
    gender: P(),
    phone: P(),
    email: P(),
    address: P(),
    photoUrl: P(),
    registeredAt: P(),
    lastVisitAt: P(),
    // Contract P2.1 returns it; contract P2.2 calls it "clinical-record identity". Q2.
    bloodType: P('NEEDS OWNER CONFIRMATION'),
    id: W,
    mrn: W,
    userId: W,
    status: W,
    riskLevel: W,
    medicalNotes: W,
    assignedDoctorId: W,
    createdAt: W,
    updatedAt: W,
    deletedAt: W,
    createdBy: W,
    updatedBy: W,
  },
};

/** Wire fields on the patient endpoints that stay NEEDS OWNER CONFIRMATION besides columns. */
export const WIRE_FIELD_STATUS: Readonly<Record<string, ExposureStatus>> = {
  'GET /me/lab-orders#testName': 'NEEDS OWNER CONFIRMATION',
};

/* ── Non-clinical staff responses ─────────────────────────────────── */

/**
 * Keys that must never appear in a response served to reception, Hospital
 * Admin or Platform Admin on a non-clinical route (oversight table, queue,
 * waiting room, masked directory). Compared case-insensitively on the key
 * name, anywhere in the body.
 */
export const STAFF_FORBIDDEN_CLINICAL_KEYS: readonly string[] = [
  'notes',
  'medicalNotes',
  'diagnosis',
  'diagnoses',
  'chiefComplaint',
  'assessment',
  'plan',
  'treatmentPlan',
  'instructions',
  'interpretation',
  'clinicalIndication',
  'results',
  'values',
  'allergies',
  'medications',
  'prescriptions',
  'medicalHistory',
  'vitalSigns',
  'riskLevel',
  'bloodType',
  'hasCriticalResult',
];
