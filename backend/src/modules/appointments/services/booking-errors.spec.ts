import { describe, expect, it } from 'vitest';

import { Prisma } from '../../../generated/prisma/client';

import {
  isDoctorOverlapViolation,
  isSlotUniqueViolation,
  isTransactionUnavailable,
} from './booking-errors';

/**
 * #81: which database refusals patient booking and request approval read
 * as `409 slot_taken`, and which as a retryable 503. The shapes are the
 * Prisma 7.10 driver-adapter ones (see `prisma-errors.spec.ts`).
 */
function known(
  code: string,
  meta: Record<string, unknown> = {},
): Prisma.PrismaClientKnownRequestError {
  return new Prisma.PrismaClientKnownRequestError('database refused', {
    code,
    clientVersion: 'test',
    meta,
  });
}

const uniqueOn = (index: string) =>
  known('P2002', {
    driverAdapterError: {
      name: 'DriverAdapterError',
      cause: {
        originalCode: '23505',
        kind: 'UniqueConstraintViolation',
        constraint: { index },
        table: 'appointments',
      },
    },
  });

describe('isSlotUniqueViolation', () => {
  it('matches the two ADR-049 slot indexes', () => {
    expect(isSlotUniqueViolation(uniqueOn('appointments_one_live_booking_per_slot'))).toBe(true);
    expect(isSlotUniqueViolation(uniqueOn('appointments_one_active_booking_per_slot'))).toBe(true);
  });

  it('does not match any other unique violation', () => {
    expect(isSlotUniqueViolation(uniqueOn('appointments_public_id_key'))).toBe(false);
    expect(isSlotUniqueViolation(new Error('appointments_one_live_booking_per_slot'))).toBe(false);
  });
});

describe('isDoctorOverlapViolation', () => {
  it('matches the exclusion constraint wherever the adapter puts its name', () => {
    const error = known('P2010', {
      driverAdapterError: {
        cause: {
          originalCode: '23P01',
          originalMessage:
            'conflicting key value violates exclusion constraint "appointments_no_overlap"',
        },
      },
    });
    expect(isDoctorOverlapViolation(error)).toBe(true);
    expect(isDoctorOverlapViolation(uniqueOn('appointments_public_id_key'))).toBe(false);
  });
});

describe('isTransactionUnavailable', () => {
  it('matches a lock that was not granted and an expired interactive transaction', () => {
    expect(
      isTransactionUnavailable(
        known('P2010', { driverAdapterError: { cause: { originalCode: '55P03' } } }),
      ),
    ).toBe(true);
    expect(isTransactionUnavailable(known('P2034'))).toBe(true);
    expect(isTransactionUnavailable(known('P2028'))).toBe(true);
  });

  it('does not match a constraint violation', () => {
    expect(isTransactionUnavailable(uniqueOn('appointments_one_live_booking_per_slot'))).toBe(
      false,
    );
  });
});

describe('isTransactionUnavailable — pool exhaustion', () => {
  it('reads a pg pool connect timeout as unavailable (503), not as a 500', () => {
    // The exact rejection node-postgres raises when the pool has no
    // connection within `connectionTimeoutMillis` (observed through Prisma 7).
    expect(isTransactionUnavailable(new Error('timeout exceeded when trying to connect'))).toBe(true);
  });

  it('does not read an unrelated error as unavailable', () => {
    expect(isTransactionUnavailable(new Error('something else'))).toBe(false);
  });
});
