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
  Put,
  Query,
} from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { AppException } from '../../../common/errors/app.exception';
import { EmitsEntityTag, type IfMatch, IfMatchHeader } from '../../../common/http/optimistic-concurrency';
import { zodBody, zodQuery } from '../../../common/validation/zod-validation.pipe';
import { HospitalScope, NotPhi, PhiRead, Roles } from '../../../shared/authz';
import {
  announcementPatchSchema,
  announcementSchema,
  assignRoomSchema,
  departmentPatchSchema,
  departmentSchema,
  holidaySchema,
  operationalListQuerySchema,
  pageQuerySchema,
  policyPatchSchema,
  policySchema,
  resourcePatchSchema,
  resourceSchema,
  roomPatchSchema,
  roomSchema,
  shiftSchema,
  staffPatchSchema,
  staffSchema,
  templatePatchSchema,
  templateSchema,
  workingWeekSchema,
  type AnnouncementBody,
  type AnnouncementPatchBody,
  type AssignRoomBody,
  type DepartmentBody,
  type DepartmentPatchBody,
  type HolidayBody,
  type OperationalListQuery,
  type PageQuery,
  type PolicyBody,
  type PolicyPatchBody,
  type ResourceBody,
  type ResourcePatchBody,
  type RoomBody,
  type RoomPatchBody,
  type ShiftBody,
  type StaffBody,
  type StaffPatchBody,
  type TemplateBody,
  type TemplatePatchBody,
  type WorkingWeekBody,
} from '../dto/administration.schema';
import { DirectoryService } from '../services/directory.service';
import { OperationsService } from '../services/operations.service';
import { OverviewService } from '../services/overview.service';

/**
 * The Administration Center — API §18, RM M23.
 *
 * ## Guarded by role, not by capability, and the roadmap says so
 *
 * M23's own header is "**All routes:** admin role". That is a coarser
 * guard than the capability checks the clinical modules use, and
 * deliberately so: these sixteen resource groups are clinic operations
 * rather than patient data, and the permission catalogue has no
 * `administration.*` capability to check. Inventing one would put a
 * permission on the wire that no seeded role holds — the same
 * reservation `AnalyticsController` records for §12.
 *
 * One narrow exception, by role for the same reason: `GET queue` and
 * `GET waiting-room` also admit **reception**, whose workspace owns those two
 * screens. Their writes, and every other route here, stay admin-only.
 *
 * ## `platform-status` is absent, and that is M23.6
 *
 * Its verify step requires "system health reads real probe data, not
 * constants", and the probes are **M38.1**'s. A route returning
 * hard-coded CPU and uptime would be the one thing that step forbids.
 * See RA-M23.1.
 */
@Roles('admin')
@Controller('administration')
export class AdministrationController {
  constructor(
    private readonly directory: DirectoryService,
    private readonly operations: OperationsService,
    private readonly overview: OverviewService,
  ) {}

  /* ── M23.1 ─────────────────────────────────────────────────── */

  @NotPhi('hospital operations counts')

  @Get('overview')
  clinicOverview(@CurrentUser() user: AuthenticatedUser) {
    return this.overview.build(user);
  }

  /* ── M23.2 — staff ─────────────────────────────────────────── */

  @NotPhi('staff directory')

  @Get('staff')
  listStaff(@Query(zodQuery(pageQuerySchema)) query: PageQuery) {
    return this.directory.listStaff(query.page, query.pageSize);
  }

  @Post('staff')
  @HttpCode(HttpStatus.CREATED)
  createStaff(@Body(zodBody(staffSchema)) body: StaffBody) {
    return this.directory.createStaff(body);
  }

  @Patch('staff/:id')
  updateStaff(@Param('id') id: string, @Body(zodBody(staffPatchSchema)) body: StaffPatchBody) {
    return this.directory.updateStaff(id, body);
  }

  @Delete('staff/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteStaff(@Param('id') id: string): Promise<void> {
    return this.directory.deleteStaff(id);
  }

  /* ── M23.2 — departments ───────────────────────────────────── */

  @NotPhi('hospital configuration')

  @Get('departments')
  listDepartments() {
    return this.directory.listDepartments();
  }

