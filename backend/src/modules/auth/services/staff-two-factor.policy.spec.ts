import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { StaffTwoFactorPolicy } from './staff-two-factor.policy';

const START = new Date('2030-03-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1_000;
const DEADLINE = START.getTime() + 14 * DAY;
const LONG_AGO = new Date('2028-01-01T00:00:00.000Z');

const policyWith = (start: Date | null) =>
  new StaffTwoFactorPolicy({ staffTwoFactorStart: start } as never, { record: vi.fn() });
const account = (
  role: string,
  emailVerifiedAt: Date | null = LONG_AGO,
  twoFactorEnabled = false,
  createdAt = LONG_AGO,
) => ({
  twoFactorEnabled,
  createdAt,
  emailVerifiedAt,
  role: { code: role },
});

beforeEach(() => vi.useFakeTimers({ toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

const STAFF = ['doctor', 'reception', 'laboratory', 'pharmacy', 'nurse', 'ward-lead'];

describe('StaffTwoFactorPolicy (OD-004, #404)', () => {
  it.each(STAFF)('%s: allowed one second before the deadline, refused at it and after it', (role) => {
    const policy = policyWith(START);
    for (const [at, overdue] of [[DEADLINE - 1_000, false], [DEADLINE - 1, false], [DEADLINE, true], [DEADLINE + 1_000, true]] as const) {
      vi.setSystemTime(at);
      expect(policy.isOverdue(account(role)), new Date(at).toISOString()).toBe(overdue);
    }
  });

  it('measures an account activated after the start from its activation', () => {
    const policy = policyWith(START);
    const verifiedAt = new Date(START.getTime() + 5 * DAY);
    vi.setSystemTime(DEADLINE + 5 * DAY - 1_000);
    expect(policy.isOverdue(account('doctor', verifiedAt))).toBe(false);
    vi.setSystemTime(DEADLINE + 5 * DAY);
    expect(policy.isOverdue(account('doctor', verifiedAt))).toBe(true);
  });

  it('an address verified on day 15 still gets the whole 14 days; unverified, creation stands in', () => {
    const policy = policyWith(START);
    const createdAt = new Date(START.getTime() + DAY);
    const verifiedAt = new Date(createdAt.getTime() + 15 * DAY);
    vi.setSystemTime(verifiedAt);
    expect(policy.enrolmentWindow(account('doctor', verifiedAt, false, createdAt))).toEqual({
      deadline: new Date(verifiedAt.getTime() + 14 * DAY).toISOString(),
      daysRemaining: 14,
    });
    expect(policy.isOverdue(account('doctor', null, false, createdAt))).toBe(true);
  });

  it('gives an administrator no countdown and no deadline: sign-in has the stricter rule', () => {
    vi.setSystemTime(DEADLINE + 365 * DAY);
    const policy = policyWith(START);
    expect(policy.isOverdue(account('admin'))).toBe(false);
    expect(policy.enrolmentWindow(account('admin'))).toBeNull();
    expect(policy.appliesTo('admin')).toBe(false);
  });

  it('never applies to a patient, to an enrolled account, or without a start date', () => {
    vi.setSystemTime(DEADLINE + 365 * DAY);
    for (const [policy, who] of [
      [policyWith(START), account('patient')],
      [policyWith(START), account('doctor', LONG_AGO, true)],
      [policyWith(null), account('doctor')],
    ] as const) {
      expect(policy.isOverdue(who)).toBe(false);
      expect(policy.enrolmentWindow(who)).toBeNull();
    }
    expect(policyWith(START).isInForceFor('patient')).toBe(false);
    expect(policyWith(null).isInForceFor('doctor')).toBe(false);
  });

  it('counts whole days, rounded up, from the announcement on', () => {
    const policy = policyWith(START);
    const deadline = new Date(DEADLINE).toISOString();
    for (const [at, daysRemaining] of [
      [START.getTime() - 3 * DAY, 17],
      [START.getTime(), 14],
      [START.getTime() + 1, 14],
      [DEADLINE - 1_000, 1],
      [DEADLINE, 0],
      [DEADLINE + 9 * DAY, 0],
    ] as const) {
      vi.setSystemTime(at);
      expect(policy.enrolmentWindow(account('nurse'))).toEqual({ deadline, daysRemaining });
    }
  });

  it('is in force from the start date, not from the deadline', () => {
    vi.setSystemTime(START.getTime() - 1);
    expect(policyWith(START).isInForceFor('doctor')).toBe(false);
    vi.setSystemTime(START.getTime());
    expect(policyWith(START).isInForceFor('doctor')).toBe(true);
  });
});
