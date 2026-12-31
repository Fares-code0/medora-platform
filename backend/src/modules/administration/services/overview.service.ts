/**
 * `GET /administration/overview` — API §18.1, RM M23.1.
 *
 * > ✅ Verify: aggregates match a hand-computed seeded scenario;
 * > p95 < 200 ms.
 *
 * ## Every figure is a count, and they run as one batch
 *
 * The counts share one REPEATABLE READ transaction, so every number
 * describes the same instant. Run separately, a busy clinic could return a
 * "completed" figure from after a "total" figure and show more completed
 * appointments than appointments.
 *
 * ## Percentages are defined, including at zero
 *
 * `doctorUtilization` is the share of doctors with at least one
 * appointment today; `clinicOccupancy` the share of rooms occupied. Both
 * answer **0** when the denominator is zero rather than `NaN` — a clinic
 * with no rooms is not 0/0 percent occupied, it is not occupied.
 *
 * ## `averageWaitingMinutes` is derived from check-in times
 *
 * Not stored, and computed against the request's own clock, so two
 * reads a minute apart disagree — which is what a waiting time is.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AdminScopeService, HospitalOperationalAccess } from '../../../shared/authz';
import { OverviewRepository } from '../repositories/overview.repository';

function percent(part: number, whole: number): number {
  if (whole === 0) return 0;

  return Math.round((part / whole) * 1000) / 10;
}

@Injectable()
export class OverviewService {
  constructor(
    private readonly overview: OverviewRepository,
    private readonly access: HospitalOperationalAccess,
    private readonly scopes: AdminScopeService,
  ) {}

  /**
   * The overview aggregates every hospital's appointments, queue, waiting
   * room, doctors and rooms, so it is a Platform Admin's cross-hospital read
   * (OD-07, #283): audited metadata-only, once, before the counts run. Any
   * other administrator is refused here as at the guard.
   */
  async build(actor: AuthenticatedUser, now: Date = new Date()) {
    // The counts run under system scope, so this is checked here and not only
    // by the route guard: `readFilter` alone accepts a Hospital Admin.
    await this.scopes.requirePlatform(actor);
    await this.access.readFilter(actor, undefined, 'operations_overview');

    const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
    const to = new Date(from.getTime() + 86_400_000);

    const { appointments, byHour, waiting, queueLength, doctors, rooms } = await this.overview.counts(from, to, now);

    // 24 buckets, all present including the empty ones: a histogram that
    // skipped quiet hours would draw a clinic that closes at random.
    const hourlyActivity = new Array<number>(24).fill(0);
    for (const { hour, n } of byHour) hourlyActivity[hour] = n;

    return {
      todaysPatients: appointments.patients,
      todaysAppointments: appointments.total,
      waiting: waiting.n,
      queueLength,
      completed: appointments.completed,
      cancelled: appointments.cancelled,
      doctorUtilization: percent(appointments.doctors, doctors),
      averageWaitingMinutes: Math.round(waiting.averageMinutes),
      clinicOccupancy: percent(rooms.occupied, rooms.total),
      hourlyActivity,
      range: { from: from.toISOString(), to: to.toISOString() },
    };
  }
}
