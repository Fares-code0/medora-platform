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
      applyEmergencyRulesToExceptional: null,
      additionalRequesterRoles: null,
      reviewerRole: null,
      oversightNotificationChannel: null,
      maxEmergencyMinutes: null,
    });
    expect(Object.isFrozen(BREAK_GLASS_UNDECIDED)).toBe(true);
  });

  it('denies renewal unless the owner explicitly sets it', () => {
    expect(renewalPermitted()).toBe(false);
    expect(renewalPermitted({ ...BREAK_GLASS_UNDECIDED, renewalAllowed: false })).toBe(false);
    expect(renewalPermitted({ ...BREAK_GLASS_UNDECIDED, renewalAllowed: true })).toBe(true);
  });

  const base = {
    patientId: 'P-1',
    hospitalId: '00000000-0000-4000-8000-000000000000',
    categories: ['labs'],
    reason: 'Unconscious patient in the emergency room',
    password: 'x',
  };
  const parse = (extra: Record<string, unknown>) =>
    requestExceptionalAccessSchema.safeParse({ ...base, ...extra });

  it('caps an Emergency Override at 30 minutes (owner-approved), matching the database guard trigger', () => {
    expect(migration('20261206163000_break_glass_owner_rules')).toContain(
      "IF NEW.duration_minutes NOT BETWEEN 1 AND 30 THEN",
    );
    expect(BREAK_GLASS_IN_FORCE.emergencyMaxDurationMinutes).toBe(30);
    const emergency = { kind: 'EMERGENCY' };
    const defaulted = requestExceptionalAccessSchema.parse({ ...base, ...emergency });
    expect(defaulted.durationMinutes).toBe(BREAK_GLASS_IN_FORCE.emergencyDefaultDurationMinutes);
    expect(parse({ ...emergency, durationMinutes: 30 }).success).toBe(true);
    expect(parse({ ...emergency, durationMinutes: 31 }).success).toBe(false);
    expect(parse({ ...emergency, durationMinutes: 1440 }).success).toBe(false);
    expect(parse({ ...emergency, durationMinutes: 0 }).success).toBe(false);
  });

  it('keeps Exceptional Access as it was: duration 1..1440, default 60, the original database CHECK', () => {
    expect(migration('20261124100000_multi_hospital_enforcement')).toMatch(
      /exceptional_access_grants_duration_check CHECK \(duration_minutes BETWEEN 1 AND 1440\)/,
    );
    const exceptional = { kind: 'EXCEPTIONAL' };
    expect(requestExceptionalAccessSchema.parse({ ...base, ...exceptional }).durationMinutes).toBe(
      BREAK_GLASS_IN_FORCE.defaultDurationMinutes,
    );
    expect(BREAK_GLASS_IN_FORCE.defaultDurationMinutes).toBe(60);
    expect(parse({ ...exceptional, durationMinutes: 1440 }).success).toBe(true);
    expect(parse({ ...exceptional, durationMinutes: 1441 }).success).toBe(false);
    expect(parse({ ...exceptional, durationMinutes: 0 }).success).toBe(false);
  });

  it('an Emergency reason needs 12 non-whitespace characters (API and guard trigger); Exceptional keeps 12 trimmed characters', () => {
    const ok = (kind: string, reason: string) => parse({ kind, reason }).success;
    expect(ok('EMERGENCY', 'Unconscious patient in the emergency room')).toBe(true);
    expect(ok('EMERGENCY', 'a b c d e f g h i j k')).toBe(false); // 11 non-space characters
    expect(ok('EMERGENCY', 'a b c d e f g h i j k l')).toBe(true); // 12
    expect(ok('EMERGENCY', '            ')).toBe(false);
    expect(ok('EMERGENCY', '\t\n  \t\n  \t\n  \t\n  x')).toBe(false);
    // unchanged for Exceptional Access: 12 trimmed characters
    expect(ok('EXCEPTIONAL', 'a b c d e f g h i j k')).toBe(true);
    expect(ok('EXCEPTIONAL', 'too short')).toBe(false);
    // zero-width characters and Unicode spaces never count (the database strips the same set)
    const zw = '\u200b\u200c\u200d\u2060\ufeff';
    expect(ok('EMERGENCY', 'abcdef' + zw.repeat(4))).toBe(false);
    expect(ok('EMERGENCY', 'abcdef\u00a0\u2003\u3000\u0085xyz')).toBe(false); // 9 significant
    expect(ok('EMERGENCY', 'abcdef' + zw + 'ghijkl')).toBe(true); // 12 significant
    const sql = migration('20261206163000_break_glass_owner_rules');
    expect(sql).toContain("regexp_replace(NEW.reason, E'[[:space:]");
    // enforced in the guard, never by a CHECK that would block revoking or reviewing a legacy row
    expect(sql).not.toMatch(/ADD CONSTRAINT exceptional_access_grants_emergency_/);
    expect(sql).toContain('\\u200d');
    expect(sql).toContain('\\u2060');
    expect(BREAK_GLASS_IN_FORCE.minReasonNonWhitespaceChars).toBe(12);
  });

  it('only a doctor opens an Emergency Override; Exceptional Access eligibility is unchanged', () => {
    expect(BREAK_GLASS_IN_FORCE.emergencyRequesterRoles).toEqual(['doctor']);
    expect(BREAK_GLASS_IN_FORCE.exceptionalRequesterRoles).toEqual(['doctor', 'admin']);
    const sql = migration('20261206163000_break_glass_owner_rules');
    expect(sql).toContain("NEW.kind = 'EXCEPTIONAL' AND actor_kind = 'platform_admin'");
    expect(sql).toContain("NEW.kind = 'EXCEPTIONAL' AND actor_kind = 'hospital_admin'");
    expect(sql).toContain("g.kind <> 'EMERGENCY' OR app_rls.break_glass_requester_standing(g.requester_user_id)");
  });

  it('the review is due 24 hours after the start and needs the existing audit permission', () => {
    expect(BREAK_GLASS_IN_FORCE.reviewDueHours).toBe(24);
    expect(BREAK_GLASS_IN_FORCE.reviewerPermission).toBe('logs.view');
    const sql = migration('20261206163000_break_glass_owner_rules');
    expect(sql).toContain("interval '24 hours'");
    expect(sql).toContain("user_holds_permission(actor, 'logs.view')");
  });

  it('the database category map names exactly the API categories', () => {
    const sql = migration('20261206161000_controlled_access_category_rls');
    const map = /category_of constant jsonb := '(\{[^']+\})'/.exec(sql)?.[1];
    expect(map).toBeDefined();
    const categories = Object.values(JSON.parse(map ?? '{}') as Record<string, string>).sort();
    expect(categories).toEqual([...DATA_CATEGORIES].sort());
  });
});
