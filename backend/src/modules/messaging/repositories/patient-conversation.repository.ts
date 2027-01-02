/**
 * The patient's own care threads (#203).
 *
 * Every read names the account **and** the patient record it is linked to, and
 * only threads marked `with_patient`. So an account linked to another record
 * later does not carry the old record's threads with it, and a colleague
 * thread that merely names the patient is never found.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The caller's account and the `PT-…` handle of the record it is linked to. */
export interface PatientParty {
  readonly userId: string;
  readonly patientPublicId: string;
}

const THREAD_SELECT = {
  unreadCount: true,
  conversation: {
    select: {
      id: true,
      topic: true,
      readOnly: true,
      hospitalId: true,
      lastActivityAt: true,
      participants: { select: { userId: true } },
    },
  },
} as const;

export type PatientThreadRow = Prisma.ConversationParticipantGetPayload<{
  select: typeof THREAD_SELECT;
}>;

export interface ThreadDoctor {
  readonly doctorId: string;
  readonly name: string;
  readonly title: string | null;
  readonly specialty: string;
}

function ownThreads(party: PatientParty): Prisma.ConversationParticipantWhereInput {
  return {
    userId: party.userId,
    conversation: {
      withPatient: true,
      deletedAt: null,
      patient: { is: { publicId: party.patientPublicId, userId: party.userId, deletedAt: null } },
    },
  };
}

@Injectable()
export class PatientConversationRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** `patients.id` of the caller's own record. */
  async patientId(party: PatientParty): Promise<string | null> {
    const row = await this.prisma.db.patient.findFirst({
      where: { publicId: party.patientPublicId, userId: party.userId, deletedAt: null },
      select: { id: true },
    });
    return row?.id ?? null;
  }

  async page(
    party: PatientParty,
    page: number,
    pageSize: number,
  ): Promise<{ rows: readonly PatientThreadRow[]; totalItems: number; unreadCount: number }> {
    const where = ownThreads(party);
    const [rows, totals] = await Promise.all([
      this.prisma.db.conversationParticipant.findMany({
        where,
        select: THREAD_SELECT,
        orderBy: [{ conversation: { lastActivityAt: 'desc' } }, { conversationId: 'asc' }],
        skip: (page - 1) * pageSize,
        take: pageSize,
      }),
      this.prisma.db.conversationParticipant.aggregate({
        where,
        _count: { _all: true },
        _sum: { unreadCount: true },
      }),
    ]);
    return { rows, totalItems: totals._count._all, unreadCount: totals._sum.unreadCount ?? 0 };
  }

  /** The thread if it is the caller's own, else `null` — the authorization check. */
  async thread(party: PatientParty, conversationId: string): Promise<PatientThreadRow | null> {
    if (!UUID.test(conversationId)) return null;
    return this.prisma.db.conversationParticipant.findFirst({
      where: { ...ownThreads(party), conversationId },
      select: THREAD_SELECT,
    });
  }

  /** Public profile names by account, for the other party of each thread. */
  async doctorsByUser(userIds: readonly string[]): Promise<ReadonlyMap<string, ThreadDoctor>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.prisma.db.doctor.findMany({
      where: { userId: { in: [...new Set(userIds)] } },
      select: { id: true, userId: true, fullName: true, title: true, specialty: true },
    });
    return new Map(
      rows.map((row) => [
        row.userId,
        { doctorId: row.id, name: row.fullName, title: row.title, specialty: row.specialty },
      ]),
    );
  }

  /** Hospital names — the directory every scope may read. */
  async hospitalNames(ids: readonly string[]): Promise<ReadonlyMap<string, string>> {
    if (ids.length === 0) return new Map();
    const rows = await this.prisma.db.hospital.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