  @Post('departments')
  @HttpCode(HttpStatus.CREATED)
  createDepartment(@Body(zodBody(departmentSchema)) body: DepartmentBody) {
    return this.directory.createDepartment(body);
  }

  @Patch('departments/:id')
  updateDepartment(
    @Param('id') id: string,
    @Body(zodBody(departmentPatchSchema)) body: DepartmentPatchBody,
  ) {
    return this.directory.updateDepartment(id, body);
  }

  @Delete('departments/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteDepartment(@Param('id') id: string): Promise<void> {
    return this.directory.deleteDepartment(id);
  }

  /* ── M23.2 — rooms and resources (hospital-owned, D-02 / #56) ── */

  /*
   * Rooms and resources belong to exactly one hospital (ADR-061 §10 item 40).
   * `@HospitalScope()` admits a Hospital Admin, and `DirectoryService`
   * confines it to its own hospital, taken from its server-side assignment.
   * A Platform Admin may list (audited, optionally narrowed by
   * `?hospitalId=`) but every write answers 403 — read does not imply write.
   */

  @HospitalScope()
  @NotPhi('hospital configuration')
  @Get('rooms')
  listRooms(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
  ) {
    return this.directory.listRooms(user, query);
  }

  @HospitalScope()
  @Post('rooms')
  @HttpCode(HttpStatus.CREATED)
  createRoom(@CurrentUser() user: AuthenticatedUser, @Body(zodBody(roomSchema)) body: RoomBody) {
    return this.directory.createRoom(user, body);
  }

  @HospitalScope()
  @Patch('rooms/:id')
  updateRoom(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(zodBody(roomPatchSchema)) body: RoomPatchBody,
  ) {
    return this.directory.updateRoom(user, id, body);
  }

  @HospitalScope()
  @Delete('rooms/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteRoom(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.directory.deleteRoom(user, id);
  }

  @HospitalScope()
  @NotPhi('hospital configuration')
  @Get('resources')
  listResources(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
  ) {
    return this.directory.listResources(user, query);
  }

