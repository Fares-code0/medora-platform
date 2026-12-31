import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { zodBody, zodQuery } from '../../../common/validation/zod-validation.pipe';
import { Authenticated, NotPhi } from '../../../shared/authz';
import { Idempotent } from '../../../shared/idempotency';
import { RateLimited } from '../../../shared/rate-limit';
import { markReadSchema, type MarkReadBody, type ThreadQuery } from '../dto/messaging.schema';
import type {
  CareTeamMemberView,
  PatientConversationPage,
  PatientMessageView,
} from '../dto/patient-conversation.dto';
import {
  patientConversationQuerySchema,
  patientMessageSchema,
  patientThreadQuerySchema,
  startPatientConversationSchema,
  type PatientConversationQuery,
  type PatientMessageBody,
  type StartPatientConversationBody,
} from '../dto/patient-conversation.schema';
import { PatientConversationService } from '../services/patient-conversation.service';

/**
 * The patient's side of care threads (#203; patient contract §7).
 *
 * `@Authenticated()`, not `@Can(...)`: a patient holds no capability (ADR-030
 * §6). The service admits the `patient` role only (403 `patient_only`) and
 * resolves the patient from the session. No route takes a patient id.
 *
 * This is the authoritative, request-and-response interface. Live delivery is
 * #133.
 */
@Authenticated()
@Controller('me')
export class PatientConversationController {
  constructor(private readonly conversations: PatientConversationService) {}

  /** Who the patient may write to. */
  @NotPhi('the patient’s own care team: public doctor profiles (self access)')
  @Get('care-team')
  careTeam(@CurrentUser() user: AuthenticatedUser): Promise<{ items: readonly CareTeamMemberView[] }> {
    return this.conversations.careTeam(user);
  }

  @NotPhi('the patient’s own conversations (self access)')
  @Get('conversations')
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(patientConversationQuerySchema)) query: PatientConversationQuery,
  ): Promise<PatientConversationPage> {
    return this.conversations.list(user, query);
  }

  @Post('conversations')
  @RateLimited('patient_message')
  @Idempotent({ required: true })
  @HttpCode(HttpStatus.CREATED)
  start(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(startPatientConversationSchema)) body: StartPatientConversationBody,
  ): Promise<{ id: string }> {
    return this.conversations.start(user, body);
  }

  @NotPhi('the patient’s own messages (self access)')
  @Get('conversations/:conversationId/messages')
  thread(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conversationId') conversationId: string,
    @Query(zodQuery(patientThreadQuerySchema)) query: ThreadQuery,
  ): Promise<{ items: readonly PatientMessageView[]; nextCursor: string | null }> {
    return this.conversations.thread(user, conversationId, query);
  }

  @Post('conversations/:conversationId/messages')
  @RateLimited('patient_message')
  @Idempotent({ required: true })
  @HttpCode(HttpStatus.CREATED)
  send(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conversationId') conversationId: string,
    @Body(zodBody(patientMessageSchema)) body: PatientMessageBody,
  ): Promise<PatientMessageView> {
    return this.conversations.send(user, conversationId, body);
  }

  @Patch('conversations/:conversationId/messages/:messageId')
  edit(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conversationId') conversationId: string,
    @Param('messageId') messageId: string,
    @Body(zodBody(patientMessageSchema)) body: PatientMessageBody,
  ): Promise<PatientMessageView> {
    return this.conversations.edit(user, conversationId, messageId, body);
  }

  /** Always 405 for the patient's own thread: messages are never deleted (API §9.5). */
  @Delete('conversations/:conversationId/messages/:messageId')
  refuseDelete(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conversationId') conversationId: string,
  ): Promise<never> {
    return this.conversations.refuseDelete(user, conversationId);
  }

  @Post('conversations/:conversationId/read')
  @HttpCode(HttpStatus.OK)
  markRead(
    @CurrentUser() user: AuthenticatedUser,
    @Param('conversationId') conversationId: string,
    @Body(zodBody(markReadSchema)) body: MarkReadBody,
  ): Promise<{ receipted: number }> {
    return this.conversations.markRead(user, conversationId, body.messageId);
  }
}
