/**
 * Doctor-published slots (DR-10, OD-08 — `API_CONTRACT_CHANGES.md` §6;
 * audit SLT-01, SLT-02).
 *
 * ## The doctor side: the hospital is derived, never sent
 *
 * A slot belongs to the doctor's one active employment at an ACTIVE
 * hospital in clinical standing (`PatientScopeService.clinicalEmployment`,
 * the same standing every clinical route uses). The body carries a time
 * and a duration only; there is no hospital picker (contract §0 rule 2).
 *
 * Publishing refuses — under the doctor's schedule lock (BE-1), so a
 * concurrent booking or publish cannot slip between check and insert —
 * a slot that is not in the future, that is more than 90 hospital days ahead
 * (`beyond_publishing_horizon`), that falls outside the doctor's
 * working hours or in a break (D5, `outside_working_hours`: the grid of the
 * doctor's CURRENT employment, evaluated in the HOSPITAL's timezone), that
 * crosses the hospital's local midnight (`past_midnight`), that overlaps the
 * doctor's time off or a live appointment (ADR-005 §4 rules 3–4, buffer
 * included), or that overlaps one of the doctor's own live published slots.
 * The requested time is never adjusted.
 *
 * A doctor with no working-hours rows has no working window, so every slot
 * is refused `outside_working_hours` — the same answer staff booking gives
 * for an empty grid. Overnight shifts are not representable: the
 * `doctor_availability_end_after_start` CHECK forbids a window that ends
 * before it starts, and a slot cannot cross local midnight.
 *
 * Capacity is always 1 (OD-08): a slot is a single appointment-sized
 * interval; the database's partial unique index on
 * `appointments.published_slot_id` holds it.
 *
 * Patients list and book these slots through `PatientBookingService`
 * (ADR-049), which never exposes the working-hours grid (AST-C6).
 */

