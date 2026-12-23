import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { zodBody, zodQuery } from '../../../common/validation/zod-validation.pipe';
import { Can, HospitalScope, NotPhi, PlatformScope } from '../../../shared/authz';
import {
  endAccessSchema,
  grantAdminSchema,
  listAdminsQuerySchema,
  listStaffingQuerySchema,
  startAffiliationSchema,
  startEmploymentSchema,
  transferSchema,
  type EndAccessInput,
  type GrantAdminInput,
  type ListAdminsQuery,
  type ListStaffingQuery,
  type StartAffiliationInput,
  type StartEmploymentInput,
  type TransferInput,
} from '../dto/hospital-staffing.schema';
import {
  type EmploymentView,
  type HospitalAdminItem,
  type HospitalAffiliationItem,
  type HospitalEmploymentItem,
  type PlatformAdminItem,
  type StaffingPage,
  HospitalStaffingService,
  type StaffingResult,
} from '../services/hospital-staffing.service';

/** A malformed id is an unknown resource, answered as such. */
const uuidParam = new ParseUUIDPipe({ errorHttpStatusCode: HttpStatus.NOT_FOUND });

/**
 * Hospital staffing and administrative scope (multi-hospital §2.2–§2.6).
 * Capability first (`doctors.manage` / `roles.manage`, admin-only by the
 * server policy), then tier: `@PlatformScope()` routes refuse a Hospital
 * Admin; the others confine a Hospital Admin to its own hospital in the
 * service.
 */
@Controller()
export class HospitalStaffingController {
  constructor(private readonly staffing: HospitalStaffingService) {}

  /**
   * A hospital's doctor employments (#200), `startedAt` desc then `id` asc.
   * `status` = `active` (default) | `ended` | `all`; `q` searches the
   * doctor's name. Hospital tier, like the write routes: a Hospital Admin
   * reads only its own hospital (403 otherwise), a Platform Admin any.
   */
  @Can('doctors.manage')
  @HospitalScope()
  @NotPhi('employment roster: doctor name, department and dates, no clinical content')
  @Get('hospitals/:hospitalId/doctor-employments')
  listHospitalEmployments(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Query(zodQuery(listStaffingQuerySchema)) query: ListStaffingQuery,
  ): Promise<StaffingPage<HospitalEmploymentItem>> {
    return this.staffing.listHospitalEmployments(actor, hospitalId, query);
  }

  /**
   * A hospital's staff affiliations (#200); same contract as the employment
   * list, hospital tier (`roles.manage`).
   */
  @Can('roles.manage')
  @HospitalScope()
  @NotPhi('affiliation roster: staff name, role, department and dates, no clinical content')
  @Get('hospitals/:hospitalId/staff-affiliations')
  listHospitalAffiliations(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Query(zodQuery(listStaffingQuerySchema)) query: ListStaffingQuery,
  ): Promise<StaffingPage<HospitalAffiliationItem>> {
    return this.staffing.listHospitalAffiliations(actor, hospitalId, query);
  }

  /**
   * A hospital's administrators (#200), `grantedAt` desc then `id` asc.
   * `status` = `active` (default) | `revoked` | `all`. **Platform tier**
   * (`@PlatformScope()`), consistent with the assign/revoke routes: a
   * Hospital Admin is refused, even for its own hospital.
   */
  @Can('roles.manage')
  @PlatformScope()
  @NotPhi('administrator roster: display name, id and dates, no clinical content')
  @Get('hospitals/:hospitalId/admins')
  listHospitalAdmins(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Query(zodQuery(listAdminsQuerySchema)) query: ListAdminsQuery,
  ): Promise<StaffingPage<HospitalAdminItem>> {
    return this.staffing.listHospitalAdmins(actor, hospitalId, query);
  }

