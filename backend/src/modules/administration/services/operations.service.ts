/**
 * Schedule, queue, waiting room, clinic content and the overview
 * (API §18, RM M23.1, M23.3–M23.5, M23.7).
 *
 * ## The waiting-room machine refuses backwards
 *
 * `waiting → called → in-room`, and nothing else. M23.4's verify step
 * names the illegal case explicitly — `in-room → called` → **409** — and
 * the refusal is a compare-and-set rather than a read-then-write, so two
 * receptionists acting at once produce one transition and one conflict
 * instead of a silent overwrite.
 *
 * ## Waiting minutes are derived, and the clock is a parameter
 *
 * "waiting minutes derived from timestamps, not stored" is the verify
 * step. They are computed from `checked_in_at`/`enqueued_at` against the
 * request's own clock, so two reads a minute apart disagree — which is
 * the point of a waiting time.
 *
 * ## Patient identifiers are masked by default
 *
 * M23.4 says so, and names these two surfaces specifically: the queue
 * and the waiting room are where a screen faces a room full of people.
 * The Patient ID is masked through `shared/phi` for every reader. The name
 * is masked too, except for reception, whose desk checks people in and calls
 * them (ADR-054 §15).
 */

import { Injectable } from '@nestjs/common';

import { AppException } from '../../../common/errors/app.exception';
import { type IfMatch, resolveIfMatch, staleOrPrecondition } from '../../../common/http/optimistic-concurrency';
import { WaitingStatus } from '../../../generated/prisma/enums';
import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { type AuditMetadata, MandatoryAuditWriter } from '../../../shared/audit';
import { AdminScopeService, HospitalOperationalAccess, TenantContextResolver } from '../../../shared/authz';
import { isUniqueViolation, runAsSystem } from '../../../shared/database';
import { maskMrn, maskName } from '../../../shared/phi';
import {
  HOLIDAY_KIND_FROM_WIRE,
  HOLIDAY_KIND_TO_WIRE,
  QUEUE_PRIORITY_TO_WIRE,
  SHIFT_KIND_FROM_WIRE,
  SHIFT_KIND_TO_WIRE,
  TEMPLATE_KIND_FROM_WIRE,
  TEMPLATE_KIND_TO_WIRE,
  WAITING_STATUS_TO_WIRE,
  WEEKDAY_FROM_WIRE,
  WEEKDAY_TO_WIRE,
} from '../dto/administration-enums';
import type {
  AnnouncementBody,
  AnnouncementPatchBody,
  HolidayBody,
  OperationalListQuery,
  PolicyBody,
  PolicyPatchBody,
  ShiftBody,
  TemplateBody,
  TemplatePatchBody,
  WorkingWeekBody,
} from '../dto/administration.schema';
import {
  OperationsRepository,
  type AuditWithin,
  type QueueRow,
  type WaitingRow,
} from '../repositories/operations.repository';
import type { ClinicWorkingDay } from '../../../generated/prisma/client';

/** `waiting → called → in-room`. Terminal at `in-room`. */
const NEXT: Partial<Record<WaitingStatus, WaitingStatus>> = {
  WAITING: WaitingStatus.CALLED,
  CALLED: WaitingStatus.IN_ROOM,
};

function timeOfDay(value: string): Date {
  const [hours, minutes] = value.split(':');

  return new Date(Date.UTC(1970, 0, 1, Number(hours), Number(minutes), 0));
}

function toTimeString(value: Date): string {
  return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
}

function toWeekView(rows: readonly ClinicWorkingDay[]) {
  return rows.map((row) => ({
    day: WEEKDAY_TO_WIRE[row.day],
    open: row.open,
    startTime: toTimeString(row.startTime),
    endTime: toTimeString(row.endTime),
    breakLabel: row.breakLabel,
  }));
}

/** The documented shape (`id`, `staffId`, `kind`, `days`), as before #261: the hospital is never echoed. */
function toShiftView(row: { id: string; staffId: string; kind: keyof typeof SHIFT_KIND_TO_WIRE; days: boolean[] }) {
  return { id: row.id, staffId: row.staffId, kind: SHIFT_KIND_TO_WIRE[row.kind], days: row.days };
}