  @HospitalScope()
  @Post('resources')
  @HttpCode(HttpStatus.CREATED)
  createResource(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(resourceSchema)) body: ResourceBody,
  ) {
    return this.directory.createResource(user, body);
  }

  @HospitalScope()
  @Patch('resources/:id')
  updateResource(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(zodBody(resourcePatchSchema)) body: ResourcePatchBody,
  ) {
    return this.directory.updateResource(user, id, body);
  }

  @HospitalScope()
  @Delete('resources/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteResource(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.directory.deleteResource(user, id);
  }

  /* ── M23.3 — schedule ──────────────────────────────────────── */

  /*
   * The working week and the rota are hospital-owned (#261, D-02). A Hospital
   * Admin reads and writes its own hospital's, taken from its server-side
   * assignment. A Platform Admin reads across hospitals (audited, narrowed by
   * `?hospitalId=`) and writes no hospital's: it keeps only the platform-wide
   * default week, and every shift write answers 403.
   */

  @HospitalScope()
  @NotPhi('hospital configuration')

  @Get('working-days')
  workingDays(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
  ) {
    return this.operations.workingDays(user, query);
  }

  /**
   * `PUT`, taking the whole week.
   *
   * M23.3's verify step is that the seven rows "can be updated but not
   * created or deleted", so there is no `POST` and no `DELETE` here —
   * the shape of the route is the guarantee.
   */
  @HospitalScope()
  @Put('working-days')
  replaceWorkingWeek(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(workingWeekSchema)) body: WorkingWeekBody,
  ) {
    return this.operations.replaceWorkingWeek(user, body);
  }

  /*
   * Holidays are hospital-owned (#261, D-02; owner decisions 2026-12-20,
   * ADR-062 §8), with the same access as announcements and policies: a
   * Hospital Admin manages its own hospital's; a Platform Admin reads across
   * hospitals (audited, `?hospitalId=`) and every write answers 403. Legacy
   * holidays (no hospital) are visible to a Platform Admin only.
   */

  @HospitalScope()
  @NotPhi('hospital configuration')

  @Get('holidays')
  holidays(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
  ) {
    return this.operations.holidays(user, query);
  }

  @HospitalScope()
  @Post('holidays')
  @HttpCode(HttpStatus.CREATED)
  createHoliday(@CurrentUser() user: AuthenticatedUser, @Body(zodBody(holidaySchema)) body: HolidayBody) {
    return this.operations.createHoliday(user, body);
  }

  @HospitalScope()
  @Delete('holidays/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteHoliday(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.operations.deleteHoliday(user, id);
  }

  @HospitalScope()
  @NotPhi('staff rota')

  @Get('shifts')
  shifts(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
  ) {
    return this.operations.shifts(user, query);
  }

  @HospitalScope()
  @Post('shifts')
  @HttpCode(HttpStatus.CREATED)
  createShift(@CurrentUser() user: AuthenticatedUser, @Body(zodBody(shiftSchema)) body: ShiftBody) {
    return this.operations.createShift(user, body);
  }

  @HospitalScope()
  @Delete('shifts/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteShift(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.operations.deleteShift(user, id);
  }

  /* ── M23.4 — queue and waiting room ────────────────────────── */

  /*
   * The two READ routes of M23.4 also admit reception, whose workspace owns
   * the Queue and Waiting Room screens. Handler metadata overrides the
   * class's `@Roles('admin')` (the guard reads `getAllAndOverride`), so this
   * widens these two routes only; every write below stays admin-only.
   */
  // The queue and the waiting room are a hospital's own (F-01, OD-07): a
  // Hospital Admin (or a receptionist) reaches them, confined to that
  // hospital by the service; a Platform Admin is refused there.
  @Roles('admin', 'reception')
  @HospitalScope()
  @PhiRead('patient_queue')
  @Get('queue')
  queue(@CurrentUser() user: AuthenticatedUser) {
    return this.operations.queue(user);
  }

  @HospitalScope()
  @Post('queue/:id/advance')
  @HttpCode(HttpStatus.NO_CONTENT)
  advance(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.operations.advance(user, id);
  }

  @HospitalScope()
  @Post('queue/:id/assign-room')
  @HttpCode(HttpStatus.OK)
  assignRoom(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(zodBody(assignRoomSchema)) body: AssignRoomBody,
  ) {
    return this.operations.assignRoom(user, id, body.roomId);
  }

  @HospitalScope()
  @Post('queue/:id/remove')
  @HttpCode(HttpStatus.NO_CONTENT)
  removeFromQueue(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.operations.removeFromQueue(user, id);
  }

  @Roles('admin', 'reception')
  @HospitalScope()
  @PhiRead('waiting_room')
  @Get('waiting-room')
  waitingRoom(@CurrentUser() user: AuthenticatedUser) {
    return this.operations.waitingRoom(user);
  }

  @HospitalScope()
  @Post('waiting-room/:id/call')
  @HttpCode(HttpStatus.OK)
  call(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.operations.moveWaiting(user, id, 'call');
  }

  @HospitalScope()
  @Post('waiting-room/:id/seat')
  @HttpCode(HttpStatus.OK)
  seat(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string) {
    return this.operations.moveWaiting(user, id, 'seat');
  }

  /* ── M23.5 — announcements, policies, templates ────────────── */

  /*
   * Announcements are hospital-owned (#261, D-261-01, ADR-062): a Hospital
   * Admin reads and writes its own hospital's, taken from its server-side
   * assignment; a Platform Admin reads across hospitals (audited, narrowed
   * by `?hospitalId=`) and every write answers 403 (D-02).
   */

  @HospitalScope()
  @NotPhi('hospital announcements')

  @Get('announcements')
  announcements(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
    @Query('includeExpired') includeExpired?: string,
  ) {
    return this.operations.announcements(user, includeExpired === 'true', query);
  }

  @HospitalScope()
  @Post('announcements')
  @HttpCode(HttpStatus.CREATED)
  createAnnouncement(
    @CurrentUser() user: AuthenticatedUser,
    @Body(zodBody(announcementSchema)) body: AnnouncementBody,
  ) {
    return this.operations.createAnnouncement(user, body);
  }

  @HospitalScope()
  @EmitsEntityTag({ ifMatch: true })
  @Patch('announcements/:id')
  updateAnnouncement(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(zodBody(announcementPatchSchema)) body: AnnouncementPatchBody,
    @IfMatchHeader() precondition: IfMatch | undefined,
  ) {
    return this.operations.updateAnnouncement(user, id, body, precondition);
  }

  @HospitalScope()
  @Delete('announcements/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteAnnouncement(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.operations.deleteAnnouncement(user, id);
  }

  /*
   * Policies are hospital-owned (#261, D-261-02, ADR-062), with the same
   * access as announcements: a Hospital Admin manages its own hospital's; a
   * Platform Admin reads across hospitals (audited, `?hospitalId=`) and every
   * write answers 403 (D-02).
   */

  @HospitalScope()
  @NotPhi('hospital policies')

  @Get('policies')
  policies(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(operationalListQuerySchema)) query: OperationalListQuery,
  ) {
    return this.operations.policies(user, query);
  }

  @HospitalScope()
  @Post('policies')
  @HttpCode(HttpStatus.CREATED)
  createPolicy(@CurrentUser() user: AuthenticatedUser, @Body(zodBody(policySchema)) body: PolicyBody) {
    return this.operations.createPolicy(user, body);
  }

  @HospitalScope()
  @EmitsEntityTag({ ifMatch: true })
  @Patch('policies/:id')
  updatePolicy(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body(zodBody(policyPatchSchema)) body: PolicyPatchBody,
    @IfMatchHeader() precondition: IfMatch | undefined,
  ) {
    return this.operations.updatePolicy(user, id, body, precondition);
  }

  @HospitalScope()
  @Delete('policies/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deletePolicy(@CurrentUser() user: AuthenticatedUser, @Param('id') id: string): Promise<void> {
    return this.operations.deletePolicy(user, id);
  }

  @NotPhi('document templates')

  @Get('document-templates')
  templates() {
    return this.operations.templates();
  }

  @Post('document-templates')
  @HttpCode(HttpStatus.CREATED)
  createTemplate(@Body(zodBody(templateSchema)) body: TemplateBody) {
    return this.operations.createTemplate(body);
  }

  @EmitsEntityTag({ ifMatch: true })
  @Patch('document-templates/:id')
  updateTemplate(
    @Param('id') id: string,
    @Body(zodBody(templatePatchSchema)) body: TemplatePatchBody,
    @IfMatchHeader() precondition: IfMatch | undefined,
  ) {
    return this.operations.updateTemplate(id, body, precondition);
  }

  @Delete('document-templates/:id')
  @HttpCode(HttpStatus.NO_CONTENT)
  deleteTemplate(@Param('id') id: string): Promise<void> {
    return this.operations.deleteTemplate(id);
  }

  /* ── M23.6 ─────────────────────────────────────────────────── */

  /**
   * Refused rather than stubbed.
   *
   * `PlatformStatus` carries `system` health — uptime, CPU, RAM,
   * storage, API response time — and M23.6's verify step says it must
   * read "real probe data, not constants". Those probes are **M38.1**'s
   * and do not exist. A route returning plausible constants would pass
   * a smoke test and mislead the one reader who matters: an
   * administrator deciding whether the platform is healthy.
   */
  @NotPhi('platform health')
  @Get('platform-status')
  platformStatus(): never {
    throw new AppException(501, {
      message:
        'Platform status is not implemented yet: its system-health figures need the M38.1 monitoring probes.',
      code: 'not_implemented',
    });
  }

  /* ── M23.7 ─────────────────────────────────────────────────── */

  /**
   * The thin recent feed. The full audit surface — filters, export,
   * incident bookmarks — is **M28**. Each read writes an
   * `audit_ledger.read` event, as on that surface.
   */
  @NotPhi('audit ledger metadata; carries identifiers, never clinical content')
  @Get('audit-events')
  auditEvents(@CurrentUser() actor: AuthenticatedUser, @Query('limit') limit?: string) {
    const parsed = Number.parseInt(limit ?? '25', 10);
    const take = Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), 100) : 25;

    return this.operations.recentAuditEvents(actor, take);
  }
}