  @Can('doctors.manage')
  @HospitalScope()
  @Post('hospitals/:hospitalId/doctor-employments')
  startEmployment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Body(zodBody(startEmploymentSchema)) body: StartEmploymentInput,
  ): Promise<StaffingResult> {
    return this.staffing.startEmployment(actor, hospitalId, body);
  }

  /** A doctor's employments, active and ended, newest first (OD-12). */
  @Can('doctors.manage')
  @HospitalScope()
  @NotPhi('employment history: hospital, department and dates, no clinical content')
  @Get('doctors/:doctorId/employments')
  listEmployments(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('doctorId', uuidParam) doctorId: string,
  ): Promise<EmploymentView[]> {
    return this.staffing.listEmployments(actor, doctorId);
  }

  @Can('doctors.manage')
  @HospitalScope()
  @Post('hospitals/:hospitalId/doctor-employments/:employmentId/end')
  @HttpCode(HttpStatus.OK)
  endEmployment(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Param('employmentId', uuidParam) employmentId: string,
    @Body(zodBody(endAccessSchema)) body: EndAccessInput,
  ): Promise<StaffingResult> {
    return this.staffing.endEmployment(actor, hospitalId, employmentId, body);
  }

  @Can('doctors.manage')
  @PlatformScope()
  @Post('doctors/:doctorId/transfer')
  @HttpCode(HttpStatus.OK)
  transfer(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('doctorId', uuidParam) doctorId: string,
    @Body(zodBody(transferSchema)) body: TransferInput,
  ): Promise<StaffingResult> {
    return this.staffing.transfer(actor, doctorId, body);
  }

  @Can('roles.manage')
  @HospitalScope()
  @Post('hospitals/:hospitalId/staff-affiliations')
  startAffiliation(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Body(zodBody(startAffiliationSchema)) body: StartAffiliationInput,
  ): Promise<StaffingResult> {
    return this.staffing.startAffiliation(actor, hospitalId, body);
  }

  @Can('roles.manage')
  @HospitalScope()
  @Post('hospitals/:hospitalId/staff-affiliations/:affiliationId/end')
  @HttpCode(HttpStatus.OK)
  endAffiliation(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Param('affiliationId', uuidParam) affiliationId: string,
    @Body(zodBody(endAccessSchema)) body: EndAccessInput,
  ): Promise<StaffingResult> {
    return this.staffing.endAffiliation(actor, hospitalId, affiliationId, body);
  }

  @Can('roles.manage')
  @PlatformScope()
  @Post('hospitals/:hospitalId/admins')
  assignHospitalAdmin(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Body(zodBody(grantAdminSchema)) body: GrantAdminInput,
  ): Promise<StaffingResult> {
    return this.staffing.assignHospitalAdmin(actor, hospitalId, body);
  }

  @Can('roles.manage')
  @PlatformScope()
  @Post('hospitals/:hospitalId/admins/:userId/revoke')
  @HttpCode(HttpStatus.OK)
  revokeHospitalAdmin(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('hospitalId', uuidParam) hospitalId: string,
    @Param('userId') userId: string,
    @Body(zodBody(endAccessSchema)) body: EndAccessInput,
  ): Promise<StaffingResult> {
    return this.staffing.revokeHospitalAdmin(actor, hospitalId, userId, body);
  }

  /**
   * Who holds Platform Admin scope (#288), `grantedAt` desc then `id` asc;
   * same query as the hospital administrators' list. `active` is what the
   * server enforces, not just "unrevoked": see `PlatformAdminItem`.
   */
  @Can('roles.manage')
  @PlatformScope()
  @NotPhi('platform administrator roster: display name, id and dates, no clinical content')
  @Get('platform/admins')
  listPlatformAdmins(
    @CurrentUser() actor: AuthenticatedUser,
    @Query(zodQuery(listAdminsQuerySchema)) query: ListAdminsQuery,
  ): Promise<StaffingPage<PlatformAdminItem>> {
    return this.staffing.listPlatformAdmins(actor, query);
  }

  @Can('roles.manage')
  @PlatformScope()
  @Post('platform/admins')
  grantPlatformAdmin(
    @CurrentUser() actor: AuthenticatedUser,
    @Body(zodBody(grantAdminSchema)) body: GrantAdminInput,
  ): Promise<StaffingResult> {
    return this.staffing.grantPlatformAdmin(actor, body);
  }

  @Can('roles.manage')
  @PlatformScope()
  @Post('platform/admins/:userId/revoke')
  @HttpCode(HttpStatus.OK)
  revokePlatformAdmin(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('userId') userId: string,
    @Body(zodBody(endAccessSchema)) body: EndAccessInput,
  ): Promise<StaffingResult> {
    return this.staffing.revokePlatformAdmin(actor, userId, body);
  }
}