function minutesSince(at: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - at.getTime()) / 60_000));
}

@Injectable()
export class OperationsService {
  constructor(
    private readonly operations: OperationsRepository,
    private readonly tenants: TenantContextResolver,
    private readonly access: HospitalOperationalAccess,
    private readonly scopes: AdminScopeService,
    private readonly audit: MandatoryAuditWriter,
  ) {}

  /**
   * The operator's hospital (F-01, OD-07): a Hospital Admin's assignment or
   * a receptionist's affiliation. The queue and the waiting room are a
   * hospital's own; a caller without one is refused.
   */
  private async hospitalOf(user: AuthenticatedUser): Promise<string> {
    const tenant = await runAsSystem(() => this.tenants.resolve(user));
    if (tenant?.scope === 'hospital' && tenant.hospitalId !== undefined) return tenant.hospitalId;
    throw AppException.forbidden('The queue and waiting room are a hospital function', 'hospital_scope_required');
  }

  /* ── M23.3 — schedule ──────────────────────────────────────── */

  /*
   * #261 (D-02, ADR-061 §10): the working week is a hospital's own schedule.
   *
   * | Caller | GET | PUT |
   * | --- | --- | --- |
   * | Hospital Admin of H | H's week, else the platform-wide default | H's week |
   * | Platform Admin | the default; `?hospitalId=` H's week (audited) | the default |
   * | anyone else | 403 | 403 |
   *
   * The hospital always comes from the caller's server-side assignment, never
   * from the request. The platform-wide default is the hospital-less rows
   * (never assigned to a hospital, #17): a hospital that has not saved its own
   * week reads the default, and its first save creates its own seven rows.
   */

  async workingDays(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const scope = await this.scopes.scopeOf(actor);
    if (scope.kind === 'none') throw AppException.forbidden();
    // The platform-wide default is not a hospital's data: no cross-hospital read to audit.
    if (scope.kind === 'platform' && query.hospitalId === undefined) {
      return toWeekView(await this.operations.workingDays(null));
    }

    const filter = await this.access.readFilter(actor, query.hospitalId, 'clinic_working_day');
    if (filter.kind === 'empty' || filter.hospitalId === null) return [];

    return this.effectiveWeek(filter.hospitalId);
  }

  async replaceWorkingWeek(actor: AuthenticatedUser, body: WorkingWeekBody) {
    const scope = await this.scopes.scopeOf(actor);
    // A Platform Admin keeps the platform-wide default; every other write is
    // the caller's own hospital's (403 without one).
    const hospitalId = scope.kind === 'platform' ? null : await this.access.writeHospital(actor);

    try {
      await this.operations.replaceWorkingWeek(
        hospitalId,
        body.map((row) => ({
          day: WEEKDAY_FROM_WIRE[row.day]!,
          open: row.open,
          startTime: timeOfDay(row.startTime),
          endTime: timeOfDay(row.endTime),
          breakLabel: row.breakLabel,
        })),
      );
    } catch (error) {
      // Two first saves of the same week at once: one creates the rows, the
      // other meets the unique key. The request was well-formed; reload.
      if (isUniqueViolation(error)) {
        throw AppException.conflict('The working week was changed by someone else. Reload and try again.');
      }
      throw error;
    }

    return hospitalId === null
      ? toWeekView(await this.operations.workingDays(null))
      : this.effectiveWeek(hospitalId);
  }

  /** A hospital's own week, or the platform-wide default while it has none. */
  private async effectiveWeek(hospitalId: string) {
    const own = await this.operations.workingDays(hospitalId);

    return toWeekView(own.length > 0 ? own : await this.operations.workingDays(null));
  }

