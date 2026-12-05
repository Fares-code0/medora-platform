import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  BREAK_GLASS_IN_FORCE,
  BREAK_GLASS_UNDECIDED,
  renewalPermitted,
} from './break-glass.policy';
import { DATA_CATEGORIES, requestExceptionalAccessSchema } from './dto/controlled-access.schema';

const migration = (name: string): string =>
  readFileSync(join(__dirname, '../../../prisma/migrations', name, 'migration.sql'), 'utf8');

describe('Break-Glass policy (ADR-059)', () => {
  it('leaves every undecided operational policy unset (null = deny / not enabled)', () => {
    expect(BREAK_GLASS_UNDECIDED).toEqual({
      renewalAllowed: null,
      secondClinicianApprovalRequired: null,
      escalationRecipients: null,
      emergencyCategorySet: null,
      authorizedDoctorPermission: null,
      maxEmergencyMinutes: null,
    });
    expect(Object.isFrozen(BREAK_GLASS_UNDECIDED)).toBe(true);
  });

  it('denies renewal unless the owner explicitly sets it', () => {
    expect(renewalPermitted()).toBe(false);
    expect(renewalPermitted({ ...BREAK_GLASS_UNDECIDED, renewalAllowed: false })).toBe(false);
    expect(renewalPermitted({ ...BREAK_GLASS_UNDECIDED, renewalAllowed: true })).toBe(true);
  });

  it('keeps the shipped duration bounds, matching the database CHECK (1..1440, default 60)', () => {
    expect(migration('20261124100000_multi_hospital_enforcement')).toMatch(
      /exceptional_access_grants_duration_check CHECK \(duration_minutes BETWEEN 1 AND 1440\)/,
    );
    const base = {
      kind: 'EMERGENCY',
      patientId: 'P-1',
      hospitalId: '00000000-0000-4000-8000-000000000000',
      categories: ['labs'],
      reason: 'Unconscious patient in the emergency room',
      password: 'x',
    };
    expect(requestExceptionalAccessSchema.parse(base).durationMinutes).toBe(
      BREAK_GLASS_IN_FORCE.defaultDurationMinutes,
    );
    expect(
      requestExceptionalAccessSchema.safeParse({ ...base, durationMinutes: 1440 }).success,
    ).toBe(true);
    expect(
      requestExceptionalAccessSchema.safeParse({ ...base, durationMinutes: 1441 }).success,
    ).toBe(false);
    expect(requestExceptionalAccessSchema.safeParse({ ...base, durationMinutes: 0 }).success).toBe(
      false,
    );
  });

  it('the database category map names exactly the API categories', () => {
    const sql = migration('20261206161000_controlled_access_category_rls');
    const map = /category_of constant jsonb := '(\{[^']+\})'/.exec(sql)?.[1];
    expect(map).toBeDefined();
    const categories = Object.values(JSON.parse(map ?? '{}') as Record<string, string>).sort();
    expect(categories).toEqual([...DATA_CATEGORIES].sort());
  });
});
