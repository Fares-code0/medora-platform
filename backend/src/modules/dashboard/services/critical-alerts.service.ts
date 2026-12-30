/**
 * The Row-0 critical banner — API §16.3, RM M27.3.
 *
 * > ✅ Verify: with the source query forced to fail the endpoint returns
 * > 5xx, never 200 with `[]` (this is a safety surface).
 *
 * ## Nothing here catches anything, and that is the whole design
 *
 * Every other read surface in this codebase degrades gracefully. This one
 * must not. The banner's job is to say "there is an unreviewed critical
 * potassium on a patient you are seeing today", and an empty banner is
 * **indistinguishable from a safe one** — a doctor who sees no alert
 * concludes there is none. So a failure propagates: no try/catch here,
 * none in the repository, and the exception filter turns it into a 500
 * the shell must render as an error rather than as silence.
 *
 * That is the opposite of the composite's other widgets, and deliberately
 * so. `GET /dashboard/doctor` failing costs a page; this failing silently
 * costs a patient.
 */

import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import {
  ALERT_SOURCES,
  type AlertPosition,
  type AlertSource,
  type CriticalAlertsQuery,
  alertCursor,
  parseAlertCursor,
} from '../dto/critical-alerts.schema';
import {
  type AlertRow,
  type AlertSlice,
  CriticalAlertsRepository,
  type CriticalLabRow,
  type RescheduleRow,
} from '../repositories/critical-alerts.repository';
import { DashboardRepository } from '../repositories/dashboard.repository';

/** The three sources §16.3 names, as the banner spells them. */
export type CriticalAlertKind = 'unreviewed-critical-lab' | 'allergy-conflict' | 'urgent-reschedule';

export interface CriticalAlertView {
  readonly id: string;
  readonly kind: CriticalAlertKind;
  readonly patientName: string;
  readonly message: string;
  /** The instant the banner sorts and ages by. Never a formatted string. */
  readonly since: string;
  readonly path: string;
}

/**
 * `totalItems` counts every alert the doctor has, on a page or not, so a
 * client can always tell that it is not holding them all. `nextCursor` is
 * `null` on the last page, and always `null` when no page was asked for.
 */
export interface CriticalAlertsView {
  readonly alerts: readonly CriticalAlertView[];
  readonly generatedAt: string;
  readonly totalItems: number;
  readonly nextCursor: string | null;
}

interface PlacedAlert {
  readonly view: CriticalAlertView;
  readonly position: AlertPosition;
}

const DEFAULT_PAGE_SIZE = 50;

@Injectable()
export class CriticalAlertsService {
  constructor(
    private readonly alerts: CriticalAlertsRepository,
    private readonly dashboard: DashboardRepository,
  ) {}

  /**
   * Labs awaiting review (oldest first), then today's patients' alerts, then
   * moved urgent appointments (soonest first), each with a unique tiebreaker.
   *
   * Without paging parameters this is **every** alert (#282). The banner
   * polls that form and shows only what it is given, so a cap here would
   * hide a critical result from the doctor it is addressed to.
   */
  async forDoctor(
    user: AuthenticatedUser,
    query: CriticalAlertsQuery = {},
    now = new Date(),
  ): Promise<CriticalAlertsView> {
    const doctorId = await this.dashboard.doctorIdFor(user.id);
    const generatedAt = now.toISOString();

    // No practice, no alerts — and this is the one empty answer that is
    // honest, because there is nothing to be alerted about rather than a
    // query that did not run.
    if (doctorId === null) return { alerts: [], generatedAt, totalItems: 0, nextCursor: null };

    const dayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

    const read: Record<AlertSource, (slice?: AlertSlice) => Promise<PlacedAlert[]>> = {
      lab: async (slice) =>
        (await this.alerts.unreviewedCriticalLabs(doctorId, slice)).map(placeLab),
      alert: async (slice) =>
        (await this.alerts.todaysCriticalAlerts(doctorId, dayStart, dayEnd, slice)).map((row) =>
          placeConflict(row, generatedAt),
        ),
      apt: async (slice) =>
        (await this.alerts.urgentReschedules(doctorId, now, slice)).map(placeReschedule),
    };

    if (query.pageSize === undefined && query.cursor === undefined) {
      // `Promise.all`, and a rejection in any one of the three rejects the
      // whole thing. `allSettled` here would be the defect: it would
      // return the two that worked and say nothing about the third.
      const all = (await Promise.all(ALERT_SOURCES.map((source) => read[source]()))).flat();
      return {
        alerts: all.map((alert) => alert.view),
        generatedAt,
        totalItems: all.length,
        nextCursor: null,
      };
    }

    const pageSize = query.pageSize ?? DEFAULT_PAGE_SIZE;
    const after = query.cursor === undefined ? null : parseAlertCursor(query.cursor);

    // The same rule as above: a failure in the count or in any source this
    // page reaches fails the page.
    const [page, totalItems] = await Promise.all([
      this.page(read, pageSize, after),
      this.alerts.countAlerts(doctorId, dayStart, dayEnd, now),
    ]);

    return { alerts: page.alerts, generatedAt, totalItems, nextCursor: page.nextCursor };
  }

  /** Fills one page from the source the cursor stopped in, then the ones after it. */
  private async page(
    read: Record<AlertSource, (slice?: AlertSlice) => Promise<PlacedAlert[]>>,
    pageSize: number,
    after: AlertPosition | null,
  ): Promise<{ alerts: readonly CriticalAlertView[]; nextCursor: string | null }> {
    const found: PlacedAlert[] = [];
    const first = after === null ? 0 : ALERT_SOURCES.indexOf(after.source);

    for (const source of ALERT_SOURCES.slice(first)) {
      // One more than the page holds, to know whether another follows.
      const take = pageSize + 1 - found.length;
      if (take === 0) break;
      found.push(
        ...(await read[source]({ take, after: after?.source === source ? after : undefined })),
      );
    }

    const alerts = found.slice(0, pageSize);
    const last = alerts.at(-1);
    return {
      alerts: alerts.map((alert) => alert.view),
      nextCursor:
        found.length > pageSize && last !== undefined ? alertCursor(last.position) : null,
    };
  }
}

function placeLab(lab: CriticalLabRow): PlacedAlert {
  return {
    view: {
      id: `lab-${lab.publicId}`,
      kind: 'unreviewed-critical-lab',
      patientName: lab.patient.fullName,
      message: `${lab.test.name} — critical value awaiting review`,
      since: lab.requestedAt.toISOString(),
      path: `/doctor/labs/${lab.publicId}`,
    },
    position: { source: 'lab', at: lab.requestedAt, id: lab.publicId },
  };
}

function placeConflict(alert: AlertRow, generatedAt: string): PlacedAlert {
  return {
    view: {
      id: `alert-${alert.id}`,
      kind: 'allergy-conflict',
      patientName: alert.patient.fullName,
      message: alert.message,
      since: generatedAt,
      path: '/doctor/appointments',
    },
    position: { source: 'alert', at: alert.createdAt, id: alert.id },
  };
}

function placeReschedule(appointment: RescheduleRow): PlacedAlert {
  return {
    view: {
      id: `apt-${appointment.publicId}`,
      kind: 'urgent-reschedule',
      patientName: appointment.patient.fullName,
      message: 'Urgent appointment was rescheduled',
      since: appointment.startsAt.toISOString(),
      path: `/doctor/appointments/${appointment.publicId}`,
    },
    position: { source: 'apt', at: appointment.startsAt, id: appointment.publicId },
  };
}
