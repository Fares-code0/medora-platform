/**
 * The Row-0 banner's three sources (API §16.3, RM M27.3).
 *
 * ## Its own class, and that is what makes "fail loud" testable
 *
 * M27.3's verify step is: *with the source query forced to fail the
 * endpoint returns 5xx, never 200 with `[]`*. Forcing a query to fail
 * needs a seam, and a seam a test can reach is a provider it can
 * substitute. Splitting these three queries out of `DashboardRepository`
 * is that seam — the spec binds this class to one that throws and
 * asserts the route does not answer 200.
 *
 * Nothing here catches anything. A rejection propagates to the service,
 * which also does not catch it, and reaches the exception filter as a
 * 500. That chain is the feature: this is a safety surface, and an empty
 * banner is indistinguishable from a safe one.
 */

import { Injectable } from '@nestjs/common';

import type { Prisma } from '../../../generated/prisma/client';
import { PrismaService } from '../../../shared/database';

export interface CriticalLabRow {
  readonly publicId: string;
  readonly requestedAt: Date;
  readonly patient: { readonly fullName: string };
  readonly test: { readonly name: string };
}

export interface AlertRow {
  readonly id: string;
  readonly createdAt: Date;
  readonly message: string;
  readonly patient: { readonly fullName: string };
}

export interface RescheduleRow {
  readonly publicId: string;
  readonly startsAt: Date;
  readonly patient: { readonly fullName: string };
}

/**
 * Part of a source (#282): at most `take` rows, after the row a page ended
 * on. Keyset, not offset: alerts leave these lists as they are reviewed, and
 * an offset would then step over the ones that moved up. Without a slice a
 * method returns every row, which is what the unpaged banner needs.
 */
export interface AlertSlice {
  readonly take: number;
  readonly after?: { readonly at: Date; readonly id: string } | undefined;
}

@Injectable()
export class CriticalAlertsRepository {
  constructor(private readonly prisma: PrismaService) {}

  /** Released, flagged critical, and nobody has looked at it yet. Oldest first. */
  unreviewedCriticalLabs(doctorId: string, slice?: AlertSlice): Promise<CriticalLabRow[]> {
    const after = slice?.after;
    return this.prisma.db.labOrder.findMany({
      where: {
        AND: [
          criticalLabs(doctorId),
          after === undefined
            ? {}
            : {
                OR: [
                  { requestedAt: { gt: after.at } },
                  { requestedAt: after.at, publicId: { gt: after.id } },
                ],
              },
        ],
      },
      select: {
        publicId: true,
        requestedAt: true,
        patient: { select: { fullName: true } },
        test: { select: { name: true } },
      },
      orderBy: [{ requestedAt: 'asc' }, { publicId: 'asc' }],
      ...taking(slice),
    });
  }

