/**
 * The patient's side of care threads (#203, ADR-061 item 39).
 *
 * - **Who may start one.** The patient, with a doctor on their live care team.
 *   Any other doctor, known or unknown, is the same 404.
 * - **Whose thread it is.** The caller's own, for the record their account is
 *   linked to now. Anything else is 404 (ADR-022), never 403.
 * - **Closed.** Once the relationship, the doctor's employment or the account
 *   link ends, the doctor may no longer use messaging, or the thread is read-only, nothing is added or edited (409
 *   `conversation_closed`). The patient keeps reading the history.
 * - **Attachments.** None in a care thread, from either side. Files that carry
 *   results wait for the release decision (ADR-031).
 */

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { PatientSelfScopeService, principalOf } from '../../../shared/authz';
import type { MessageView } from '../dto/messaging.dto';
import type { ThreadQuery } from '../dto/messaging.schema';
import type {
  CareTeamMemberView,
  PatientConversationPage,
  PatientConversationView,
  PatientMessageAuthor,
  PatientMessageView,
} from '../dto/patient-conversation.dto';
import type {
  PatientConversationQuery,
  PatientMessageBody,
  StartPatientConversationBody,
} from '../dto/patient-conversation.schema';
import { CareTeamRepository } from '../repositories/care-team.repository';
import { ConversationRepository } from '../repositories/conversation.repository';
import {
  PatientConversationRepository,
  type PatientParty,
  type PatientThreadRow,
} from '../repositories/patient-conversation.repository';

import { CareConversationService, conversationClosed } from './care-conversation.service';
import { MessageService } from './message.service';

@Injectable()
export class PatientConversationService {
  constructor(
    private readonly threads: PatientConversationRepository,
    private readonly conversations: ConversationRepository,
    private readonly care: CareTeamRepository,
    private readonly careThreads: CareConversationService,
    private readonly messages: MessageService,
    private readonly scope: PatientSelfScopeService,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
  ) {}

  async careTeam(user: AuthenticatedUser): Promise<{ items: readonly CareTeamMemberView[] }> {
    const party = await this.partyOf(user);
    const patientId = party === null ? null : await this.threads.patientId(party);
    if (patientId === null) return { items: [] };

    return {
      items: (await this.care.careTeam(patientId)).map((member) => ({
        doctorId: member.doctorId,
        name: member.name,
        title: member.title,
        specialty: member.specialty,
        role: member.role,
        hospital: { id: member.hospitalId, name: member.hospitalName },
      })),
    };
  }

