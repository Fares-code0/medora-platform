import { Controller, Get, Query } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { CurrentUser } from '../../../common/auth/current-user.decorator';
import { zodQuery } from '../../../common/validation/zod-validation.pipe';
import { HospitalScope, NotPhi, PlatformScope, Roles } from '../../../shared/authz';
import type { HospitalReportView, PlatformReportView } from '../dto/admin-report.dto';
import { adminReportQuerySchema, type AdminReportQuery } from '../dto/admin-report.schema';
import { AdminReportService } from '../services/admin-report.service';

/**
 * Administrator reports — API §12.6, §12.7 (#289; ADR-061 §9 D8, D9).
 *
 * Guarded by role and tier, like the Administration Center's overview: the
 * catalogue has no reporting capability, and `appointments.manageOwn`, which
 * guards the doctor-own reports, is outside the `admin` ceiling.
 *
 * Two paths rather than one with a scope parameter: each states its tier to
 * the guard, and neither takes a hospital from the client.
 */
@Roles('admin')
@Controller('admin/reports')
export class AdminReportsController {
  constructor(private readonly reports: AdminReportService) {}

  /** §12.6 — the caller's own hospital. The service refuses a Platform Admin. */
  @HospitalScope()
  @NotPhi('hospital aggregate counts; no patient-level data')
  @Get('hospital')
  hospital(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(adminReportQuerySchema)) query: AdminReportQuery,
  ): Promise<HospitalReportView> {
    return this.reports.hospital(user, query);
  }

  /** §12.7 — platform-wide, never per hospital; audited. */
  @PlatformScope()
  @NotPhi('platform-wide aggregate counts; no patient-level data')
  @Get('platform')
  platform(
    @CurrentUser() user: AuthenticatedUser,
    @Query(zodQuery(adminReportQuerySchema)) query: AdminReportQuery,
  ): Promise<PlatformReportView> {
    return this.reports.platform(user, query);
  }
}
