/**
 * The care assignments of one patient at one hospital (ADR-065, D-065-05).
 *
 * Everything runs in the caller's own hospital scope, and every statement
 * names the hospital as well: a row of another hospital is neither read nor
 * written. In the database `patient_doctor_assignments_who_assigns` and
 * `…_who_ends` admit only the Hospital Admin of the row's hospital.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { liveCareAssignment } from '../../../shared/authz';
import { PrismaService, runAsSystem, runAsSystemWithin } from '../../../shared/database';

/** A patient's record at a hospital that has not removed the patient. */
export interface HospitalChart {
  readonly patientId: string;
  readonly publicId: string;
  readonly hospitalId: string;
  readonly hospitalMedicalRecordId: string;
}

export interface EligibleDoctor {
  readonly doctorId: string;
  readonly employmentId: string;
  readonly userId: string;
  readonly authzVersion: number;
}

const ASSIGNMENT = {
  id: true,
  role: true,
  assignedAt: true,
  doctor: { select: { id: true, userId: true, fullName: true, specialty: true, practiceStatus: true } },
} satisfies Prisma.PatientDoctorAssignmentSelect;

/**
 * Not ended, and made under an employment that has not ended either. An earlier
 * build could leave an assignment behind when a doctor moved to another
 * hospital. It gives neither alerts nor messages (`liveCareAssignment`); once
 * the doctor works here again, the patient is on their lists by it. Assigning
 * them anew ends it.
 */
const LIVE = {
  revokedAt: null,
  doctorEmployment: { is: { endedAt: null } },
} satisfies Prisma.PatientDoctorAssignmentWhereInput;

export type AssignmentRow = Prisma.PatientDoctorAssignmentGetPayload<{ select: typeof ASSIGNMENT }>;

export type AssignOutcome =
  | { readonly kind: 'assigned'; readonly row: AssignmentRow }
  /** The hospital removed the patient meanwhile. */
  | { readonly kind: 'patient_gone' }
  /** The employment ended meanwhile. */
  | { readonly kind: 'doctor_gone' };

@Injectable()
export class TreatingDoctorRepository {
  constructor(private readonly prisma: PrismaService) {}

  async chartAt(publicId: string, hospitalId: string): Promise<HospitalChart | null> {
    const record = await this.prisma.db.hospitalMedicalRecord.findFirst({
      where: { hospitalId, deletedAt: null, patient: { is: { publicId, deletedAt: null } } },
      select: { id: true, patientId: true },
    });
    return record === null
      ? null
      : { patientId: record.patientId, publicId, hospitalId, hospitalMedicalRecordId: record.id };
  }

  /** The live assignments, the primary doctor first. */
  async live({ patientId, hospitalId }: HospitalChart): Promise<readonly AssignmentRow[]> {
    return this.prisma.db.patientDoctorAssignment.findMany({
      where: { patientId, hospitalId, ...LIVE },
      // `primary` sorts after `consulting`.
      orderBy: [{ role: 'desc' }, { assignedAt: 'asc' }, { id: 'asc' }],
      select: ASSIGNMENT,
    });
  }

  /**
   * Those of these doctors who can treat at this hospital today: employed there
   * now, verified, in practice, with an active doctor's account. The rule is
   * that of `liveCareAssignment`, so nobody is assigned whom the alerts and the
   * messages would then pass over. Permissions are the caller's to ask.
   */
  async eligible(hospitalId: string, doctorIds: readonly string[]): Promise<readonly EligibleDoctor[]> {
    const rows = await this.prisma.db.doctorEmployment.findMany({
      where: {
        doctorId: { in: [...doctorIds] },
        hospitalId,
        endedAt: null,
        hospital: { is: { status: 'ACTIVE', deletedAt: null } },
        doctor: liveCareAssignment().doctor,
      },
      select: {
        id: true,
        doctorId: true,
        doctor: { select: { userId: true, user: { select: { authzVersion: true } } } },
      },
    });
    return rows.map(({ id, doctorId, doctor }) => ({
      doctorId,
      employmentId: id,
      userId: doctor.userId,
      authzVersion: doctor.user.authzVersion,
    }));
  }

