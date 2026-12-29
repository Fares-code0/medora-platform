/** The wire shape of the staff queue's rows (issue #83). */

import { appointmentStatusToWire, genderToWire } from '../dto/appointment-enums';
import { ageOn } from '../dto/appointment.dto';
import type {
  StaffRescheduleRequestDecision,
  StaffRescheduleRequestView,
} from '../dto/staff-reschedule-request.dto';
import type { RequestRow, SlotTiming, StaffRequestRow } from '../repositories/patient-booking.repository';
import { maskMrn, maskName, maskPhone } from '../../../shared/phi';

import { toRequestView } from './reschedule-request.projection';

/** Whose queue this is: the appointment's doctor, or the hospital's desk. */
export type StaffAudience = 'doctor' | 'desk';

/**
 * A request as staff read it. The patient's note is free text for the doctor;
 * the desk learns only that there is one (ADR-054 §15).
 */
export function toStaffDecisionView(
  row: RequestRow,
  slots: ReadonlyMap<string, SlotTiming>,
  audience: StaffAudience,
): StaffRescheduleRequestDecision {
  return {
    ...toRequestView(row, slots),
    note: audience === 'doctor' ? row.note : null,
    hasNote: row.note !== null,
  };
}

export function toStaffRequestView(
  row: StaffRequestRow,
  slots: ReadonlyMap<string, SlotTiming>,
  hospital: { readonly name: string; readonly timezone: string },
  now: Date,
  audience: StaffAudience,
): StaffRescheduleRequestView {
  const { patient, doctor } = row.appointment;
  return {
    ...toStaffDecisionView(row, slots, audience),
    updatedAt: row.updatedAt.toISOString(),
    // The doctor's own book already serves these six fields in the clear
    // (`appointment-projection.toView`). The desk reads the same identifiers
    // as its patient directory: masked, with the `PT-…` handle to refer by.
    patient: {
      id: patient.publicId,
      ...(audience === 'doctor'
        ? { name: patient.fullName, mrn: patient.mrn, phone: patient.phone }
        : { name: maskName(patient.fullName), mrn: maskMrn(patient.mrn), phone: maskPhone(patient.phone) }),
      age: ageOn(patient.dateOfBirth, now),
      gender: genderToWire(patient.gender),
    },
    appointment: {
      startsAt: row.appointment.startsAt.toISOString(),
      durationMin: row.appointment.durationMin,
      status: appointmentStatusToWire(row.appointment.status),
    },
    doctor: { id: doctor.id, name: doctor.fullName },
    hospital: { id: row.hospitalId, name: hospital.name, timezone: hospital.timezone },
  };
}