  /**
   * Active critical alerts on the patients this doctor sees **today**.
   *
   * `patient_clinical_alerts` is DB §B12's "fixed, non-dismissible
   * banner content" — the row a conflict is recorded on. The banner does
   * not re-run a safety screen: the screen runs where prescribing
   * happens (M13.3), in a module this one may not import, and re-deriving
   * a conflict here would be a second implementation of a
   * patient-safety rule.
   */
  async todaysCriticalAlerts(
    doctorId: string,
    dayStart: Date,
    dayEnd: Date,
    slice?: AlertSlice,
  ): Promise<AlertRow[]> {
    const after = slice?.after;
    const patientIds = await this.patientsSeen(doctorId, dayStart, dayEnd);
    return this.prisma.db.patientClinicalAlert.findMany({
      where: {
        AND: [
          alertsOf(doctorId, patientIds),
          after === undefined
            ? {}
            : { OR: [{ createdAt: { gt: after.at } }, { createdAt: after.at, id: { gt: after.id } }] },
        ],
      },
      select: { id: true, createdAt: true, message: true, patient: { select: { fullName: true } } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      ...taking(slice),
    });
  }

  /** Urgent appointments that were moved and are still ahead. Soonest first. */
  urgentReschedules(doctorId: string, from: Date, slice?: AlertSlice): Promise<RescheduleRow[]> {
    const after = slice?.after;
    return this.prisma.db.appointment.findMany({
      where: {
        AND: [
          movedUrgent(doctorId, from),
          after === undefined
            ? {}
            : {
                OR: [
                  { startsAt: { gt: after.at } },
                  { startsAt: after.at, publicId: { gt: after.id } },
                ],
              },
        ],
      },
      select: { publicId: true, startsAt: true, patient: { select: { fullName: true } } },
      orderBy: [{ startsAt: 'asc' }, { publicId: 'asc' }],
      ...taking(slice),
    });
  }

  /** Every alert the three sources hold, whichever page was asked for. */
  async countAlerts(doctorId: string, dayStart: Date, dayEnd: Date, from: Date): Promise<number> {
    const counts = await Promise.all([
      this.prisma.db.labOrder.count({ where: criticalLabs(doctorId) }),
      this.patientsSeen(doctorId, dayStart, dayEnd).then((patientIds) =>
        this.prisma.db.patientClinicalAlert.count({ where: alertsOf(doctorId, patientIds) }),
      ),
      this.prisma.db.appointment.count({ where: movedUrgent(doctorId, from) }),
    ]);
    return counts.reduce((total, count) => total + count, 0);
  }

  /**
   * The patients the doctor sees on that day, at the hospital they practise
   * at. Read first, so that the alerts are found through their patient index:
   * as one nested condition PostgreSQL reads every active critical alert of
   * the hospital.
   */
  private async patientsSeen(doctorId: string, dayStart: Date, dayEnd: Date): Promise<string[]> {
    const visits = await this.prisma.db.appointment.findMany({
      where: { doctorId, startsAt: { gte: dayStart, lt: dayEnd }, ...atPractice(doctorId) },
      select: { patientId: true },
      distinct: ['patientId'],
    });
    return visits.map((visit) => visit.patientId);
  }
}

function taking(slice: AlertSlice | undefined): { take?: number } {
  return slice === undefined ? {} : { take: slice.take };
}

// One predicate per source, shared by its rows and its count, so the total
// cannot describe a different set than the pages do.

/**
 * Of the orders the doctor placed and of the patients in their live care at the
 * order's own hospital, as the action queue has it: whoever ordered the test may have left (ADR-065).
 */
function criticalLabs(doctorId: string): Prisma.LabOrderWhereInput {
  return {
    deletedAt: null,
    hasCriticalResult: true,
    reviewedAt: null,
    ...atPractice(doctorId),
    OR: [
      { orderedBy: doctorId },
      { hospitalMedicalRecord: { is: { assignments: { some: { doctorId, revokedAt: null } } } } },
    ],
  };
}

/** The alerts of the doctor's current hospital (F-01) on these patients. */
function alertsOf(doctorId: string, patientIds: string[]): Prisma.PatientClinicalAlertWhereInput {
  return { active: true, severity: 'CRITICAL', patientId: { in: patientIds }, ...atPractice(doctorId) };
}

function movedUrgent(doctorId: string, from: Date): Prisma.AppointmentWhereInput {
  return {
    doctorId,
    ...atPractice(doctorId),
    priority: 'URGENT',
    status: 'RESCHEDULED',
    startsAt: { gte: from },
  };
}

/**
 * Resource-level DR-05 for the doctor's own dashboards (audit F-01): rows
 * belonging to a hospital where the doctor practises now, through the
 * patient's Hospital Medical Record there. After a transfer, the former
 * hospital's appointments, orders, notes and alerts leave the dashboard.
 */
function atPractice(doctorId: string) {
  return {
    hospitalMedicalRecord: {
      is: { hospital: { is: { doctorEmployments: { some: { doctorId, endedAt: null } } } } },
    },
  } as const;
}
