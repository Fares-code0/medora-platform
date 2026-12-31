/**
 * Who is on a patient's care team, and whether a care thread is open (#203).
 *
 * ## The care relationship is a live assignment, nothing weaker
 *
 * A doctor with a live `patient_doctor_assignments` row, made under an
 * employment that has not ended, at an active hospital, verified and in
 * practice, with an active account. A patient record that was removed has none.
 * ADR-054 O5: working at the patient's hospital is not a care relationship. A booking is not one either until the
 * sources proposed in TREATMENT_RELATIONSHIP_ACCESS.md are approved. No other
 * staff role can hold one today.
 *
 * ## And the doctor can read and answer
 *
 * ADR-061 item 39 asks for the effective permissions too. The account's role is
 * `doctor` (a custom role based on it does not reach patients yet, #134) and it
 * holds `messages.send`, which every staff messaging route needs. That is
 * `PermissionResolver`, the evaluation the guard uses. So a patient never
 * writes to a doctor who cannot open the thread.
 *
 * `app_rls_private.care_team_member` and `app_rls.care_thread_open` are the same rule in
 * SQL, and Row-Level Security applies it on its own; the first leaves the
 * permission to the second. `patient-conversations.e2e-spec.ts` compares them.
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
import { PermissionResolver } from '../../../shared/authz';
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

/** The one role a care team member's account has. */
const CARE_ROLE = 'doctor';

@Injectable()
export class CareTeamRepository {
  constructor(
    private readonly prisma: PrismaService,
    private readonly permissions: PermissionResolver,
  ) {}

  /** The live care team, the primary doctor first. `patientId` is `patients.id`. */
  async careTeam(patientId: string): Promise<readonly CareTeamMember[]> {
    const rows = await runAsSystem(
      async () =>
        await this.prisma.db.patientDoctorAssignment.findMany({
          where: {
            patientId,
            patient: { is: { deletedAt: null } },
            revokedAt: null,
            doctorEmployment: { is: { endedAt: null } },
            hospitalMedicalRecord: { is: { hospital: { is: { status: 'ACTIVE', deletedAt: null } } } },
            doctor: {
              is: {
                deletedAt: null,
                verificationStatus: DoctorVerificationStatus.VERIFIED,
                practiceStatus: { in: [DoctorPracticeStatus.ACTIVE, DoctorPracticeStatus.VACATION] },
                user: { is: { status: 'ACTIVE', deletedAt: null, role: { is: { code: CARE_ROLE } } } },
              },
            },
          },
          select: {
            role: true,
            hospitalMedicalRecord: {
              select: { id: true, hospital: { select: { id: true, name: true } } },
            },
            doctor: {
              select: {
                id: true,
                userId: true,
                fullName: true,
                title: true,
                specialty: true,
                user: { select: { authzVersion: true } },
              },
            },
          },
          // `primary` sorts after `consulting`.
          orderBy: [{ role: 'desc' }, { assignedAt: 'asc' }, { id: 'asc' }],
        }),
    );

    const accounts = new Map(rows.map(({ doctor }) => [doctor.userId, doctor.user.authzVersion]));
    const messaging = new Set<string>();
    for (const [userId, authzVersion] of accounts) {
      const principal = { userId, roleCode: CARE_ROLE, authzVersion };
      if (await this.permissions.can(principal, 'messages.send')) messaging.add(userId);
    }

    return rows.flatMap((row) =>
      row.hospitalMedicalRecord === null || !messaging.has(row.doctor.userId)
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

    const parties = new Map<string, CareParties>();
    for (const { patientId } of threads) {
      if (patientId === null || parties.has(patientId)) continue;
      parties.set(patientId, await this.parties(patientId));
    }

    return new Set(
      threads
        .filter((thread) => {
          const party = thread.patientId === null ? undefined : parties.get(thread.patientId);
          return (
            party !== undefined &&
            bothAmong(party, thread.hospitalId, thread.participants.map((participant) => participant.userId))
          );
        })
        .map((thread) => thread.id),
    );
  }

  async isOpen(conversationId: string): Promise<boolean> {
    return (await this.openThreads([conversationId])).has(conversationId);
  }

  /** Are these accounts still the patient and one of their care team at this hospital? */
  async areParties(patientId: string, hospitalId: string, userIds: readonly string[]): Promise<boolean> {
    return bothAmong(await this.parties(patientId), hospitalId, userIds);
  }

  private async parties(patientId: string): Promise<CareParties> {
    return { account: await this.patientAccount(patientId), team: await this.careTeam(patientId) };
  }
}

interface CareParties {
  readonly account: string | null;
  readonly team: readonly CareTeamMember[];
}

function bothAmong(parties: CareParties, hospitalId: string | null, userIds: readonly string[]): boolean {
  return (
    parties.account !== null &&
    userIds.includes(parties.account) &&
    parties.team.some((member) => member.hospitalId === hospitalId && userIds.includes(member.userId))
  );
}
