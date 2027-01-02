import { HttpStatus } from '@nestjs/common';

import { AppException } from '../../../common/errors/app.exception';
import { Prisma } from '../../../generated/prisma/client';
import {
  DATABASE_BUSY_RETRY_AFTER_SECONDS,
  isLockNotGranted,
  isPoolExhausted,
  isUniqueViolation,
} from '../../../shared/database';

/**
 * Recognising a named database guard in a Prisma / driver-adapter error.
 *
 * Used by slot publishing (`published_slots_active_employment_check`)
 * and by patient booking / request approval (#81, below): only the slot
 * indexes and the doctor-overlap exclusion are `409 slot_taken`.
 *
 * The constraint name reaches the application in different places
 * depending on the driver-adapter shape — `meta.target`, the adapter's
 * `cause.constraint.index`, or only the message of a trigger's `RAISE` —
 * so this walks the error and looks for the name anywhere in it, as
 * `isLastPlatformAdminViolation` does for its trigger. A name is a stable
 * identifier the migrations own; matching it is not parsing prose.
 */

export function mentionsConstraint(error: unknown, names: readonly string[]): boolean {
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number): boolean => {
    if (depth > 8 || value === null || value === undefined || seen.has(value)) return false;
    if (typeof value === 'string') return names.some((name) => value.includes(name));
    if (typeof value !== 'object') return false;
    seen.add(value);
    if (Array.isArray(value)) return value.some((item) => visit(item, depth + 1));
    const record = value as Record<string, unknown>;
    return [
      'message',
      'originalMessage',
      'cause',
      'meta',
      'driverAdapterError',
      'constraint',
      'index',
      'target',
      'fields',
    ].some((key) => visit(record[key], depth + 1));
  };

  return visit(error, 0);
}

/** The ADR-049 capacity-one indexes: a unique violation on these is the slot being taken. */
export const SLOT_UNIQUE_INDEXES = [
  'appointments_one_live_booking_per_slot',
  'appointments_one_active_booking_per_slot',
] as const;

/** #81: a unique violation on one of the slot indexes — and no other. */
export function isSlotUniqueViolation(error: unknown): boolean {
  return isUniqueViolation(error) && mentionsConstraint(error, SLOT_UNIQUE_INDEXES);
}

/**
 * #81: `appointments_no_overlap` (23P01) — the doctor already has a live
 * appointment overlapping the interval, possibly at another hospital the
 * booking's scope cannot see.
 */
export function isDoctorOverlapViolation(error: unknown): boolean {
  return mentionsConstraint(error, ['appointments_no_overlap']);
}

/**
 * #81: the booking transaction gave up without writing — a lock wait that
 * timed out or deadlocked (`isLockNotGranted`), or Prisma's own
 * interactive-transaction failure (P2028: `maxWait` / `timeout` expired).
 */
export function isTransactionUnavailable(error: unknown): boolean {
  if (isLockNotGranted(error)) return true;
  // The pool had no connection for a read the locked transaction needed.
  if (isPoolExhausted(error)) return true;
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028';
}

/** 503 `service_unavailable`: a lock wait gave up; nothing was written. Also used by patient booking (#81). */
export function scheduleBusy(): AppException {
  return new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
    message: 'Service unavailable',
    code: 'service_unavailable',
    detail: "The doctor's schedule is being changed by another request. Try again.",
    retryAfterSeconds: DATABASE_BUSY_RETRY_AFTER_SECONDS,
  });
}
