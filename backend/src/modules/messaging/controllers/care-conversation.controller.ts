import { Body, Controller, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { zodBody } from '../../../common/validation/zod-validation.pipe';
import { Can } from '../../../shared/authz';
import { Idempotent } from '../../../shared/idempotency';
import {
  startCareConversationSchema,
  type StartCareConversationBody,
} from '../dto/patient-conversation.schema';
import { CareConversationService } from '../services/care-conversation.service';

/**
 * `POST /patients/:patientId/conversations` — a care team member writes to
 * their patient (#203). A route of its own: `POST /conversations` keeps
 * refusing patient accounts, so a colleague thread can never gain one by
 * mistake. After this the thread is read and answered on `/conversations`.
 */
@Can('messages.send')
@Controller('patients')
export class CareConversationController {
  constructor(private readonly care: CareConversationService) {}

  @Post(':patientId/conversations')
  @Idempotent()
  @HttpCode(HttpStatus.CREATED)
  start(
    @CurrentUser() user: AuthenticatedUser,
    @Param('patientId') patientId: string,
    @Body(zodBody(startCareConversationSchema)) body: StartCareConversationBody,
  ): Promise<{ id: string }> {
    return this.care.start(user, patientId, body);
  }
}
