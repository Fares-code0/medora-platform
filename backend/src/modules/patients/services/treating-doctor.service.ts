/**
 * Giving a patient another treating doctor, and ending that (ADR-065, owner
 * decision D-065-05).
 *
 * ## Who decides
 *
 * The Hospital Admin of the hospital, for a patient whom that hospital has. A
 * Platform Admin reaches no patient (OD-07) and gets the same 404 as for a
 * patient who does not exist.
 *
 * ## What an assignment gives
 *
 * The doctor's place in the care team **at this hospital**: the patient is on
 * their list, they can write with the patient (#203), and they receive the
 * patient's critical lab results (ADR-065). Ending it takes all three away
 * with the next request. It does not decide who can open the chart: every
 * doctor who works at the hospital can (ADR-054 O5).
 *
 * ## The primary doctor stays as they are
 *
 * A doctor added here is always `consulting`. Who may name or change the
 * primary doctor is open (TREATMENT_RELATIONSHIP_ACCESS.md T7), so a primary
 * assignment is neither made nor ended here.
 *
 * ## Critical results do not wait for the next schedule
 *
 * After a change the job that looks for critical results nobody was told about
 * runs at once: a new doctor hears of what is open, and a result that lost its
 * last doctor goes back to the Hospital Admin. If the queue does not take the
 * job, or not within `RAISE_WAIT_MS`, its own schedule does the same within
 * minutes. A patient who never had a critical result starts no run: one run
 * looks at every hospital, and the jobs that deliver alerts wait for it.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { DoctorPracticeStatus } from '../../../generated/prisma/enums';
import { AUDIT_DISPATCHER, type AuditDispatcher, TransactionalAuditWriter } from '../../../shared/audit';
import { AdminScopeService, CARE_ROLE, type Permission, PermissionResolver } from '../../../shared/authz';
import { BADGE_COUNTS, CacheService } from '../../../shared/cache';
import { isUniqueViolation } from '../../../shared/database';
import { CRITICAL_LAB_RERAISE_JOB, JOB_QUEUE, type JobQueuePort } from '../../../shared/jobs';
import type { TreatingDoctorEndedView, TreatingDoctorView } from '../dto/treating-doctor.dto';
import type { AssignTreatingDoctorInput, EndTreatingDoctorInput } from '../dto/treating-doctor.schema';
import {
  type AssignmentRow,
  type EligibleDoctor,
  type HospitalChart,
  TreatingDoctorRepository,
} from '../repositories/treating-doctor.repository';

/** What treating a patient takes: opening the record, and reviewing a laboratory result. */
const CLINICAL: readonly Permission[] = ['records.view', 'labs.review'];

/** How long an answer waits for the queue: `enqueue` itself waits for Redis without a bound. */
export const RAISE_WAIT_MS = 3_000;

const notFound = (): AppException => AppException.notFound('Patient not found');

/**
 * One answer for a doctor who does not exist, works elsewhere, or may not treat
 * here today, so that it says nothing about another hospital's doctors.
 */
const notEligible = (): AppException =>
  AppException.validation(
    { doctorId: ['This doctor cannot treat patients at your hospital today'] },
    'The doctor is not eligible',
    'doctor_not_eligible',
  );

@Injectable()
export class TreatingDoctorService {
  private readonly logger = new Logger(TreatingDoctorService.name);

  constructor(
    private readonly doctors: TreatingDoctorRepository,
    private readonly scopes: AdminScopeService,
    private readonly permissions: PermissionResolver,
    private readonly audit: TransactionalAuditWriter,
    private readonly cache: CacheService,
    @Inject(AUDIT_DISPATCHER) private readonly ledger: AuditDispatcher,
    @Inject(JOB_QUEUE) private readonly jobs: JobQueuePort,
  ) {}

  async list(user: AuthenticatedUser, patientId: string): Promise<readonly TreatingDoctorView[]> {
    const chart = await this.reachable(user, patientId);
    const rows = await this.doctors.live(chart);
    // Whom the critical lab alerts count as treating: `CriticalLabRoutingService` asks the same.
    const eligible = await this.eligible(
      chart.hospitalId,
      rows.map(({ doctor }) => doctor.id),
      ['labs.review'],
    );
    return rows.map((row) => viewOf(row, eligible.has(row.doctor.id)));
  }

