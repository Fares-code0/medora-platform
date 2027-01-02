import { describe, expect, it } from 'vitest';

import type { AppointmentStatus } from '../../../generated/prisma/enums';

import {
  bookOpen,
  cancelRefusal,
  isRescheduleRequestLapsed,
  MAX_OPEN_FUTURE_APPOINTMENTS,
  RESCHEDULE_REQUEST_TTL_HOURS,
  rescheduleRequestCutoff,
  patientAvailableActions,
  CANCEL_REASON_CODES,
  patientCancelledReason,
  patientReasonCode,
  rescheduleRefusal,
  type PatientActionFacts,
} from './patient-appointment.policy';

/**
 * ADR-049's patient rule, without a database or a clock: who may cancel,
 * who may request a reschedule, and that `availableActions` is exactly
 * the union of the two write-route answers.
 */
const NOW = new Date('2027-03-01T10:00:00.000Z');
const FUTURE = new Date('2027-03-01T10:00:00.001Z');
const AT_START = NOW;
const PAST = new Date('2027-03-01T09:59:59.999Z');

function facts(overrides: Partial<PatientActionFacts> = {}): PatientActionFacts {
  return {
    status: 'CONFIRMED',
    startsAt: FUTURE,
    hasHospital: true,
    hasPendingRequest: false,
    ...overrides,
  };
}

const ALL: readonly AppointmentStatus[] = [
  'PENDING',
  'SCHEDULED',
  'CONFIRMED',
  'RESCHEDULED',
  'AWAITING_PATIENT',
  'COMPLETED',
  'CANCELLED',
  'NO_SHOW',
];

describe('cancelRefusal', () => {
  it.each([
    ['PENDING', true],
    ['SCHEDULED', true],
    ['CONFIRMED', true],
    ['RESCHEDULED', true],
    ['AWAITING_PATIENT', true],
    ['COMPLETED', false],
    ['CANCELLED', false],
    ['NO_SHOW', false],
  ] as const)('%s before the start → allowed: %s', (status, allowed) => {
    expect(cancelRefusal({ status, startsAt: FUTURE }, NOW) === null).toBe(allowed);
  });

  it('refuses at and after the start time, for every live status', () => {
    for (const status of ALL) {
      expect(cancelRefusal({ status, startsAt: AT_START }, NOW)).not.toBeNull();
      expect(cancelRefusal({ status, startsAt: PAST }, NOW)).not.toBeNull();
    }
  });
});

describe('rescheduleRefusal', () => {
  it.each([
    ['PENDING', false],
    ['SCHEDULED', true],
    ['CONFIRMED', true],
    ['RESCHEDULED', true],
    ['AWAITING_PATIENT', false],
    ['COMPLETED', false],
    ['CANCELLED', false],
    ['NO_SHOW', false],
  ] as const)('%s → allowed: %s', (status, allowed) => {
    expect(rescheduleRefusal(facts({ status }), NOW) === null).toBe(allowed);
  });

  it('refuses once the appointment has started', () => {
    expect(rescheduleRefusal(facts({ startsAt: AT_START }), NOW)).not.toBeNull();
  });

  it('refuses a legacy appointment with no hospital', () => {
    expect(rescheduleRefusal(facts({ hasHospital: false }), NOW)).not.toBeNull();
  });

  it('refuses a second request while one is pending', () => {
    expect(rescheduleRefusal(facts({ hasPendingRequest: true }), NOW)).toMatch(/already pending/);
  });
});

