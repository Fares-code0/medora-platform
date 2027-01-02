/**
 * Conversations — API §9.1, §9.2, §9.7.
 *
 * ## A thread the caller is not in is a 404, not a 403
 *
 * A 403 confirms the thread exists. Messaging threads are between named
 * people about named patients, so their *existence* is the fact worth
 * protecting — the same rule ADR-022 applies to patient scope.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AdminScopeService, PatientScopeService, principalOf } from '../../../shared/authz';

import { AppException } from '../../../common/errors/app.exception';
import { CONVERSATION_KIND_TO_WIRE } from '../dto/messaging-enums';
import type { ConversationView } from '../dto/messaging.dto';
import type {
  ConversationQuery,
  CreateConversationBody,
  PatchConversationBody,
} from '../dto/messaging.schema';
import {
  ConversationRepository,
  type MembershipRow,
  type ParticipantRow,
  type Viewer,
  STAFF_ROLE_CODES,
} from '../repositories/conversation.repository';

export interface PaginatedConversations {
  readonly items: readonly ConversationView[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

@Injectable()
export class ConversationService {
  constructor(
    private readonly conversations: ConversationRepository,
    private readonly scope: PatientScopeService,
    private readonly admins: AdminScopeService,
  ) {}

  async list(user: AuthenticatedUser, query: ConversationQuery): Promise<PaginatedConversations> {
    const userId = user.id;
    const { rows, totalItems } = await this.conversations.list(await this.viewerOf(user), query);

    return {
      items: rows.map((row) => toView(row, userId)),
      page: query.page,
      pageSize: query.pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / query.pageSize),
    };
  }

  /**
   * API §9.2. Every named participant must be an active account with
   * standing **in the caller's hospital** (checklist F1, AF-16): a doctor
   * employed there, a staff member affiliated there, or that hospital's
   * administrator. Patient accounts, Platform Admins, ended employments and
   * other hospitals' staff are refused — a conversation across hospitals
   * goes only through the consultation path (checklist E), never here.
   *
   * A thread created against a deleted or suspended id would be one
   * nobody can answer, and silently dropping the id would create a
   * *different* thread from the one the caller asked for — so a refused
   * participant is a 422 naming the count rather than the ids, which
   * would confirm which of them exist (or where they work).
   */
  async create(user: AuthenticatedUser, body: CreateConversationBody): Promise<{ id: string }> {
    const userId = user.id;
    const requested = [...new Set(body.participantIds)].filter((id) => id !== userId);

    if (requested.length === 0) {
      throw AppException.validation(
        { participantIds: ['A conversation needs at least one other participant'] },
        'A conversation needs at least one other participant',
      );
    }

    // The thread's hospital is the caller's; a caller with no unambiguous
    // hospital standing has no colleague to name, so every participant is
    // refused — the same answer, never an unscoped lookup.
    const hospitalId = await this.callerHospitalOf(user);
    if (hospitalId === null) throw participantsNotFound();
    const admitted = await this.conversations.usersWithStandingAt(requested, hospitalId);

    if (admitted.length !== requested.length) throw participantsNotFound();

    // A thread *about* a patient is that patient's PHI at a hospital
    // (F-01, F-06): only a caller who reaches the patient may tag one, and
    // the thread belongs to the hospital where the reach holds. Anyone else
    // gets the same 404 a missing patient produces.
    const chart =
      body.patientId === undefined ? undefined : await this.scope.reachAt(principalOf(user), body.patientId);

    // The reach hospital is the doctor's clinical hospital, so this holds by
    // construction; checked so that the members of a patient-tagged thread
    // can never stand at a hospital other than the patient's record.
    if (chart !== undefined && chart.hospitalId !== hospitalId) throw participantsNotFound();

    // Without a doctor who treats the patient nobody could open it, the author
    // included (`openStaffThreads`). The chart shows who treats the patient.
    if (
      chart !== undefined &&
      !(await this.conversations.anyTreats([userId, ...requested], chart.patientId, hospitalId))
    ) {
      throw AppException.validation(
        { participantIds: ['Add a doctor who treats this patient'] },
        'A conversation about a patient needs a doctor who treats the patient',
        'treating_doctor_required',
      );
    }

    const id = await this.conversations.create({
      authorId: userId,
      participantIds: requested,
      staffHospitalId: hospitalId,
      topic: body.topic,
      ...(chart === undefined ? {} : { chart }),
    });

    return { id };
  }

  /**
   * The hospital the caller acts for, resolved the way the rest of the
   * request is scoped: a doctor's clinical hospital, a staff member's one
   * active affiliation, a Hospital Admin's assignment. `null` for anyone
   * else — a Platform Admin, an unmapped administrator, a patient.
   */
  private async callerHospitalOf(user: AuthenticatedUser): Promise<string | null> {
    if (user.role === 'doctor') return this.scope.clinicalHospitalOf(principalOf(user));
    if (STAFF_ROLE_CODES.has(user.role)) return this.conversations.staffHospitalOf(user.id);
    if (user.role === 'admin') {
      const scope = await this.admins.scopeOf(user);
      return scope.kind === 'hospital' ? scope.hospitalId : null;
    }
    return null;
  }

  /** Only a doctor can be in a care thread; every reader needs the hospital where they work now. */
  async viewerOf(user: AuthenticatedUser): Promise<Viewer> {
    const hospitalId = await this.callerHospitalOf(user);
    return { userId: user.id, hospitalId, careHospitalId: user.role === 'doctor' ? hospitalId : null };
  }

  /** Whether the caller may open the thread now, for what belongs to it (its files). */
  async mayOpen(user: AuthenticatedUser, conversationId: string): Promise<boolean> {
    return (await this.conversations.membership(await this.viewerOf(user), conversationId)) !== null;
  }

  /** The membership row, or 404 — every thread route starts here. */
  async requireMembership(user: AuthenticatedUser, conversationId: string): Promise<MembershipRow> {
    const membership = await this.conversations.membership(await this.viewerOf(user), conversationId);

    if (membership === null) throw AppException.notFound('Conversation not found');

    return membership;
  }

  async patch(
    user: AuthenticatedUser,
    conversationId: string,
    body: PatchConversationBody,
  ): Promise<void> {
    const userId = user.id;
    await this.requireMembership(user, conversationId);

    // Spread rather than passed through: `exactOptionalPropertyTypes`
    // makes an explicitly-undefined field a different thing from an
    // absent one, and Prisma's update input accepts only the latter.
    const patch = Object.fromEntries(
      Object.entries(body).filter(([, value]) => value !== undefined),
    );

    const moved = await this.conversations.patchState(userId, conversationId, patch);

    if (moved === 0) throw AppException.notFound('Conversation not found');
  }
}

