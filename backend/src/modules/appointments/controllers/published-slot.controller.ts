import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
} from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { DocumentsConflicts } from '../../../common/http/documented-conflict.decorator';
import { zodBody, zodQuery } from '../../../common/validation/zod-validation.pipe';
import { Can, NotPhi } from '../../../shared/authz';
import { Idempotent } from '../../../shared/idempotency';
import {
  publishedSlotListSchema,
  publishSlotsSchema,
  type PublishedSlotListQuery,
  type PublishSlotsInput,
} from '../dto/published-slot.schema';
import {
  PUBLISH_CONFLICT_REASONS,
  PublishedSlotService,
  type PublishedSlotPage,
  type PublishedSlotView,
} from '../services/published-slot.service';

/**
 * `/me/published-slots` — the doctor publishes and withdraws online slots
 * at the active hospital (`API_CONTRACT_CHANGES.md` §6; DR-10, OD-08;
 * audit SLT-01).
 *
 * `appointments.manageOwn` is the existing capability for the doctor's
 * own book, and a published slot is the doctor offering a place in it —
 * no new permission. The hospital and employment are the caller's active
 * clinical employment, resolved server-side; an account without one gets
 * 404 on writes and an empty list on the read.
 */
@Can('appointments.manageOwn')
@Controller('me/published-slots')
export class PublishedSlotController {
  constructor(private readonly slots: PublishedSlotService) {}

  /** The caller's own slots, with their status. No patient data. */
  @NotPhi('the doctor’s own published slots; no patient fields')
  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(publishedSlotListSchema)) query: PublishedSlotListQuery,
  ): Promise<PublishedSlotPage> {
    return this.slots.listOwn(user, query);
  }

  /**
   * Publish one slot or a batch; all or nothing.
   *
   * Slot positions are **0-based** everywhere in the machine-readable parts
   * of the answer:
   *
   * - 422 — `fieldErrors` keys are `startsAt` for a single-object body and
   *   `<index>.startsAt` for an array. `code` is `beyond_publishing_horizon`
   *   when a slot is more than 90 days ahead, counted in the hospital's
   *   calendar days from its today (day 90 is allowed); a past start and a
   *   malformed body stay `validation_failed`.
   * - 409 `slot_conflict` — `fieldErrors.reason[0]` is one of
   *   `past_midnight` (the slot would cross the hospital's local midnight),
   *   `outside_working_hours` (not inside one of the doctor's working windows
   *   on that weekday in the hospital's timezone, or in a break; also the
   *   answer when the doctor has no working hours set), `time_off`,
   *   `overlaps_appointment`, `overlaps_slot`, `overlaps_in_batch`, and `fieldErrors.slotIndex[0]` is the offending
   *   slot's 0-based index (`"0"` for a single-object body; for
   *   `overlaps_in_batch`, the later-starting slot of the clashing pair).
   *   The English `detail` is unchanged and still says "Slot <index + 1>:"
   *   for arrays — human text only, not for parsing.
   * - 409 `employment_ended` — the employment ended during the request
   *   (`fieldErrors.reason[0]` is `employment_ended`; no `slotIndex`, because
   *   it refuses the whole request and not one slot of it).
   */
  @Post()
  @Idempotent()
  @DocumentsConflicts(
    {
      code: 'slot_conflict',
      description:
        'One slot cannot be published, and nothing was. `reason` names the rule and `slotIndex` the slot (for `overlaps_in_batch`, the later-starting one of the pair). `detail` is English text for people, not for parsing.',
      reasons: PUBLISH_CONFLICT_REASONS.filter((reason) => reason !== 'employment_ended'),
      slotIndex: true,
    },
    {
      code: 'employment_ended',
      description:
        'The doctor’s employment ended during the request, and nothing was published. It applies to the whole request, so there is no `slotIndex`.',
      reasons: ['employment_ended'],
      slotIndex: false,
    },
  )
  @HttpCode(HttpStatus.CREATED)
  publish(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(publishSlotsSchema)) body: PublishSlotsInput,
  ): Promise<PublishedSlotView[]> {
    return this.slots.publish(user, body);
  }

  /** Withdraw an unbooked slot of one's own; a booked one is 409. */
  @Delete(':slotId')
  @HttpCode(HttpStatus.OK)
  withdraw(
    @CurrentUser() user: AuthenticatedUser,
    @Param('slotId') slotId: string,
  ): Promise<PublishedSlotView> {
    return this.slots.withdraw(user, slotId);
  }
}