  async list(
    user: AuthenticatedUser,
    query: PatientConversationQuery,
  ): Promise<PatientConversationPage> {
    const party = await this.partyOf(user);
    const { rows, totalItems, unreadCount } =
      party === null
        ? { rows: [], totalItems: 0, unreadCount: 0 }
        : await this.threads.page(party, query.page, query.pageSize);

    return {
      items: await this.views(rows, user.id),
      page: query.page,
      pageSize: query.pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / query.pageSize),
      unreadCount,
    };
  }

  async start(user: AuthenticatedUser, body: StartPatientConversationBody): Promise<{ id: string }> {
    const party = await this.partyOf(user);
    const patientId = party === null ? null : await this.threads.patientId(party);
    if (patientId === null) {
      throw AppException.conflict(
        'This account is not linked to a patient record yet',
        'patient_not_linked',
      );
    }

    const member = (await this.care.careTeam(patientId)).find(
      (candidate) => candidate.doctorId === body.doctorId,
    );
    if (member === undefined) throw AppException.notFound('Doctor not found on your care team');

    const id = await this.careThreads.open({
      authorId: user.id,
      otherId: member.userId,
      topic: body.topic,
      body: body.body,
      patientId,
      hospitalId: member.hospitalId,
      hospitalMedicalRecordId: member.hospitalMedicalRecordId,
    });

    await this.audit.record({
      action: 'conversation.start_with_care_team',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'conversation',
      entityId: id,
      hospitalId: member.hospitalId,
    });

    return { id };
  }

  async thread(
    user: AuthenticatedUser,
    conversationId: string,
    query: ThreadQuery,
  ): Promise<{ items: readonly PatientMessageView[]; nextCursor: string | null }> {
    await this.requireThread(user, conversationId);
    const page = await this.messages.pageOf(conversationId, user.id, query);
    return { items: page.items.map((row) => toView(row, user.id)), nextCursor: page.nextCursor };
  }

  async send(
    user: AuthenticatedUser,
    conversationId: string,
    body: PatientMessageBody,
  ): Promise<PatientMessageView> {
    await this.requireOpen(user, conversationId);
    return toView(await this.messages.sendInCareThread(user.id, conversationId, body), user.id);
  }

  async edit(
    user: AuthenticatedUser,
    conversationId: string,
    messageId: string,
    body: PatientMessageBody,
  ): Promise<PatientMessageView> {
    await this.requireOpen(user, conversationId);
    return toView(await this.messages.editInCareThread(user.id, conversationId, messageId, body), user.id);
  }

  async refuseDelete(user: AuthenticatedUser, conversationId: string): Promise<never> {
    await this.requireThread(user, conversationId);
    return this.messages.deleteNotAllowed();
  }

  async markRead(
    user: AuthenticatedUser,
    conversationId: string,
    messageId: string,
  ): Promise<{ receipted: number }> {
    await this.requireThread(user, conversationId);
    return this.messages.markReadUpTo(user.id, conversationId, messageId);
  }

  // ── The one question every route asks ───────────────────────────────

  /** The caller as a patient; `null` for a patient not linked to a record yet. */
  private async partyOf(user: AuthenticatedUser): Promise<PatientParty | null> {
    if (user.role !== 'patient') {
      throw AppException.forbidden('Only a patient account can use this route', 'patient_only');
    }
    const patientPublicId = await this.scope.patientIdFor(principalOf(user));
    return patientPublicId === null ? null : { userId: user.id, patientPublicId };
  }

  private async requireThread(
    user: AuthenticatedUser,
    conversationId: string,
  ): Promise<PatientThreadRow> {
    const party = await this.partyOf(user);
    const row = party === null ? null : await this.threads.thread(party, conversationId);
    if (row === null) throw AppException.notFound('Conversation not found');
    return row;
  }

  private async requireOpen(user: AuthenticatedUser, conversationId: string): Promise<void> {
    const row = await this.requireThread(user, conversationId);
    if (row.conversation.readOnly || !(await this.care.isOpen(conversationId))) {
      throw conversationClosed();
    }
  }

  private async views(
    rows: readonly PatientThreadRow[],
    userId: string,
  ): Promise<PatientConversationView[]> {
    const ids = rows.map((row) => row.conversation.id);
    const [open, last, doctors, hospitals] = await Promise.all([
      this.care.openThreads(ids),
      this.conversations.lastMessages(ids),
      this.threads.doctorsByUser(
        rows.flatMap((row) => row.conversation.participants.map((participant) => participant.userId)),
      ),
      this.threads.hospitalNames(
        rows.flatMap((row) =>
          row.conversation.hospitalId === null ? [] : [row.conversation.hospitalId],
        ),
      ),
    ]);

    return rows.map(({ conversation, unreadCount }) => {
      const message = last.get(conversation.id);
      const doctor = conversation.participants
        .map((participant) => doctors.get(participant.userId))
        .find((candidate) => candidate !== undefined);
      const hospital =
        conversation.hospitalId === null ? undefined : hospitals.get(conversation.hospitalId);
      return {
        id: conversation.id,
        topic: conversation.topic,
        hospital:
          conversation.hospitalId === null || hospital === undefined
            ? null
            : { id: conversation.hospitalId, name: hospital },
        doctor: doctor ?? null,
        canReply: !conversation.readOnly && open.has(conversation.id),
        unreadCount,
        lastActivityAt: conversation.lastActivityAt.toISOString(),
        lastMessage:
          message === undefined
            ? null
            : {
                id: message.id,
                author: authorOf(message.kind === 'SYSTEM', message.authorId, userId),
                body: message.body,
                sentAt: message.sentAt.toISOString(),
              },
      };
    });
  }
}

/** A null author is a removed account, not a system message; `kind` says which it is. */
function authorOf(system: boolean, authorId: string | null, userId: string): PatientMessageAuthor {
  if (system) return 'system';
  return authorId === userId ? 'me' : 'care_team';
}

/** Field by field: a field added to `MessageView` does not reach a patient by itself. */
function toView(message: MessageView, userId: string): PatientMessageView {
  return {
    id: message.id,
    conversationId: message.conversationId,
    author: authorOf(message.kind === 'system', message.authorId, userId),
    body: message.body,
    sentAt: message.sentAt,
    status: message.status,
    editedAt: message.editedAt,
  };
}