  async assign(
    user: AuthenticatedUser,
    patientId: string,
    input: AssignTreatingDoctorInput,
  ): Promise<TreatingDoctorView> {
    const chart = await this.reachable(user, patientId);
    const doctor = (await this.eligible(chart.hospitalId, [input.doctorId])).get(input.doctorId);
    if (doctor === undefined) throw notEligible();

    const now = new Date();
    const outcome = await this.doctors
      .assign(chart, doctor, { actorId: user.id, now }, (tx, row, leftBehindEnded) =>
        this.audit.recordWithin(
          tx,
          event(user, 'patient.treating_doctor_assigned', chart, row, now, {
            reason: input.reason,
            // Of this doctor, from an employment here that is over (`LIVE`).
            ...(leftBehindEnded > 0 && { leftBehindEnded }),
          }),
        ),
      )
      .catch((error: unknown) => {
        if (!isUniqueViolation(error)) throw error;
        throw AppException.conflict('The doctor treats this patient already', 'already_assigned');
      });
    if (outcome.kind === 'patient_gone') throw notFound();
    if (outcome.kind === 'doctor_gone') throw notEligible();

    await this.raiseOpenResults(chart);
    return viewOf(outcome.row, true);
  }

  async end(
    user: AuthenticatedUser,
    patientId: string,
    assignmentId: string,
    input: EndTreatingDoctorInput,
  ): Promise<TreatingDoctorEndedView> {
    const chart = await this.reachable(user, patientId);
    const row = await this.doctors.one(chart, assignmentId);
    if (row === null) throw AppException.notFound('Assignment not found');
    if (row.role !== 'consulting') {
      throw AppException.conflict('The primary doctor cannot be ended here', 'primary_doctor');
    }

    const now = new Date();
    const ended = await this.doctors.end(chart, row, now, (tx) =>
      this.audit.recordWithin(tx, event(user, 'patient.treating_doctor_ended', chart, row, now, { reason: input.reason })),
    );
    if (!ended) throw AppException.notFound('Assignment not found');

    await this.cache.invalidate(BADGE_COUNTS, [row.doctor.userId]);
    await this.raiseOpenResults(chart);
    return { id: row.id, endedAt: now.toISOString() };
  }

  /**
   * The caller's hospital comes from their staffing, never from the request. A
   * refusal is on the ledger like every refused reach of a patient (AZ-06), and
   * says no more than the answer does.
   */
  private async reachable(user: AuthenticatedUser, publicId: string): Promise<HospitalChart> {
    const scope = await this.scopes.scopeOf(user);
    const chart = scope.kind === 'hospital' ? await this.doctors.chartAt(publicId, scope.hospitalId) : null;
    if (chart !== null) return chart;
    await this.ledger.record({
      action: 'patient_scope.denied',
      actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
      entityType: 'patient',
      entityId: publicId,
    });
    throw notFound();
  }

  private async eligible(
    hospitalId: string,
    doctorIds: readonly string[],
    needed: readonly Permission[] = CLINICAL,
  ): Promise<ReadonlyMap<string, EligibleDoctor>> {
    const allowed = new Map<string, EligibleDoctor>();
    for (const doctor of await this.doctors.eligible(hospitalId, doctorIds)) {
      const principal = { userId: doctor.userId, roleCode: CARE_ROLE, authzVersion: doctor.authzVersion };
      if (await this.permissions.canAll(principal, needed)) allowed.set(doctor.doctorId, doctor);
    }
    return allowed;
  }

  /**
   * The change is committed: a queue that is down must not turn it into an
   * error, and one that stops answering must not hold the answer. A job that is
   * taken after the wait only runs once more, and finds nothing new to raise.
   */
  private async raiseOpenResults(chart: HospitalChart): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    try {
      if (!(await this.doctors.hasCriticalResult(chart))) return;
      await Promise.race([
        this.jobs.enqueue(CRITICAL_LAB_RERAISE_JOB, 'manual'),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('The job queue did not answer in time')), RAISE_WAIT_MS);
        }),
      ]);
    } catch {
      this.logger.warn('The open critical lab results are raised by the next scheduled run instead of at once');
    } finally {
      clearTimeout(timer);
    }
  }
}

function viewOf({ id, role, assignedAt, doctor }: AssignmentRow, eligible: boolean): TreatingDoctorView {
  return {
    id,
    doctorId: doctor.id,
    fullName: doctor.fullName,
    specialty: doctor.specialty,
    role: role === 'primary' ? 'primary' : 'consulting',
    assignedAt: assignedAt.toISOString(),
    availability: !eligible
      ? 'unavailable'
      : doctor.practiceStatus === DoctorPracticeStatus.VACATION
        ? 'on_vacation'
        : 'available',
  };
}

function event(
  user: AuthenticatedUser,
  action: string,
  chart: HospitalChart,
  { id, doctor }: AssignmentRow,
  effectiveAt: Date,
  more: { readonly reason: string; readonly leftBehindEnded?: number },
) {
  return {
    action,
    actor: { userId: user.id, role: user.role, sessionId: user.sessionId },
    entityType: 'patient',
    entityId: chart.publicId,
    hospitalId: chart.hospitalId,
    occurredAt: effectiveAt,
    metadata: {
      assignmentId: id,
      doctorId: doctor.id,
      doctorUserId: doctor.userId,
      role: 'consulting',
      effectiveAt: effectiveAt.toISOString(),
      ...more,
    },
  };
}