import { HttpStatus, Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../../../common/auth/authenticated-user';
import { AppException } from '../../../common/errors/app.exception';
import { MandatoryAuditWriter } from '../../../shared/audit';
import { PatientScopeService, principalOf } from '../../../shared/authz';
import { commitIdempotencyWithin } from '../../../shared/idempotency';
import {
  PUBLISHING_HORIZON_DAYS,
  type PublishedSlotListQuery,
  type PublishedSlotStatus,
  type PublishSlotsInput,
} from '../dto/published-slot.schema';
import { AppointmentRepository } from '../repositories/appointment.repository';
import {
  PublishedSlotRepository,
  type OwnSlotRow,
} from '../repositories/published-slot.repository';

import { addCivilDays } from './civil-day';
import { civilDate } from './clinic-calendar';
import { HospitalTimezoneResolver } from './hospital-timezone';
import { mentionsConstraint } from './booking-errors';
import { SlotConflictChecker } from './slot-conflict.checker';
import type { ConflictRule } from './slot-conflict';

/**
 * Why a publish was refused with 409, as a stable machine value.
 *
 * Carried on the 409 as `fieldErrors.reason[0]` (the envelope has no other
 * extension point), next to `fieldErrors.slotIndex[0]`: the 0-based index of
 * the offending slot in the request array (`0` for a single-object body).
 * The English `detail` and `code: slot_conflict` are unchanged.
 */
export const PUBLISH_CONFLICT_REASONS = [
  'past_midnight',
  /**
   * D5: the slot is not inside one of the doctor's working windows on that
   * weekday in the hospital's zone, or it overlaps a break. A doctor with
   * no working-hours rows at all has no working window, so every slot is.
   */
  'outside_working_hours',
  'time_off',
  'overlaps_appointment',
  'overlaps_slot',
  'overlaps_in_batch',
  'employment_ended',
] as const;

export type PublishConflictReason = (typeof PUBLISH_CONFLICT_REASONS)[number];

export interface PublishedSlotView {
  readonly id: string;
  readonly startsAt: string;
  readonly durationMin: number;
  readonly status: PublishedSlotStatus;
  /** The doctor's own appointment reference when booked; never the patient. */
  readonly appointmentId: string | null;
  readonly createdAt: string;
  readonly withdrawnAt: string | null;
}

export interface PublishedSlotPage {
  readonly items: readonly PublishedSlotView[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

@Injectable()
export class PublishedSlotService {
  constructor(
    private readonly slots: PublishedSlotRepository,
    private readonly appointments: AppointmentRepository,
    private readonly conflicts: SlotConflictChecker,
    private readonly scope: PatientScopeService,
    private readonly zones: HospitalTimezoneResolver,
    private readonly audit: MandatoryAuditWriter,
  ) {}

  /** `POST /me/published-slots` — all or nothing. */
  async publish(user: AuthenticatedUser, input: PublishSlotsInput): Promise<PublishedSlotView[]> {
    const employment = await this.requireEmployment(user);
    const now = new Date();

    const fieldErrors: Record<string, string[]> = {};
    input.forEach((slot, index) => {
      if (slot.startsAt.getTime() <= now.getTime()) {
        fieldErrors[input.length === 1 ? 'startsAt' : `${String(index)}.startsAt`] = [
          'A slot must start in the future',
        ];
      }
    });
    if (Object.keys(fieldErrors).length > 0) {
      throw AppException.validation(fieldErrors, 'A slot must start in the future');
    }

    // D8: the hospital's own zone decides the weekday, the clock time and
    // the midnight limit — not the platform's, not the server's.
    const { timeZone } = await this.zones.forHospital(employment.hospitalId);
    assertWithinHorizon(input, timeZone, now);

    const created = await this.conflicts
      .underScheduleLock([employment.doctorId], async (tx) => {
        // D5: the grid of the CURRENT employment only.
        const scheduling = await this.appointments.schedulingFor(employment.doctorId, tx, {
          employmentId: employment.doctorEmploymentId,
        });
        const bufferMin = scheduling?.bufferMin ?? 0;

        assertNoOverlapWithinBatch(input, bufferMin);

        for (const [index, slot] of input.entries()) {
          const label = input.length === 1 ? '' : `Slot ${String(index + 1)}: `;
          const candidate = { startsAt: slot.startsAt, durationMin: slot.durationMin };

          const conflict = await this.conflicts.findBookability({
            doctorId: employment.doctorId,
            bufferMin,
            timeZone,
            candidate,
            windows: scheduling?.availability ?? [],
            tx,
          });
          if (conflict !== null) {
            if (conflict.rule === 'duration') {
              throw AppException.validation({ durationMin: [conflict.detail] }, conflict.detail);
            }
            throw publishConflict(
              `${label}${conflict.detail}`,
              reasonOfRule(conflict.rule),
              index,
            );
          }

          const own = await this.slots.ownSlotsOverlapping(
            {
              doctorId: employment.doctorId,
              hospitalId: employment.hospitalId,
              from: slot.startsAt,
              to: new Date(slot.startsAt.getTime() + slot.durationMin * 60_000),
              bufferMin,
            },
            tx,
          );
          if (own.length > 0) {
            throw publishConflict(
              `${label}The slot overlaps one of your published slots`,
              'overlaps_slot',
              index,
            );
          }
        }

        const inserted = await this.slots.insertSlots(
          {
            hospitalId: employment.hospitalId,
            doctorEmploymentId: employment.doctorEmploymentId,
            slots: input,
          },
          tx,
        );

        // The events commit with the slots, or nothing does (#72).
        for (const row of inserted) {
          await this.audit.recordIn(tx, {
            action: 'published_slot.publish',
            actor: { userId: user.id, role: user.role },
            entityType: 'published_slot',
            entityId: row.id,
            hospitalId: employment.hospitalId,
            metadata: { startsAt: row.startsAt.toISOString(), durationMin: row.durationMinutes },
          });
        }

        // D-06: the Idempotency-Key result commits with the slots, so a
        // retry after the commit replays rather than publishing twice.
        await commitIdempotencyWithin(
          tx,
          inserted.map((row) => toView(row, now)),
        );

        return inserted;
      })
      .catch((error: unknown) => {
        // `published_slots_active_employment_trg`: the employment ended
        // between the standing check and the insert.
        throw translatePublishError(error);
      });

    return created.map((row) => toView(row, now));
  }

  /** `DELETE /me/published-slots/:id` — withdraw an unbooked slot of one's own. */
  async withdraw(user: AuthenticatedUser, slotId: string): Promise<PublishedSlotView> {
    const employment = await this.requireEmployment(user);
    const now = new Date();

    const row = await this.conflicts.underScheduleLock(
      [employment.doctorId],
      async (tx) => {
        const locked = await this.slots.lockOwnSlot(
          { slotId, doctorId: employment.doctorId, hospitalId: employment.hospitalId },
          tx,
        );
        if (locked === null) throw slotNotFound();

        const booking = await this.slots.liveBookingOf(locked.id, tx);
        if (booking !== null) {
          throw AppException.conflict(
            'The slot is booked; cancel or reschedule the appointment instead',
            'slot_booked',
          );
        }

        if (locked.withdrawnAt !== null) {
          // Already withdrawn: DELETE is idempotent, and the answer is the
          // slot as it stands.
          return this.slots.ownSlot(locked.id, tx);
        }

        const withdrawn = await this.slots.withdraw(locked.id, now, tx);
        await this.audit.recordIn(tx, {
          action: 'published_slot.withdraw',
          actor: { userId: user.id, role: user.role },
          entityType: 'published_slot',
          entityId: withdrawn.id,
          hospitalId: employment.hospitalId,
          metadata: { startsAt: withdrawn.startsAt.toISOString() },
        });

        return withdrawn;
      },
    );

    return toView(row, now);
  }

  /** `GET /me/published-slots` — the doctor's own slots at the active hospital. */
  async listOwn(
    user: AuthenticatedUser,
    query: PublishedSlotListQuery,
  ): Promise<PublishedSlotPage> {
    const employment = await this.scope.clinicalEmployment(principalOf(user));
    // No clinical standing: an empty list, never an unscoped one.
    if (employment === null) {
      return {
        items: [],
        page: query.page,
        pageSize: query.pageSize,
        totalItems: 0,
        totalPages: 0,
      };
    }

    const now = new Date();
    const { rows, totalItems } = await this.slots.listOwn({
      doctorId: employment.doctorId,
      hospitalId: employment.hospitalId,
      from: query.from,
      to: query.to,
      status: query.status,
      now,
      page: query.page,
      pageSize: query.pageSize,
    });

    return {
      items: rows.map((row) => toView(row, now)),
      page: query.page,
      pageSize: query.pageSize,
      totalItems,
      totalPages: Math.ceil(totalItems / query.pageSize),
    };
  }

  private async requireEmployment(user: AuthenticatedUser): Promise<{
    doctorId: string;
    doctorEmploymentId: string;
    hospitalId: string;
  }> {
    const employment = await this.scope.clinicalEmployment(principalOf(user));
    if (employment === null) {
      throw AppException.notFound('No active clinical employment for this account');
    }

    return employment;
  }
}

/**
 * ADR-061 §2 item 3 (#72): a slot may start at most `PUBLISHING_HORIZON_DAYS`
 * hospital calendar days after the hospital's today, that last day included.
 * A 422 on the slot's own field, as for a past start, with its own `code`.
 */
export function assertWithinHorizon(
  input: PublishSlotsInput,
  timeZone: string,
  now: Date,
): void {
  const lastDate = addCivilDays(civilDate(now, timeZone), PUBLISHING_HORIZON_DAYS);
  const message = `A slot can be published at most ${String(PUBLISHING_HORIZON_DAYS)} days ahead`;
  const fieldErrors: Record<string, string[]> = {};
  input.forEach((slot, index) => {
    if (civilDate(slot.startsAt, timeZone) > lastDate) {
      fieldErrors[input.length === 1 ? 'startsAt' : `${String(index)}.startsAt`] = [message];
    }
  });
  if (Object.keys(fieldErrors).length > 0) {
    throw AppException.validation(fieldErrors, message, 'beyond_publishing_horizon');
  }
}

/**
 * Two slots in one request may not overlap each other (buffer included) —
 * checked before the database, which only sees already-published slots.
 */
function assertNoOverlapWithinBatch(input: PublishSlotsInput, bufferMin: number): void {
  const bufferMs = Math.max(0, bufferMin) * 60_000;
  // Sorted with each slot's request index kept, so the 409 can name the
  // later slot of the clashing pair by its position in the request.
  const sorted = input
    .map((slot, index) => ({ slot, index }))
    .sort((a, b) => a.slot.startsAt.getTime() - b.slot.startsAt.getTime());
  for (let position = 1; position < sorted.length; position += 1) {
    const previous = sorted[position - 1]!.slot;
    const current = sorted[position]!;
    const previousEnd = previous.startsAt.getTime() + previous.durationMin * 60_000 + bufferMs;
    if (current.slot.startsAt.getTime() < previousEnd) {
      throw publishConflict(
        'Two slots in the request overlap each other',
        'overlaps_in_batch',
        current.index,
      );
    }
  }
}

/** The 409 `slot_conflict` of a publish, with its machine reason and slot index. */
function publishConflict(
  detail: string,
  reason: PublishConflictReason,
  slotIndex: number,
): AppException {
  return new AppException(HttpStatus.CONFLICT, {
    message: 'Conflict',
    code: 'slot_conflict',
    detail,
    fieldErrors: { reason: [reason], slotIndex: [String(slotIndex)] },
  });
}

function reasonOfRule(rule: ConflictRule): PublishConflictReason {
  switch (rule) {
    case 'inside-time-off':
      return 'time_off';
    case 'overlapping-appointment':
      return 'overlaps_appointment';
    case 'crosses-midnight':
      return 'past_midnight';
    case 'outside-working-hours':
    case 'inside-break':
      return 'outside_working_hours';
    case 'duration':
      // Answered as a 422 before this is asked; never a 409 reason.
      throw new Error('A duration conflict has no publish reason');
  }
}

/**
 * `published_slots_active_employment_trg`: the employment ended between the
 * standing check and the insert. Its own `code` (it was the generic
 * `conflict`) and reason, so a client can say "your employment ended" rather
 * than "try again".
 */
export function translatePublishError(error: unknown): unknown {
  if (mentionsConstraint(error, ['published_slots_active_employment_check'])) {
    return new AppException(HttpStatus.CONFLICT, {
      message: 'Conflict',
      code: 'employment_ended',
      detail: 'The slot cannot be published: you have no active employment at this hospital',
      fieldErrors: { reason: ['employment_ended'] },
    });
  }
  return error;
}

function slotNotFound(): AppException {
  return AppException.notFound('Slot not found');
}

function toView(row: OwnSlotRow, now: Date): PublishedSlotView {
  const status: PublishedSlotStatus =
    row.withdrawnAt !== null
      ? 'withdrawn'
      : row.bookedBy !== null
        ? 'booked'
        : row.startsAt.getTime() <= now.getTime()
          ? 'past'
          : 'published';

  return {
    id: row.id,
    startsAt: row.startsAt.toISOString(),
    durationMin: row.durationMinutes,
    status,
    appointmentId: row.bookedBy,
    createdAt: row.createdAt.toISOString(),
    withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
  };
}