describe('patientAvailableActions', () => {
  it('offers both actions on a future confirmed appointment', () => {
    expect(patientAvailableActions(facts(), NOW)).toEqual(['cancel', 'reschedule']);
  });

  it('offers only cancel on a pending request and while a reschedule is pending', () => {
    expect(patientAvailableActions(facts({ status: 'PENDING' }), NOW)).toEqual(['cancel']);
    expect(patientAvailableActions(facts({ hasPendingRequest: true }), NOW)).toEqual(['cancel']);
  });

  it('offers nothing on a terminal or started appointment', () => {
    expect(patientAvailableActions(facts({ status: 'CANCELLED' }), NOW)).toEqual([]);
    expect(patientAvailableActions(facts({ startsAt: PAST }), NOW)).toEqual([]);
  });

  it('agrees with the write-route refusals for every status and time', () => {
    for (const status of ALL) {
      for (const startsAt of [FUTURE, AT_START, PAST]) {
        const f = facts({ status, startsAt });
        const actions = patientAvailableActions(f, NOW);
        expect(actions.includes('cancel')).toBe(cancelRefusal(f, NOW) === null);
        expect(actions.includes('reschedule')).toBe(rescheduleRefusal(f, NOW) === null);
      }
    }
  });
});

describe('bookOpen (#74: the fact availableActions and the write route share)', () => {
  const EMPLOYMENT = 'e-1';

  it('is open only with a hospital and a current employment', () => {
    expect(bookOpen({ hospitalId: 'h-1', doctorEmploymentId: EMPLOYMENT }, new Set([EMPLOYMENT]))).toBe(true);
    expect(bookOpen({ hospitalId: null, doctorEmploymentId: null }, new Set([EMPLOYMENT]))).toBe(false);
  });

  it('is closed when the appointment’s employment has ended, so reschedule is not offered', () => {
    const open = bookOpen({ hospitalId: 'h-1', doctorEmploymentId: EMPLOYMENT }, new Set());
    expect(open).toBe(false);
    expect(patientAvailableActions(facts({ hasHospital: open }), NOW)).toEqual(['cancel']);
  });
});

describe('patientCancelledReason', () => {
  it('stores the closed code, with the note when given', () => {
    expect(patientCancelledReason('transport')).toBe('patient:transport');
    expect(patientCancelledReason('other', '  ')).toBe('patient:other');
    expect(patientCancelledReason('other', 'Travelling')).toBe('patient:other — Travelling');
  });

  it('fits the 300-character column with the longest note the schema admits', () => {
    expect(patientCancelledReason('schedule_conflict', 'x'.repeat(200)).length).toBeLessThanOrEqual(300);
  });
});

describe('D1 / D7 constants', () => {
  it('caps open future appointments at five', () => {
    expect(MAX_OPEN_FUTURE_APPOINTMENTS).toBe(5);
  });

  it('lapses a pending reschedule request at exactly 48 hours', () => {
    expect(RESCHEDULE_REQUEST_TTL_HOURS).toBe(48);
    const filedAt = (minutesBeforeNow: number): Date => new Date(NOW.getTime() - minutesBeforeNow * 60_000);

    expect(isRescheduleRequestLapsed(filedAt(48 * 60 - 1), NOW)).toBe(false); // 47h59
    expect(isRescheduleRequestLapsed(filedAt(48 * 60), NOW)).toBe(true); // 48h00
    expect(isRescheduleRequestLapsed(filedAt(48 * 60 + 1), NOW)).toBe(true); // 48h01
    expect(rescheduleRequestCutoff(NOW).toISOString()).toBe('2027-02-27T10:00:00.000Z');
  });
});

describe('patientReasonCode', () => {
  it.each(CANCEL_REASON_CODES)('returns the code %s, with or without a note', (code) => {
    expect(patientReasonCode(patientCancelledReason(code))).toBe(`patient:${code}`);
    expect(patientReasonCode(patientCancelledReason(code, 'Travelling'))).toBe(`patient:${code}`);
  });

  it.each([
    null,
    '',
    'Clinic closed',
    'patient:unknown_code',
    'patient:costly',
    'patient:cost_more',
    'said patient:cost',
    'patient: cost',
  ])('returns nothing for %j', (stored) => {
    expect(patientReasonCode(stored)).toBeNull();
  });
});