  /**
   * Locks in the order in which the patient's removal does (the patient, then
   * the record), and the employment against its end, so neither can happen
   * between the check and the insert: both then find the new row and end it.
   * A second assignment of the same doctor fails on
   * `patient_doctor_assignments_one_live_per_hospital`, unless it was left
   * behind (`LIVE`): that one is ended first, as of the day the employment
   * ended. `system`: it can be a primary one.
   */
  async assign(
    chart: HospitalChart,
    doctor: EligibleDoctor,
    by: { readonly actorId: string; readonly now: Date },
    audit: (tx: Prisma.TransactionClient, row: AssignmentRow, leftBehindEnded: number) => Promise<void>,
  ): Promise<AssignOutcome> {
    const { patientId, hospitalId, hospitalMedicalRecordId } = chart;
    return this.prisma.$transaction(async (tx) => {
      const patient = await tx.$queryRaw<unknown[]>`
        SELECT 1 AS locked FROM patients WHERE id = ${patientId}::uuid AND deleted_at IS NULL FOR SHARE`;
      const record = await tx.$queryRaw<unknown[]>`
        SELECT 1 AS locked FROM hospital_medical_records
         WHERE id = ${hospitalMedicalRecordId}::uuid AND hospital_id = ${hospitalId}::uuid
           AND patient_id = ${patientId}::uuid AND deleted_at IS NULL FOR SHARE`;
      if (patient.length === 0 || record.length === 0) return { kind: 'patient_gone' };
      const employment = await tx.$queryRaw<unknown[]>`
        SELECT 1 AS locked FROM doctor_employments
         WHERE id = ${doctor.employmentId}::uuid AND hospital_id = ${hospitalId}::uuid
           AND doctor_id = ${doctor.doctorId}::uuid AND ended_at IS NULL FOR SHARE`;
      if (employment.length === 0) return { kind: 'doctor_gone' };

      const leftBehindEnded = await runAsSystemWithin(
        tx,
        () => tx.$executeRaw`
          UPDATE patient_doctor_assignments a SET revoked_at = greatest(e.ended_at, a.assigned_at)
            FROM doctor_employments e
           WHERE e.id = a.doctor_employment_id AND e.ended_at IS NOT NULL AND a.revoked_at IS NULL
             AND a.patient_id = ${patientId}::uuid AND a.hospital_id = ${hospitalId}::uuid
             AND a.doctor_id = ${doctor.doctorId}::uuid`,
      );
      const row = await tx.patientDoctorAssignment.create({
        data: {
          patientId,
          doctorId: doctor.doctorId,
          hospitalId,
          hospitalMedicalRecordId,
          doctorEmploymentId: doctor.employmentId,
          role: 'consulting',
          assignedAt: by.now,
          grantedBy: by.actorId,
        },
        select: ASSIGNMENT,
      });
      await audit(tx, row, leftBehindEnded);
      return { kind: 'assigned', row };
    });
  }

  /**
   * Whether the patient ever had a critical laboratory result here. `system`: a
   * Hospital Admin reads no laboratory order, and is not told the answer.
   */
  async hasCriticalResult({ patientId, hospitalId }: HospitalChart): Promise<boolean> {
    // Awaited inside: a query starts when it is awaited, and would start outside.
    const order = await runAsSystem(
      async () =>
        await this.prisma.db.labOrder.findFirst({
          where: { patientId, hospitalId, hasCriticalResult: true },
          select: { id: true },
        }),
    );
    return order !== null;
  }

  /** One live assignment, whatever its role. */
  async one({ patientId, hospitalId }: HospitalChart, id: string): Promise<AssignmentRow | null> {
    return this.prisma.db.patientDoctorAssignment.findFirst({
      where: { id, patientId, hospitalId, ...LIVE },
      select: ASSIGNMENT,
    });
  }

  /**
   * Ends an additional doctor's assignment; `false` when somebody did already.
   *
   * They can no longer open their conversations with the patient (#203), so
   * what was unread there must not stay on their badge. `system`: the caller is
   * a party to none of them. Every row, not only those with a count: the update
   * then waits for a message being sent right now.
   */
  async end(
    { patientId, hospitalId }: HospitalChart,
    { id, doctor }: AssignmentRow,
    now: Date,
    audit: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const { count } = await tx.patientDoctorAssignment.updateMany({
        where: { id, patientId, hospitalId, role: 'consulting', revokedAt: null },
        data: { revokedAt: now },
      });
      if (count === 0) return false;
      await runAsSystemWithin(tx, () =>
        tx.conversationParticipant.updateMany({
          where: {
            userId: doctor.userId,
            conversation: { is: { withPatient: true, patientId, hospitalId } },
          },
          data: { unreadCount: 0 },
        }),
      );
      await audit(tx);
      return true;
    });
  }
}
