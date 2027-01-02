/**
 * The care relationship, as a filter on `patient_doctor_assignments`: a live
 * assignment made under an employment that has not ended, at an ACTIVE
 * hospital where the patient still has a record, held by a verified doctor in
 * practice with an active `doctor` account (ADR-054 O5).
 *
 * One definition, because two modules answer the same question and may not
 * import each other (ADR-019): who may write with the patient (`messaging`),
 * and who is told about their critical result (`notifications`, ADR-065). A
 * capability is not part of it; each caller asks for the one its act needs.
 */

import type { Prisma } from '../../generated/prisma/client';
import { DoctorPracticeStatus, DoctorVerificationStatus } from '../../generated/prisma/enums';

/** The one role a care team member's account has. */
export const CARE_ROLE = 'doctor';

export function liveCareAssignment() {
  return {
    patient: { is: { deletedAt: null } },
    revokedAt: null,
    doctorEmployment: { is: { endedAt: null } },
    hospitalMedicalRecord: {
      is: { deletedAt: null, hospital: { is: { status: 'ACTIVE', deletedAt: null } } },
    },
    doctor: {
      is: {
        deletedAt: null,
        verificationStatus: DoctorVerificationStatus.VERIFIED,
        practiceStatus: { in: [DoctorPracticeStatus.ACTIVE, DoctorPracticeStatus.VACATION] },
        user: { is: { status: 'ACTIVE', deletedAt: null, role: { is: { code: CARE_ROLE } } } },
      },
    },
  } satisfies Prisma.PatientDoctorAssignmentWhereInput;
}