/**
 * The count, never the ids: naming which of them resolved would confirm
 * which accounts exist — or where they work — to a caller guessing at uuids.
 */
function participantsNotFound(): AppException {
  return AppException.validation(
    { participantIds: ['One or more participants could not be found'] },
    'One or more participants could not be found',
  );
}

function toView(row: ParticipantRow, userId: string): ConversationView {
  const conversation = row.conversation;
  const last = conversation.messages[0];

  return {
    id: conversation.id,
    kind: CONVERSATION_KIND_TO_WIRE[conversation.kind],
    topic: conversation.topic,
    participantIds: conversation.participants.map((participant) => participant.userId),
    participants: conversation.participants.map((participant) => ({
      userId: participant.userId,
      self: participant.userId === userId,
    })),
    patientId: conversation.patientId,
    withPatient: conversation.withPatient,
    readOnly: conversation.readOnly,
    lastActivityAt: conversation.lastActivityAt.toISOString(),
    unreadCount: row.unreadCount,
    pinned: row.pinned,
    starred: row.starred,
    archived: row.archived,
    muted: row.muted,
    draft: row.draft,
    lastMessage:
      last === undefined
        ? null
        : {
            id: last.id,
            authorId: last.authorId,
            mine: last.authorId === userId,
            body: last.body,
            sentAt: last.sentAt.toISOString(),
          },
  };
}
