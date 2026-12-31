/**
 * Who is on a patient's care team, and whether a care thread is open (#203).
 *
 * ## The care relationship is a live assignment, nothing weaker
 *
 * A doctor with a live `patient_doctor_assignments` row, made under an
 * employment that has not ended, at an active hospital, verified and in
 * practice, with an active account. ADR-054 O5: working at the patient's
 * hospital is not a care relationship. A booking is not one either until the
 * sources proposed in TREATMENT_RELATIONSHIP_ACCESS.md are approved. No other
 * staff role can hold one today.
 *
 * `app_rls.care_team_member` is the same rule in SQL, and Row-Level Security
 * applies it on its own; `patient-conversations.e2e-spec.ts` compares the two.
 *
 * ## Why `system` scope
 *
 * A patient's own scope cannot read assignments, employments or colleagues'
 * accounts. These reads are keyed on a patient the caller has already been
 * resolved to or reached, and select ids and public profile names only.
 */

import { Injectable } from '@nestjs/common';

import {
  DoctorPracticeStatus,
  DoctorVerificationStatus,
} from '../../../generated/prisma/enums';
import { PrismaService, runAsSystem } from '../../../shared/database';

export interface CareTeamMember {
  readonly userId: string;
  readonly doctorId: string;
  readonly name: string;
  readonly title: string | null;
  readonly specialty: string;
  readonly role: string;
  readonly hospitalId: string;
  readonly hospitalName: string;
  readonly hospitalMedicalRecordId: string;
}

@Injectable()
export class CareTeamRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** The live care team, the primary doctor first. `patientId` is `patients.id`. */
  async careTeam(patientId: string): Promise<readonly CareTeamMember[]> {
    const rows = await runAsSystem(
      async () =>
        await this.prisma.db.patientDoctorAssignment.findMany({
          where: {
            patientId,
            revokedAt: null,
            doctorEmployment: { is: { endedAt: null } },
            hospitalMedicalRecord: { is: { hospital: { is: { status: 'ACTIVE', deletedAt: null } } } },
            doctor: {
              is: {
                deletedAt: null,
                verificationStatus: DoctorVerificationStatus.VERIFIED,
                practiceStatus: { in: [DoctorPracticeStatus.ACTIVE, DoctorPracticeStatus.VACATION] },
                user: { is: { status: 'ACTIVE', deletedAt: null } },
              },
            },
          },
          select: {
            role: true,
            hospitalMedicalRecord: {
              select: { id: true, hospital: { select: { id: true, name: true } } },
            },
            doctor: {
              select: { id: true, userId: true, fullName: true, title: true, specialty: true },
            },
          },
          // `primary` sorts after `consulting`.
          orderBy: [{ role: 'desc' }, { assignedAt: 'asc' }, { id: 'asc' }],
        }),
    );

    return rows.flatMap((row) =>
      row.hospitalMedicalRecord === null
        ? []
        : [
            {
              userId: row.doctor.userId,
              doctorId: row.doctor.id,
              name: row.doctor.fullName,
              title: row.doctor.title,
              specialty: row.doctor.specialty,
              role: row.role,
              hospitalId: row.hospitalMedicalRecord.hospital.id,
              hospitalName: row.hospitalMedicalRecord.hospital.name,
              hospitalMedicalRecordId: row.hospitalMedicalRecord.id,
            },
          ],
    );
  }

  /** The active account linked to a patient record, or `null`. */
  async patientAccount(patientId: string): Promise<string | null> {
    const row = await runAsSystem(
      async () =>
        await this.prisma.db.patient.findFirst({
          where: { id: patientId, deletedAt: null, user: { is: { status: 'ACTIVE', deletedAt: null } } },
          select: { userId: true },
        }),
    );
    return row?.userId ?? null;
  }

  /**
   * Which of these care threads still have both parties: the patient's linked
   * account, and a care team member at the thread's hospital. The database
   * refuses a message to any other (`app_rls.care_thread_open`).
   */
  async openThreads(conversationIds: readonly string[]): Promise<ReadonlySet<string>> {
    if (conversationIds.length === 0) return new Set();
    const threads = await runAsSystem(
      async () =>
        await this.prisma.db.conversation.findMany({
          where: { id: { in: [...conversationIds] }, withPatient: true },
          select: {
            id: true,
            patientId: true,
            hospitalId: true,
            participants: { select: { userId: true } },
          },
        }),
    );

    const parties = new Map<string, { account: string | null; team: readonly CareTeamMember[] }>();
    for (const { patientId } of threads) {
      if (patientId === null || parties.has(patientId)) continue;
      parties.set(patientId, {
        account: await this.patientAccount(patientId),
        team: await this.careTeam(patientId),
      });
    }

    return new Set(
      threads
        .filter((thread) => {
          const party = thread.patientId === null ? undefined : parties.get(thread.patientId);
          if (party === undefined) return false;
          const ids = new Set(thread.participants.map((participant) => participant.userId));
          return (
            party.account !== null &&
            ids.has(party.account) &&
            party.team.some((member) => member.hospitalId === thread.hospitalId && ids.has(member.userId))
          );
        })
        .map((thread) => thread.id),
    );
  }

  async isOpen(conversationId: string): Promise<boolean> {
    return (await this.openThreads([conversationId])).has(conversationId);
  }
}
