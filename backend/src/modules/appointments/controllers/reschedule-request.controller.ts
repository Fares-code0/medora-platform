import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import {
  EmitsEntityTag,
  type IfMatch,
  IfMatchHeader,
} from '../../../common/http/optimistic-concurrency';
import { zodBody, zodQuery } from '../../../common/validation/zod-validation.pipe';
import { Can, PhiRead } from '../../../shared/authz';
import type { RescheduleRequestView } from '../dto/patient-appointment.dto';
import {
  rejectRescheduleRequestSchema,
  type RejectRescheduleRequestInput,
} from '../dto/patient-appointment.schema';
import type {
  StaffRescheduleRequestPage,
  StaffRescheduleRequestView,
} from '../dto/staff-reschedule-request.dto';
import {
  staffRescheduleRequestListSchema,
  type StaffRescheduleRequestListQuery,
} from '../dto/staff-reschedule-request.schema';
import { RescheduleRequestService } from '../services/reschedule-request.service';

/**
 * The clinic's queue of patient reschedule requests (ADR-049).
 *
 * Same capability as the appointment book, but answered only by the
 * appointment's doctor (their own book) and by reception staff of that
 * doctor's hospital (its desk) — every other role is 403 (D6). Registered
 * **before** `AppointmentController` in the module, so
 * `GET /appointments/reschedule-requests` is matched here rather than read
 * as `GET /appointments/:appointmentId`.
 */
@Can('appointments.manageOwn')
@Controller('appointments/reschedule-requests')
export class RescheduleRequestController {
  constructor(private readonly requests: RescheduleRequestService) {}

  /**
   * The caller's queue (the doctor's own, or the reception desk's), filtered by `?status=` (default `pending`). With
   * `?page=` and/or `?pageSize=` it answers one page: `{ items, page,
   * pageSize, totalItems, totalPages }`. With neither it keeps the original
   * contract — a bare array, newest first, at most 200 rows — until the web
   * client moves to the page envelope (#83). Each item is a
   * `StaffRescheduleRequestView` — the patient view plus patient, current
   * appointment, doctor and hospital.
   */
  @PhiRead('appointment_reschedule_requests')
  @Get()
  list(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(staffRescheduleRequestListSchema)) query: StaffRescheduleRequestListQuery,
  ): Promise<StaffRescheduleRequestPage | readonly StaffRescheduleRequestView[]> {
    return this.requests.list(user, query);
  }

  @HttpCode(HttpStatus.OK)
  @EmitsEntityTag({ ifMatch: true })
  @Post(':requestId/approve')
  approve(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
    @IfMatchHeader() precondition: IfMatch | undefined,
  ): Promise<RescheduleRequestView> {
    return this.requests.approve(user, requestId, precondition);
  }

  @HttpCode(HttpStatus.OK)
  @EmitsEntityTag({ ifMatch: true })
  @Post(':requestId/reject')
  reject(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId') requestId: string,
    @Body(zodBody(rejectRescheduleRequestSchema)) body: RejectRescheduleRequestInput,
    @IfMatchHeader() precondition: IfMatch | undefined,
  ): Promise<RescheduleRequestView> {
    return this.requests.reject(user, requestId, body, precondition);
  }
}
