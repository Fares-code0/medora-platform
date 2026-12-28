/** The wire shape of the staff queue's rows (issue #83). */

import { appointmentStatusToWire, genderToWire } from '../dto/appointment-enums';
import { ageOn } from '../dto/appointment.dto';
import type { StaffRescheduleRequestView } from '../dto/staff-reschedule-request.dto';
import type { SlotTiming, StaffRequestRow } from '../repositories/patient-booking.repository';
import { maskMrn, maskName, maskPhone } from '../../../shared/phi';

import { toRequestView } from './reschedule-request.projection';

export function toStaffRequestView(
  row: StaffRequestRow,
  slots: ReadonlyMap<string, SlotTiming>,
  hospital: { readonly name: string; readonly timezone: string },
  now: Date,
  /** Whose queue this is: the appointment's doctor, or the hospital's desk. */
  audience: 'doctor' | 'desk',
): StaffRescheduleRequestView {
  const { patient, doctor } = row.appointment;
  return {
    ...toRequestView(row, slots),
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
