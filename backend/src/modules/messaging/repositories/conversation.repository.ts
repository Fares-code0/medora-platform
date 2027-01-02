/**
 * Conversations and their per-viewer state (API §9.1, §9.2, §9.7).
 *
 * ## Membership is the authorization, and it is a join
 *
 * Every query here goes through `conversation_participants` with the
 * caller's `userId` in the predicate. There is no path that loads a
 * thread by id alone, so a later caller cannot forget a check that is
 * not optional — a thread the caller is not in is never loaded rather
 * than loaded and then rejected. `@@id([conversationId, userId])` makes
 * that lookup the primary key.
 *
 * ## Per-viewer state lives on the participant row
 *
 * Unread count, pinned, starred, archived, muted and the draft are the
 * participant's, not the thread's — DB §14.5 says why, and the sharpest
 * case is the draft: on the thread row it would be visible to everyone
 * in it.
 */

import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';

import { Prisma } from '../../../generated/prisma/client';
import { BADGE_COUNTS, CacheService } from '../../../shared/cache';
import { DoctorPracticeStatus, DoctorVerificationStatus } from '../../../generated/prisma/enums';
import { PrismaService, runAsSystem } from '../../../shared/database';
import { commitIdempotencyWithin } from '../../../shared/idempotency';
import { liveCareAssignment, type ClinicalReach } from '../../../shared/authz';
import type { MessagingFolder } from '../dto/messaging-enums';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A thread between a patient and one care team member, and its first message (#203). */
export interface NewCareThread {
  readonly authorId: string;
  readonly otherId: string;
  readonly topic?: string | undefined;
  readonly body: string;
  readonly patientId: string;
  readonly hospitalId: string;
  readonly hospitalMedicalRecordId: string;
}

export interface ConversationCriteria {
  readonly folder: MessagingFolder;
  readonly q?: string | undefined;
  readonly page: number;
  readonly pageSize: number;
}

/**
 * Who is reading, and where they work now. `hospitalId` is the one hospital
 * where the account has standing at this moment, read from its employment,
 * affiliation or role and never from the session; `null` when there is none.
 * `careHospitalId` is the same hospital for a doctor, `null` for every other
 * role: only a doctor can be in a care thread.
 */
export interface Viewer {
  readonly userId: string;
  readonly hospitalId: string | null;
  readonly careHospitalId: string | null;
}

/**
 * The threads a staff participant may still see. A care thread (#203) needs
 * more than membership: the reader must still be on the patient's care team
 * at the thread's hospital, and the patient's record still exist. A doctor
 * whose relationship or employment there ended, or who moved to another
 * hospital, no longer finds it.
 *
 * A thread between colleagues belongs to one hospital (OD-12), and the list of
 * its participants outlives their employment. So membership is not enough
 * there either: the reader must work at that hospital now. One that belongs to
 * no hospital is nobody's.
 *
 * One between colleagues about a patient asks for more, and is not in this
 * filter: `openStaffThreads`.
 */
export function visibleTo(viewer: Viewer): Prisma.ConversationWhereInput {
  const { userId, hospitalId: staffHospitalId, careHospitalId: hospitalId } = viewer;
  // No hospital, no thread. Never `staffHospitalId: null`, which would match one without a hospital.
  if (staffHospitalId === null) return { id: { in: [] } };
  const colleagues = { withPatient: false, patientId: null, staffHospitalId };
  if (hospitalId === null) return colleagues;
  return {
    OR: [
      colleagues,
      {
        withPatient: true,
        hospitalId,
        hospitalMedicalRecord: { is: { deletedAt: null } },
        patient: {
          is: {
            deletedAt: null,
            careAssignments: {
              some: {
                hospitalId,
                revokedAt: null,
                doctorEmployment: { is: { endedAt: null } },
                doctor: { is: { userId } },
              },
            },
          },
        },
      },
    ],
  };
}

/**
 * Which of these conversations between colleagues the reader may open now; of
 * all of theirs about a patient when `ids` is left out.
 *
 * The rule is the database's own, `app_rls.readable_threads_ctx`, asked here so
 * that there is one: somebody in the conversation treats the patient at its
 * hospital today, and the reader is that doctor or was asked in, and is not a
 * doctor whose care of the patient has ended since they joined.
 */
export async function openStaffThreads(
  db: Pick<Prisma.TransactionClient, '$queryRaw'>,
  { userId, hospitalId }: Viewer,
  ids?: readonly string[],
): Promise<string[]> {
  if (hospitalId === null || !UUID.test(userId)) return [];
  const rows = await db.$queryRaw<{ id: string }[]>(
    openStaffThreadIds(userId, hospitalId, ids === undefined ? undefined : Prisma.sql`${[...ids]}::uuid[]`),
  );
  return rows.map(({ id }) => id);
}

function openStaffThreadIds(userId: string, hospitalId: string, ids?: Prisma.Sql): Prisma.Sql {
  const mine = Prisma.sql`ARRAY(
    SELECT c.id FROM public.conversation_participants p JOIN public.conversations c ON c.id = p.conversation_id
     WHERE p.user_id = ${userId}::uuid AND NOT c.with_patient AND c.patient_id IS NOT NULL
       AND c.staff_hospital_id = ${hospitalId}::uuid)`;
  return Prisma.sql`SELECT t.id FROM app_rls.readable_threads_ctx(
    'hospital', ${userId}::uuid, ${hospitalId}::uuid, NULL::uuid, ${ids ?? mine}) AS t(id)`;
}

const MEMBERSHIP_SELECT = {
  conversationId: true,
  userId: true,
  unreadCount: true,
  lastReadAt: true,
  conversation: {
    select: {
      id: true,
      patientId: true,
      withPatient: true,
      staffHospitalId: true,
      readOnly: true,
      kind: true,
      topic: true,
    },
  },
} as const;

const LIST_SELECT = {
  conversationId: true,
  unreadCount: true,
  pinned: true,
  starred: true,
  archived: true,
  muted: true,
  draft: true,
  lastReadAt: true,
  conversation: {
    select: {
      id: true,
      kind: true,
      topic: true,
      patientId: true,
      withPatient: true,
      readOnly: true,
      lastActivityAt: true,
      participants: { select: { userId: true } },
    },
  },
} as const;

/**
 * The last live message of each listed thread is read by `lastMessages`,
 * not as a nested `messages: { take: 1 }`: Prisma loads that relation as
 * every message of every thread on the page (`WHERE conversation_id IN
 * (…) ORDER BY sent_at DESC`, no LIMIT) and slices in memory, so the cost
 * grows with thread length, and under RLS each of those rows pays the
 * participant check. Database performance review 2026-11-28: 25–33 ms /
 * 1,621 buffers for a 20-thread page → 1.4 ms / 140 buffers.
 */
type LastMessage = Prisma.MessageGetPayload<{
  select: { id: true; authorId: true; body: true; sentAt: true; kind: true };
}>;

/**
 * The six folders, transcribed from `messaging/model/selectors.ts`'s
 * `inFolder`.
 *
 * Five of the six are "not archived, and …" — archiving is the one state
 * that takes a thread out of every other folder, which is what makes it
 * filing rather than another flag.
 *
 * `sent` is the only folder that is not a column: it asks whether the
 * **last** message is the caller's. "Last" is `lastMessages`' own rule, so a
 * thread listed here shows a last message of the caller's.
 */
function inFolder(folder: MessagingFolder, userId: string): Prisma.Sql {
  switch (folder) {
    case 'unread':
      return Prisma.sql`NOT p.archived AND p.unread_count > 0`;
    case 'starred':
      return Prisma.sql`NOT p.archived AND p.starred`;
    case 'drafts':
      return Prisma.sql`NOT p.archived AND p.draft <> ''`;
    case 'archived':
      return Prisma.sql`p.archived`;
    case 'sent':
      return Prisma.sql`NOT p.archived AND ${userId}::uuid = (
        SELECT m.author_id
          FROM public.messages m
         WHERE m.conversation_id = p.conversation_id AND m.deleted_at IS NULL
         ORDER BY m.sent_at DESC
         LIMIT 1)`;
    case 'inbox':
    default:
      return Prisma.sql`NOT p.archived`;
  }
}

@Injectable()
export class ConversationRepository {
  constructor(
    private readonly prisma: PrismaService,
    /**
     * Badge invalidation (RM M31.1). `unread_count` and `archived` on
     * `conversation_participants` are half of every participant's badge,
     * so each write here bumps the badges it touched — after the commit.
     */
    private readonly cache: CacheService,
  ) {}

  async list(
    viewer: Viewer,
    criteria: ConversationCriteria,
  ): Promise<{ rows: readonly ParticipantRow[]; totalItems: number }> {
    const { userId, hospitalId } = viewer;
    if (!UUID.test(userId) || hospitalId === null) return { rows: [], totalItems: 0 };

    const { ids, totalItems } = await this.threadPage({ ...viewer, hospitalId }, criteria);
    if (ids.length === 0) return { rows: [], totalItems };

    const found = await this.prisma.db.conversationParticipant.findMany({
      where: { userId, conversationId: { in: ids } },
      select: LIST_SELECT,
    });
    const byId = new Map(found.map((row) => [row.conversationId, row]));
    const page = ids.flatMap((id) => byId.get(id) ?? []);

    const last = await this.lastMessages(page.map((row) => row.conversationId));
    const rows = page.map((row) => {
      const message = last.get(row.conversationId);
      return { ...row, conversation: { ...row.conversation, messages: message === undefined ? [] : [message] } };
    });

    return { rows, totalItems };
  }

  /**
   * The newest live message of each thread: one index probe per thread on
   * `messages (conversation_id, sent_at DESC)`, read under the caller's RLS
   * context like every other statement here. Ties on `sent_at` resolve as
   * the nested `take: 1` did — by the index's order — which is not a
   * documented order either way. `kind` is returned as Prisma's enum name:
   * `message_kind`'s labels are the lower-case `@map`s of `TEXT` / `SYSTEM`.
   */
  async lastMessages(conversationIds: readonly string[]): Promise<ReadonlyMap<string, LastMessage>> {
    if (conversationIds.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<(LastMessage & { conversationId: string })[]>`
      SELECT m.id::text AS "id", m.author_id::text AS "authorId", m.body AS "body",
             m.sent_at AS "sentAt", upper(m.kind::text) AS "kind", c.id::text AS "conversationId"
        FROM unnest(${[...conversationIds]}::uuid[]) AS c(id)
        CROSS JOIN LATERAL (
          SELECT id, author_id, body, sent_at, kind
            FROM public.messages
           WHERE conversation_id = c.id AND deleted_at IS NULL
           ORDER BY sent_at DESC
           LIMIT 1) m`;
    return new Map(
      rows.map(({ conversationId, ...message }) => [conversationId, message] as const),
    );
  }

  /**
   * One page of thread ids and the size of the whole folder, in one statement:
   * the access rules on `conversations` are decided once for both. Pinned
   * first, then most recently active, the order the thread list renders in.
   */
  private async threadPage(
    viewer: Viewer & { readonly hospitalId: string },
    criteria: ConversationCriteria,
  ): Promise<{ ids: string[]; totalItems: number }> {
    const { userId } = viewer;
    const care = await this.visibleCareThreads(viewer);
    const pattern = criteria.q === undefined ? undefined : `%${criteria.q}%`;
    const matches =
      pattern === undefined
        ? Prisma.empty
        : Prisma.sql`AND (c.topic ILIKE ${pattern} OR EXISTS (
            SELECT 1 FROM public.messages m WHERE m.conversation_id = c.id AND m.body ILIKE ${pattern}))`;
    const [row] = await this.prisma.$queryRaw<{ ids: string[]; totalItems: number }[]>`
      WITH mine AS MATERIALIZED (
        SELECT c.id, p.pinned, c.last_activity_at
          FROM public.conversation_participants p
          JOIN public.conversations c ON c.id = p.conversation_id
         WHERE p.user_id = ${userId}::uuid
           AND ${inFolder(criteria.folder, userId)}
           AND ((NOT c.with_patient AND c.staff_hospital_id = ${viewer.hospitalId}::uuid
                 AND (c.patient_id IS NULL OR c.id IN (${openStaffThreadIds(userId, viewer.hospitalId)})))
                OR c.id = ANY(${care}::uuid[]))
           ${matches})
      SELECT (SELECT count(*)::int FROM mine) AS "totalItems",
             ARRAY(SELECT id::text FROM mine
                    ORDER BY pinned DESC, last_activity_at DESC, id
                    LIMIT ${criteria.pageSize}
                   OFFSET ${(criteria.page - 1) * criteria.pageSize}) AS "ids"`;
    return row ?? { ids: [], totalItems: 0 };
  }

  /**
   * `visibleTo` for a list: the reader's care threads by id. Most staff have
   * none, and then no statement of the list joins the care team tables.
   */
  private async visibleCareThreads(viewer: Viewer): Promise<string[]> {
    if (viewer.careHospitalId === null) return [];
    const mine = await this.prisma.db.conversationParticipant.findMany({
      where: {
        userId: viewer.userId,
        conversation: { withPatient: true, hospitalId: viewer.careHospitalId },
      },
      select: { conversationId: true },
    });
    if (mine.length === 0) return [];
    const visible = await this.prisma.db.conversationParticipant.findMany({
      where: {
        userId: viewer.userId,
        conversationId: { in: mine.map((row) => row.conversationId) },
        conversation: visibleTo(viewer),
      },
      select: { conversationId: true },
    });
    return visible.map((row) => row.conversationId);
  }

  /**
   * The caller's membership row, or null — the authorization check. A care
   * thread is asked about in full; `with_patient` and `staff_hospital_id` never
   * change, so a thread between colleagues about no patient is answered by the
   * first read.
   */
  async membership(viewer: Viewer, conversationId: string): Promise<MembershipRow | null> {
    if (!UUID.test(viewer.userId) || !UUID.test(conversationId)) return null;

    const row = await this.prisma.db.conversationParticipant.findFirst({
      // The condition on the thread makes one the database hides a null, not an error.
      where: { conversationId, userId: viewer.userId, conversation: { id: conversationId } },
      select: MEMBERSHIP_SELECT,
    });
    // Read after the row: gone when the caller stopped working there in between.
    if (row === null || (row.conversation as typeof row.conversation | null) === null) return null;
    if (!row.conversation.withPatient) {
      if (viewer.hospitalId === null || row.conversation.staffHospitalId !== viewer.hospitalId) return null;
      if (row.conversation.patientId === null) return row;
      return (await openStaffThreads(this.prisma, viewer, [conversationId])).length === 1 ? row : null;
    }
    const visible = await this.prisma.db.conversationParticipant.findFirst({
      where: { conversationId, userId: viewer.userId, conversation: visibleTo(viewer) },
      select: { conversationId: true },
    });
    return visible === null ? null : row;
  }

  /**
   * Creates the thread and every membership in one transaction.
   *
   * A thread that committed without its participants would be invisible
   * to everyone including its author, and recoverable only by an
   * administrator — so the two writes share a commit.
   */
  async create(input: {
    readonly authorId: string;
    readonly participantIds: readonly string[];
    /** The hospital whose staff the thread is between; it never changes (OD-12). */
    readonly staffHospitalId: string;
    readonly topic?: string | undefined;
    /** The patient the thread is about, where the author reached them (F-06). */
    readonly chart?: ClinicalReach | undefined;
  }): Promise<string> {
    const id = await this.prisma.$transaction(async (tx) => {
      // The id is chosen here and the row inserted without RETURNING (F-04's
      // lesson): the author becomes a participant only in the next
      // statement, so Row-Level Security would not let the new row be
      // read back yet.
      const conversation = { id: randomUUID() };
      await tx.conversation.createMany({
        data: {
          id: conversation.id,
          // A thread with more than two people is a group, and the kind
          // is derived rather than taken from the client: a `direct`
          // thread with five participants is a state no reader expects.
          kind: input.participantIds.length > 1 ? 'GROUP' : 'DIRECT',
          staffHospitalId: input.staffHospitalId,
          ...(input.topic === undefined ? {} : { topic: input.topic }),
          ...(input.chart === undefined
            ? {}
            : {
                patientId: input.chart.patientId,
                hospitalId: input.chart.hospitalId,
                hospitalMedicalRecordId: input.chart.hospitalMedicalRecordId,
              }),
        },
      });

      // The author first, in its own statement: Row-Level Security admits the
      // first participant of an empty thread only if it is the caller itself
      // (audit F-10), and the others only once the caller is a participant.
      await tx.conversationParticipant.createMany({
        data: [{ conversationId: conversation.id, userId: input.authorId }],
      });

      const others = [...new Set(input.participantIds)].filter((userId) => userId !== input.authorId);
      if (others.length > 0) {
        await tx.conversationParticipant.createMany({
          data: others.map((userId) => ({ conversationId: conversation.id, userId })),
          // The set is what matters, not the client's care in building it.
          skipDuplicates: true,
        });
      }

      // D-06: the Idempotency-Key is marked applied in the same commit, so a
      // retry after a crash can never open the thread twice.
      await commitIdempotencyWithin(tx);

      return conversation.id;
    });

    await this.cache.invalidate(BADGE_COUNTS, [input.authorId, ...input.participantIds]);

    return id;
  }

  /**
   * A thread between a patient and one care team member, with its first
   * message, in one transaction (#203). No empty thread is ever left behind,
   * and a retry with the same key opens nothing twice. The order matters for
   * the reason given in `create`: the author joins first.
   */
  async createCareThread(input: NewCareThread): Promise<string> {
    const id = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      const sentAt = new Date();
      await tx.conversation.createMany({
        data: {
          id,
          kind: 'DIRECT',
          withPatient: true,
          ...(input.topic === undefined ? {} : { topic: input.topic }),
          patientId: input.patientId,
          hospitalId: input.hospitalId,
          hospitalMedicalRecordId: input.hospitalMedicalRecordId,
          lastActivityAt: sentAt,
        },
      });
      await tx.conversationParticipant.createMany({
        data: [{ conversationId: id, userId: input.authorId }],
      });
      await tx.conversationParticipant.createMany({
        data: [{ conversationId: id, userId: input.otherId, unreadCount: 1 }],
      });
      await tx.message.createMany({
        data: [
          { conversationId: id, authorId: input.authorId, body: input.body, sentAt, status: 'SENT' },
        ],
      });
      await commitIdempotencyWithin(tx, { id });
    });

    await this.cache.invalidate(BADGE_COUNTS, [input.otherId]);

    return id;
  }

  /** API §9.7 — one control writes one field, scoped to the viewer. */
  async patchState(
    userId: string,
    conversationId: string,
    patch: Prisma.ConversationParticipantUpdateInput,
  ): Promise<number> {
    if (!UUID.test(userId) || !UUID.test(conversationId)) return 0;

    const result = await this.prisma.db.conversationParticipant.updateMany({
      where: { conversationId, userId },
      data: patch,
    });

    // Archiving a thread drops its unread messages from the badge; the
    // other flags do not move it, but one bump is cheaper than deciding.
    if (result.count > 0) await this.cache.invalidate(BADGE_COUNTS, [userId]);

    return result.count;
  }

  /** Every participant except the sender — the fan-out for unread counts. */
  async otherParticipants(
    conversationId: string,
    exceptUserId: string,
  ): Promise<readonly string[]> {
    const rows = await this.prisma.db.conversationParticipant.findMany({
      where: { conversationId, userId: { not: exceptUserId } },
      select: { userId: true },
    });

    return rows.map((row) => row.userId);
  }

  /**
   * Which of these ids are active accounts with standing at `hospitalId`
   * (API §9.2; checklist F1, AF-16) — the only accounts a thread at that
   * hospital may name:
   *
   * | Role | Standing at the hospital |
   * | --- | --- |
   * | `doctor` | an active employment there, the doctor verified and in clinical practice (the `clinicalEmployment` rule) |
   * | `reception`, `laboratory`, `pharmacy`, `nurse` | an active affiliation there |
   * | `admin` | an active hospital `admin` assignment there (a Platform Admin holds none: the database keeps the two exclusive) |
   *
   * A patient account, an ended employment or affiliation, a revoked
   * assignment and every other hospital's staff match nothing.
   *
   * Read under the request's own tenant context, not `system`: the
   * staffing tables are `org_visible(hospital_id)`, so the caller's own
   * hospital's rows are exactly the ones visible, and `users`, `roles`,
   * `doctors` and `staff_members` carry no policy.
   */
  async usersWithStandingAt(
    ids: readonly string[],
    hospitalId: string,
  ): Promise<readonly string[]> {
    const ACTIVE_HOSPITAL = { status: 'ACTIVE', deletedAt: null } as const;
    const rows = await this.prisma.db.user.findMany({
      where: {
        id: { in: [...ids] },
        status: 'ACTIVE',
        deletedAt: null,
        OR: [
          {
            role: { is: { code: 'doctor' } },
            doctor: {
              is: {
                deletedAt: null,
                verificationStatus: DoctorVerificationStatus.VERIFIED,
                practiceStatus: { in: [...CLINICAL_PRACTICE_STATUSES] },
                employments: {
                  some: { hospitalId, endedAt: null, hospital: { is: ACTIVE_HOSPITAL } },
                },
              },
            },
          },
          {
            role: { is: { code: { in: [...STAFF_ROLE_CODES] } } },
            staffMember: {
              some: {
                deletedAt: null,
                hospitalAffiliations: {
                  some: { hospitalId, endedAt: null, hospital: { is: ACTIVE_HOSPITAL } },
                },
              },
            },
          },
          {
            role: { is: { code: 'admin' } },
            hospitalRoleAssignments: {
              some: {
                hospitalId,
                revokedAt: null,
                role: { is: { code: 'admin' } },
                hospital: { is: ACTIVE_HOSPITAL },
              },
            },
          },
        ],
      },
      select: { id: true },
    });

    return rows.map((row) => row.id);
  }

  /** Does one of these accounts treat the patient at this hospital today? */
  async anyTreats(userIds: readonly string[], patientId: string, hospitalId: string): Promise<boolean> {
    const care = liveCareAssignment();
    const row = await this.prisma.db.patientDoctorAssignment.findFirst({
      where: {
        ...care,
        patientId,
        hospitalId,
        doctor: { is: { ...care.doctor.is, userId: { in: [...userIds] } } },
      },
      select: { id: true },
    });
    return row !== null;
  }

  /**
   * A staff account's one hospital: its single active affiliation at an
   * ACTIVE hospital, or `null` (none, or several — ambiguous, fail closed).
   * The caller's own staffing, read under `system` scope exactly as
   * `TenantContextResolver` reads it.
   */
  async staffHospitalOf(userId: string): Promise<string | null> {
    // Trusted lookup of the caller's own staffing (the same read the
    // tenant-context resolver makes before any tenant context exists).
    // `async` + `await`: a Prisma query is lazy, so returned un-awaited it
    // would run after `runAsSystem` had returned — under the caller's scope.
    const rows = await runAsSystem(async () =>
      await this.prisma.db.hospitalStaffAffiliation.findMany({
        where: {
          endedAt: null,
          staff: { is: { userId, deletedAt: null } },
          hospital: { is: { status: 'ACTIVE', deletedAt: null } },
        },
        select: { hospitalId: true },
        distinct: ['hospitalId'],
        take: 2,
      }),
    );

    return rows.length === 1 ? (rows[0]?.hospitalId ?? null) : null;
  }
}

/**
 * The practice states that hold clinical standing — the same pair as the
 * authz kernel's `CLINICAL_PRACTICE_STATUSES`, which is not exported through
 * its index (M2.3 forbids importing kernel internals).
 */
const CLINICAL_PRACTICE_STATUSES = [DoctorPracticeStatus.ACTIVE, DoctorPracticeStatus.VACATION] as const;

/** The staff roles whose hospital standing is an affiliation. */
export const STAFF_ROLE_CODES: ReadonlySet<string> = new Set([
  'reception',
  'laboratory',
  'pharmacy',
  'nurse',
]);

type ListedParticipant = Prisma.ConversationParticipantGetPayload<{
  select: typeof LIST_SELECT;
}>;

export type ParticipantRow = Omit<ListedParticipant, 'conversation'> & {
  readonly conversation: ListedParticipant['conversation'] & { readonly messages: readonly LastMessage[] };
};

export type MembershipRow = Prisma.ConversationParticipantGetPayload<{
  select: typeof MEMBERSHIP_SELECT;
}>;