  /*
   * #261 (D-02; owner decisions 2026-12-20, ADR-062 §8): a holiday is a
   * hospital's own row, the same access pattern as announcements and policies
   * (`HospitalOperationalAccess`). A Hospital Admin lists and writes its own
   * hospital's; a Platform Admin lists every hospital's (audited, optionally
   * narrowed by `?hospitalId=`) and never writes. Legacy holidays (no
   * hospital) appear only in a Platform Admin's unfiltered list: they are not
   * assigned to any hospital without verified ownership evidence (#17), and
   * nothing here edits or removes them. Another hospital's row, and a legacy
   * row, answer a Hospital Admin's delete exactly as an unknown id does.
   */

  async holidays(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const filter = await this.access.readFilter(actor, query.hospitalId, 'holiday');
    if (filter.kind === 'empty') return [];

    return (await this.operations.holidays(filter.hospitalId)).map((row) => ({
      id: row.id,
      name: row.name,
      date: row.date.toISOString().slice(0, 10),
      kind: HOLIDAY_KIND_TO_WIRE[row.kind],
      recurring: row.recurring,
    }));
  }

  /**
   * A hospital's holidays are unique on `(hospital_id, name, date)`
   * (`holidays_hospital_name_date_key`, #375): two hospitals may each record
   * the same holiday, but one hospital cannot record it twice.
   *
   * Caught rather than pre-checked: a pre-check cannot see an
   * uncommitted row, so under two administrators saving the same public
   * holiday at once only the constraint is telling the truth. The
   * violation becomes a **409** — the request is well-formed and the
   * world refuses it.
   *
   * Note that a *soft-deleted* holiday still occupies the index, so
   * re-adding one that was removed answers 409 rather than silently
   * creating a second row the unique index would then hide.
   */
  async createHoliday(actor: AuthenticatedUser, body: HolidayBody) {
    const hospitalId = await this.access.writeHospital(actor);
    let row;

    try {
      row = await this.operations.createHoliday({
        hospitalId,
        name: body.name,
        date: new Date(`${body.date}T00:00:00Z`),
        kind: HOLIDAY_KIND_FROM_WIRE[body.kind]!,
        recurring: body.recurring,
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw AppException.conflict(`A holiday named "${body.name}" already exists on that date.`);
      }

      throw error;
    }

    return {
      id: row.id,
      name: row.name,
      date: row.date.toISOString().slice(0, 10),
      kind: HOLIDAY_KIND_TO_WIRE[row.kind],
      recurring: row.recurring,
    };
  }

  async deleteHoliday(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.access.writeHospital(actor);

    if ((await this.operations.deleteHoliday(id, hospitalId)) === 0) {
      throw AppException.notFound('Holiday not found');
    }
  }

  /*
   * #261 (D-02): a shift is a hospital's own rota row, the same access
   * pattern as rooms and resources (`HospitalOperationalAccess`). A Hospital
   * Admin lists and writes its own hospital's; a Platform Admin lists every
   * hospital's (audited, optionally narrowed by `?hospitalId=`) and never
   * writes. Another hospital's row, and a legacy row with no hospital, are
   * answered exactly as an unknown id is.
   */

  async shifts(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const filter = await this.access.readFilter(actor, query.hospitalId, 'staff_shift_assignment');
    if (filter.kind === 'empty') return [];

    return (await this.operations.shifts(filter.hospitalId)).map(toShiftView);
  }

  /**
   * The staff member must be affiliated with the caller's hospital now (D-02:
   * identity is platform-level, the hospital link is the affiliation). An
   * unknown staff member, one affiliated elsewhere and one whose affiliation
   * here ended are refused alike, before anything is written. The row
   * records the hospital and the affiliation it was made under.
   *
   * `staff_shift_assignments_hospital_unique` allows one shift of each kind
   * per staff member and hospital; a soft-deleted row still holds its key
   * (an owner question, see 20261212100000), so a duplicate is a 409.
   */
  async createShift(actor: AuthenticatedUser, body: ShiftBody) {
    const hospitalId = await this.access.writeHospital(actor);
    const affiliationId = await this.operations.activeAffiliation(body.staffId, hospitalId);
    if (affiliationId === null) {
      throw AppException.validation({ staffId: ['No such staff member'] }, 'No such staff member');
    }

    try {
      return toShiftView(
        await this.operations.createShift({
          hospitalId,
          hospitalStaffAffiliationId: affiliationId,
          staffId: body.staffId,
          kind: SHIFT_KIND_FROM_WIRE[body.kind]!,
          days: body.days,
        }),
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw AppException.conflict(`This staff member already has a ${body.kind} shift at this hospital.`);
      }
      throw error;
    }
  }

  async deleteShift(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.access.writeHospital(actor);

    if ((await this.operations.deleteShift(id, hospitalId)) === 0) {
      throw AppException.notFound('Shift assignment not found');
    }
  }

  /* ── M23.4 — queue and waiting room ────────────────────────── */

  async queue(user: AuthenticatedUser, now: Date = new Date()) {
    return (await this.operations.queue(await this.hospitalOf(user))).map((row) => toQueueView(row, now, user.role));
  }

  /**
   * `POST …/{id}/advance` — the queue's own step.
   *
   * Advancing means the patient has been taken through: the entry
   * leaves the queue. It is a soft delete rather than a status change
   * because `queue_entries` has no status column — the queue *is* the
   * set of people still waiting.
   */
  async advance(user: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.hospitalOf(user);
    const advanced = await this.operations.removeFromQueue(
      id,
      hospitalId,
      this.recordMove(user, 'hospital.queue_entry_advanced', hospitalId, 'queue_entry', id),
    );

    // Also the answer when someone else took the entry a moment earlier.
    if (advanced === 0) throw AppException.notFound('Queue entry not found');
  }

  /**
   * The room must be one of the operator's own hospital (D-02, #56). The
   * entry is checked first, so another hospital's entry stays a 404 whatever
   * the room; then another hospital's room, a legacy room with no hospital
   * and an unknown room id are refused alike with 422 `roomId`, and nothing
   * is written. (An unknown room used to reach the foreign key and answer
   * 500.)
   */
  async assignRoom(user: AuthenticatedUser, id: string, roomId: string, now: Date = new Date()) {
    const hospitalId = await this.hospitalOf(user);

    if ((await this.operations.queueEntry(id, hospitalId)) === null) {
      throw AppException.notFound('Queue entry not found');
    }
    if (!(await this.operations.roomInHospital(roomId, hospitalId))) {
      throw AppException.validation({ roomId: ['No such room'] }, 'No such room');
    }

    const row = await this.operations.assignRoom(id, roomId, hospitalId, async (tx, previousRoomId) => {
      // The room the entry already had is not a change.
      if (previousRoomId === roomId) return;
      await this.recordMove(user, 'hospital.queue_entry_room_assigned', hospitalId, 'queue_entry', id, {
        previous: previousRoomId,
        next: roomId,
      })(tx);
    });

    if (row === null) throw AppException.notFound('Queue entry not found');

    return toQueueView(row, now, user.role);
  }

  async removeFromQueue(user: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.hospitalOf(user);
    const removed = await this.operations.removeFromQueue(
      id,
      hospitalId,
      this.recordMove(user, 'hospital.queue_entry_removed', hospitalId, 'queue_entry', id),
    );

    if (removed === 0) throw AppException.notFound('Queue entry not found');
  }

  async waitingRoom(user: AuthenticatedUser, now: Date = new Date()) {
    return (await this.operations.waitingRoom(await this.hospitalOf(user))).map((row) => toWaitingView(row, now, user.role));
  }

  /** `call` moves `waiting → called`; `seat` moves `called → in-room`. */
  async moveWaiting(user: AuthenticatedUser, id: string, action: 'call' | 'seat', now: Date = new Date()) {
    const hospitalId = await this.hospitalOf(user);
    const entry = await this.operations.waitingEntry(id, hospitalId);

    if (entry === null) throw AppException.notFound('Waiting-room entry not found');

    const expected = action === 'call' ? WaitingStatus.WAITING : WaitingStatus.CALLED;
    const target = NEXT[expected]!;

    if (entry.status !== expected) {
      // The illegal transition M23.4 names — `in-room → called` is the
      // example, and every other backwards or skipping move lands here.
      throw AppException.conflict(
        `A patient who is ${WAITING_STATUS_TO_WIRE[entry.status]} cannot be ${action === 'call' ? 'called' : 'seated'}.`,
        'invalid_status_transition',
      );
    }

    const moved = await this.operations.transitionWaiting(
      id,
      expected,
      target,
      hospitalId,
      this.recordMove(
        user,
        action === 'call' ? 'hospital.waiting_room_entry_called' : 'hospital.waiting_room_entry_seated',
        hospitalId,
        'waiting_room_entry',
        id,
        { previous: WAITING_STATUS_TO_WIRE[expected], next: WAITING_STATUS_TO_WIRE[target] },
      ),
    );

    // Zero means another operator moved the row between the read and the
    // write: the same 409, reached by the compare-and-set rather than by
    // the check above.
    if (moved === 0) {
      throw AppException.conflict(
        'This patient was moved by someone else. Reload the waiting room.',
        'invalid_status_transition',
      );
    }

    const updated = await this.operations.waitingEntry(id, hospitalId);

    return toWaitingView(updated ?? entry, now, user.role);
  }

  /**
   * The ledger row of a queue or waiting-room change, written on the change's
   * own transaction by the throwing writer: neither commits without the
   * other, and a failed audit write answers 503 with nothing changed. The
   * actor is the authenticated session's. Ids, statuses and rooms only, never
   * the patient's name or MRN.
   */
  private recordMove(
    actor: AuthenticatedUser,
    action: string,
    hospitalId: string,
    entityType: 'queue_entry' | 'waiting_room_entry',
    entityId: string,
    metadata: AuditMetadata = {},
  ): AuditWithin {
    return (tx) =>
      this.audit.recordIn(tx, {
        action,
        actor: { userId: actor.id, role: actor.role, sessionId: actor.sessionId },
        entityType,
        entityId,
        hospitalId,
        metadata,
      });
  }

  /* ── M23.5 — announcements, policies, templates ────────────── */

  /*
   * #261, D-261-01 (ADR-062): announcements are hospital-owned, with the D-02
   * access pattern of rooms and resources (`HospitalOperationalAccess`). A
   * Hospital Admin lists and writes its own hospital's, the hospital taken
   * from its server-side assignment; a Platform Admin lists every hospital's
   * (audited, narrowed by `?hospitalId=`) and never writes. Another
   * hospital's announcement, and a legacy one with no hospital, are answered
   * exactly as an unknown id is. The lifecycle — expiry, archive, pin,
   * priority, soft delete — is unchanged.
   */

  async announcements(
    actor: AuthenticatedUser,
    includeExpired: boolean,
    query: OperationalListQuery = {},
    now: Date = new Date(),
  ) {
    const filter = await this.access.readFilter(actor, query.hospitalId, 'announcement');
    if (filter.kind === 'empty') return [];

    return (await this.operations.announcements(filter.hospitalId, includeExpired, now)).map(toAnnouncementView);
  }

  async createAnnouncement(actor: AuthenticatedUser, body: AnnouncementBody) {
    const hospitalId = await this.access.writeHospital(actor);

    return toAnnouncementView(
      await this.operations.createAnnouncement({
        hospitalId,
        title: body.title,
        body: body.body,
        authorId: actor.id,
        priority: body.priority.toUpperCase() as never,
        pinned: body.pinned,
        ...(body.expiresAt === null ? {} : { expiresAt: new Date(body.expiresAt) }),
      }),
    );
  }

  /**
   * The write is conditional on the row read here, so of two concurrent edits
   * the one overtaken answers 409 `stale_write` and writes nothing. An edit
   * prepared from an older copy and sent later is noticed only when the client
   * says which copy: with an `If-Match` (ADR-055, optional), either is 412.
   */
  async updateAnnouncement(
    actor: AuthenticatedUser,
    id: string,
    body: AnnouncementPatchBody,
    precondition?: IfMatch,
  ) {
    const hospitalId = await this.access.writeHospital(actor);
    const seen = await this.operations.announcementById(id, hospitalId);

    if (seen === null) throw AppException.notFound('Announcement not found');
    // The write compares the row read here, so what passes is what is edited.
    resolveIfMatch(precondition, seen.updatedAt, 'announcement.update');

    const row = await this.operations.updateAnnouncement(seen, hospitalId, {
      ...(body.title === undefined ? {} : { title: body.title }),
      ...(body.body === undefined ? {} : { body: body.body }),
      ...(body.priority === undefined ? {} : { priority: body.priority.toUpperCase() as never }),
      ...(body.pinned === undefined ? {} : { pinned: body.pinned }),
      ...(body.archived === undefined ? {} : { archived: body.archived }),
      ...(body.expiresAt === undefined
        ? {}
        : { expiresAt: body.expiresAt === null ? null : new Date(body.expiresAt) }),
    });

    if (row === null) {
      // Nothing was written: deleted meanwhile (404) or edited meanwhile (409, 412 with `If-Match`).
      const current = await this.operations.announcementById(id, hospitalId);
      if (current === null) throw AppException.notFound('Announcement not found');
      throw staleOrPrecondition(precondition, () => overtakenEdit('announcement'), current.updatedAt);
    }

    return toAnnouncementView(row);
  }

  async deleteAnnouncement(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.access.writeHospital(actor);

    if ((await this.operations.deleteAnnouncement(id, hospitalId)) === 0) {
      throw AppException.notFound('Announcement not found');
    }
  }

  /*
   * #261, D-261-02 (ADR-062): policies are hospital-owned, with the same D-02
   * access pattern as announcements. A Hospital Admin lists, publishes,
   * revises and retires its own hospital's policies; a Platform Admin lists
   * every hospital's (audited, narrowed by `?hospitalId=`) and never writes.
   * Another hospital's policy, and a legacy one with no hospital, are answered
   * exactly as an unknown id is. The lifecycle below — version 1 on publish,
   * a server-side version bump and `updatedAt` on each revision, a soft
   * delete on retire — is unchanged. (title, version) is unique per hospital
   * (owner-approved, ADR-062 Q-1).
   */

  async policies(actor: AuthenticatedUser, query: OperationalListQuery = {}) {
    const filter = await this.access.readFilter(actor, query.hospitalId, 'policy');
    if (filter.kind === 'empty') return [];

    return (await this.operations.policies(filter.hospitalId)).map(toPolicyView);
  }

  /*
   * A hospital's policies are unique on `(hospital_id, title, version)`
   * (`policies_hospital_title_version_key`, #377). A duplicate is a
   * well-formed request the data refuses, so it answers **409**, not 500
   * (owner decision 2026-12-20, ADR-062 §8). Caught rather than pre-checked,
   * as for holidays: only the constraint sees a concurrent write.
   */
  async createPolicy(actor: AuthenticatedUser, body: PolicyBody) {
    const hospitalId = await this.access.writeHospital(actor);

    try {
      return toPolicyView(
        await this.operations.createPolicy({
          hospitalId,
          title: body.title,
          category: body.category,
          summary: body.summary,
          // Every policy starts at 1; the client cannot choose, so a
          // policy cannot be published already claiming to be at v7.
          version: '1',
        }),
      );
    } catch (error) {
      throw duplicatePolicyOr(error, body.title);
    }
  }

  /**
   * M23.5's verify step: editing a policy increments its version and
   * stamps `updatedAt` **server-side**.
   *
   * `updated_at` is `@updatedAt`, so Prisma stamps it on every write and
   * no client value can reach it. The version is bumped here from the
   * stored one rather than taken from the request — a client that could
   * set it could also freeze it, and a policy whose version never moved
   * would be indistinguishable from one nobody had edited.
   *
   * The write is conditional on the version read here, so two concurrent
   * revisions never both apply: the one that loses answers 409 `stale_write`
   * and writes nothing. `If-Match` works as for {@link updateAnnouncement}.
   */
  async updatePolicy(actor: AuthenticatedUser, id: string, body: PolicyPatchBody, precondition?: IfMatch) {
    const hospitalId = await this.access.writeHospital(actor);
    const existing = await this.operations.policyById(id, hospitalId);

    if (existing === null) throw AppException.notFound('Policy not found');
    resolveIfMatch(precondition, existing.updatedAt, 'policy.update');

    const next = Number.parseInt(existing.version, 10);
    let row;

    try {
      row = await this.operations.updatePolicy(existing, hospitalId, {
        ...(body.title === undefined ? {} : { title: body.title }),
        ...(body.category === undefined ? {} : { category: body.category }),
        ...(body.summary === undefined ? {} : { summary: body.summary }),
        // A non-numeric stored version restarts at 1 rather than becoming
        // `NaN`: the column is a varchar and a hand-edited value must not
        // be able to poison every later edit.
        version: String(Number.isFinite(next) ? next + 1 : 1),
      });
    } catch (error) {
      throw duplicatePolicyOr(error, body.title ?? existing.title);
    }

    if (row === null) {
      // Nothing was written: retired meanwhile (404) or revised meanwhile (409, 412 with `If-Match`).
      const current = await this.operations.policyById(id, hospitalId);
      if (current === null) throw AppException.notFound('Policy not found');
      throw staleOrPrecondition(precondition, stalePolicy, current.updatedAt);
    }

    return toPolicyView(row);
  }

  async deletePolicy(actor: AuthenticatedUser, id: string): Promise<void> {
    const hospitalId = await this.access.writeHospital(actor);

    if ((await this.operations.deletePolicy(id, hospitalId)) === 0) {
      throw AppException.notFound('Policy not found');
    }
  }

  async templates() {
    return (await this.operations.templates()).map(toTemplateView);
  }

  async createTemplate(body: TemplateBody) {
    return toTemplateView(
      await this.operations.createTemplate({
        name: body.name,
        kind: TEMPLATE_KIND_FROM_WIRE[body.kind]!,
        ...(body.description === undefined ? {} : { description: body.description }),
      }),
    );
  }

  /** Conditional on the row read here, and on `If-Match`, as {@link updateAnnouncement} is. */
  async updateTemplate(id: string, body: TemplatePatchBody, precondition?: IfMatch) {
    const seen = await this.operations.templateById(id);

    if (seen === null) throw AppException.notFound('Template not found');
    resolveIfMatch(precondition, seen.updatedAt, 'template.update');

    const row = await this.operations.updateTemplate(seen, {
      ...(body.name === undefined ? {} : { name: body.name }),
      ...(body.kind === undefined ? {} : { kind: TEMPLATE_KIND_FROM_WIRE[body.kind]! }),
      ...(body.description === undefined ? {} : { description: body.description }),
      ...(body.archived === undefined ? {} : { archived: body.archived }),
      // `usageCount` is absent from the patch shape, so no request can
      // reach it — the server counts uses, a client cannot claim them.
    });

    if (row === null) {
      const current = await this.operations.templateById(id);
      if (current === null) throw AppException.notFound('Template not found');
      throw staleOrPrecondition(precondition, () => overtakenEdit('template'), current.updatedAt);
    }

    return toTemplateView(row);
  }

  async deleteTemplate(id: string): Promise<void> {
    if ((await this.operations.deleteTemplate(id)) === 0) {
      throw AppException.notFound('Template not found');
    }
  }

  /* ── M23.7 — the thin audit feed ───────────────────────────── */

  /** Platform Admins only. The read is recorded before the rows are handed out, or it is a 503. */
  async recentAuditEvents(actor: AuthenticatedUser, limit: number) {
    const rows = await this.operations.recentAuditEvents(limit);
    await this.audit.record({
      action: 'audit_ledger.read',
      actor: { userId: actor.id, role: actor.role, sessionId: actor.sessionId },
      entityType: 'audit_ledger',
      entityId: 'recent',
      hospitalId: null,
      metadata: { limit, count: rows.length },
    });

    return rows.map((row) => ({
      id: row.id,
      at: row.occurredAt.toISOString(),
      actorId: row.actorId,
      actorRole: row.actorRole,
      category: String(row.category).toLowerCase(),
      eventType: row.eventType,
      severity: String(row.severity).toLowerCase(),
      summary: row.summary,
      target: row.target,
    }));
  }
}

/**
 * The name on a queue or waiting-room row. Reception reads it, because the
 * desk checks people in and calls them; every other reader gets it masked and
 * works by the ticket and the masked Patient ID (ADR-054 §15).
 */
function nameFor(role: string, patientName: string): string {
  return role === 'reception' ? patientName : maskName(patientName);
}

function toQueueView(row: QueueRow, now: Date, role: string) {
  const waitingMinutes = minutesSince(row.enqueuedAt, now);

  return {
    id: row.id,
    ticket: row.ticket,
    // Masked by default (M23.4, M7.3).
    patientMrn: row.patient === null ? null : maskMrn(row.patient.publicId),
    patientName: nameFor(role, row.patientName),
    // ADR-054: the visit reason is withheld from every queue reader
    // (reception, hospital admin). The key stays, empty, so a client that
    // still renders it shows a blank rather than failing.
    reason: '',
    priority: QUEUE_PRIORITY_TO_WIRE[row.priority],
    enqueuedAt: row.enqueuedAt.toISOString(),
    // Derived from timestamps, never stored.
    waitingMinutes,
    estimatedMinutes: row.estimatedMinutes,
    roomId: row.roomId,
    // Derived too: waiting longer than the estimate is what "delayed"
    // means, and reading the stored column would let it disagree with
    // the clock the same response is rendering.
    delayed: waitingMinutes > row.estimatedMinutes,
  };
}

function toWaitingView(row: WaitingRow, now: Date, role: string) {
  return {
    id: row.id,
    patientMrn: row.patient === null ? null : maskMrn(row.patient.publicId),
    patientName: nameFor(role, row.patientName),
    appointmentId: row.appointmentId,
    appointmentTime: row.appointmentTime?.toISOString() ?? null,
    checkedInAt: row.checkedInAt.toISOString(),
    waitingMinutes: minutesSince(row.checkedInAt, now),
    area: row.area,
    status: WAITING_STATUS_TO_WIRE[row.status],
  };
}

function overtakenEdit(what: 'announcement' | 'template'): AppException {
  return AppException.conflict(
    `The ${what} changed while this request was in flight; reload and try again`,
    'stale_write',
  );
}

function toAnnouncementView(row: {
  id: string;
  title: string;
  body: string;
  priority: string;
  pinned: boolean;
  archived: boolean;
  createdAt: Date;
  updatedAt: Date;
  expiresAt: Date | null;
}) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    priority: String(row.priority).toLowerCase(),
    pinned: row.pinned,
    archived: row.archived,
    createdAt: row.createdAt.toISOString(),
    // The version an `If-Match` names (ADR-055).
    updatedAt: row.updatedAt.toISOString(),
    expiresAt: row.expiresAt?.toISOString() ?? null,
  };
}

function toPolicyView(row: {
  id: string;
  title: string;
  category: string;
  summary: string;
  version: string;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    title: row.title,
    category: row.category,
    summary: row.summary,
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
  };
}

function stalePolicy(): AppException {
  return AppException.conflict(
    'The policy changed while this request was in flight; reload and try again',
    'stale_write',
  );
}

/** A unique violation on a policy write becomes 409; anything else is rethrown unchanged. */
function duplicatePolicyOr(error: unknown, title: string): unknown {
  return isUniqueViolation(error)
    ? AppException.conflict(`A policy titled "${title}" already exists at that version in this hospital.`)
    : error;
}

function toTemplateView(row: {
  id: string;
  name: string;
  kind: keyof typeof TEMPLATE_KIND_TO_WIRE;
  description: string | null;
  usageCount: number;
  archived: boolean;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    name: row.name,
    kind: TEMPLATE_KIND_TO_WIRE[row.kind],
    description: row.description,
    usageCount: row.usageCount,
    archived: row.archived,
    // The version an `If-Match` names (ADR-055).
    updatedAt: row.updatedAt.toISOString(),
  };
}
