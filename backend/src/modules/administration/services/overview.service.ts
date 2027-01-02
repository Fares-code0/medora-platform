/**
 * `GET /administration/overview` — API §18.1, RM M23.1.
 *
 * ## Every figure is "not available" (#536)
 *
 * Each figure describes every hospital together. No read of that kind has an
 * approved and secure implementation, so the owner decided on 2026-12-31 that
 * the overview says so instead: `null` and a place in `unavailable`, never 0,
 * which would read as "nothing is happening".
 *
 * Nothing is read from the database, so the answer does not depend on the
 * database role or on Row-Level Security. Room occupancy and the number of
 * doctors are within a Platform Admin's own scope; as totals over every
 * hospital they fall under the same decision, so they are not given either.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AdminScopeService, HospitalOperationalAccess } from '../../../shared/authz';
import { type ClinicOverviewView, OVERVIEW_FIGURES, type OverviewFigure } from '../dto/overview.dto';

const NOT_AVAILABLE: Readonly<Record<OverviewFigure, null>> = {
  todaysPatients: null,
  todaysAppointments: null,
  waiting: null,
  queueLength: null,
  completed: null,
  cancelled: null,
  doctorUtilization: null,
  averageWaitingMinutes: null,
  clinicOccupancy: null,
  hourlyActivity: null,
};

@Injectable()
export class OverviewService {
  constructor(
    private readonly access: HospitalOperationalAccess,
    private readonly scopes: AdminScopeService,
  ) {}

  /**
   * A Platform Admin's cross-hospital request (OD-07, #283): audited
   * metadata-only, once, before it is answered. Any other administrator is
   * refused here as at the guard; `readFilter` alone accepts a Hospital Admin.
   */
  async build(actor: AuthenticatedUser, now: Date = new Date()): Promise<ClinicOverviewView> {
    await this.scopes.requirePlatform(actor);
    await this.access.readFilter(actor, undefined, 'operations_overview');

    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const to = new Date(from.getTime() + 86_400_000);

    return {
      ...NOT_AVAILABLE,
      range: { from: from.toISOString(), to: to.toISOString() },
      unavailable: OVERVIEW_FIGURES,
      unavailableReason: 'cross_hospital_figures_not_approved',
    };
  }
}
