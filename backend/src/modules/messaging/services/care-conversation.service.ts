/** A care team member starts a conversation with their patient (#203, ADR-061 item 39). */

import { Inject, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../../../shared/audit';
import { PatientScopeService, principalOf } from '../../../shared/authz';
import type { StartCareConversationBody } from '../dto/patient-conversation.schema';
import { CareTeamRepository } from '../repositories/care-team.repository';
import { ConversationRepository } from '../repositories/conversation.repository';

/** 409 — the relationship, the doctor's employment or the patient's link has ended. */
export function conversationClosed(): AppException {
  return AppException.conflict(
    'This conversation is closed; its messages can still be read',
    'conversation_closed',
  );
}

@Injectable()
export class CareConversationService {
  constructor(
    private readonly conversations: ConversationRepository,
    private readonly care: CareTeamRepository,
    private readonly scope: PatientScopeService,
    @Inject(AUDIT_DISPATCHER) private readonly audit: AuditDispatcher,
  ) {}

  async start(
    user: AuthenticatedUser,
    patientId: string,
    body: StartCareConversationBody,
  ): Promise<{ id: string }> {
    // 404 for a patient the caller does not reach: another hospital's, an
    // unknown id, and every patient for a role that is not a doctor.
    const reach = await this.scope.reachAt(principalOf(user), patientId);

    // Reaching the chart is not being on the care team (ADR-054 O5). The
    // caller already sees this patient, so 403 discloses nothing.
    const member = (await this.care.careTeam(reach.patientId)).find(
      (candidate) => candidate.userId === user.id && candidate.hospitalId === reach.hospitalId,
    );
    if (member === undefined) {
      throw AppException.forbidden(
        'Only a doctor on this patient’s care team can write to them',
        'care_relationship_required',
      );
    }

    const account = await this.care.patientAccount(reach.patientId);
    if (account === null) {
      throw AppException.conflict(
        'This patient has no active account to write to',
        'patient_account_unavailable',
      );
    }

    const id = await this.conversations.createCareThread({
      authorId: user.id,
      otherId: account,
      topic: body.topic,
      body: body.body,
      patientId: reach.patientId,
      hospitalId: member.hospitalId,
      hospitalMedicalRecordId: member.hospitalMedicalRecordId,
    });

    await this.audit.record({
      action: 'conversation.start_with_patient',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'conversation',
      entityId: id,
      hospitalId: member.hospitalId,
    });

    return { id };
  }
}
