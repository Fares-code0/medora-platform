import { describe, expect, it } from 'vitest';

import {
  assertAcknowledged,
  parseArgs,
  RULES,
} from '../../../prisma/backfill/legacy-clinical/dry-run-report';

const ID = '3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b';

describe('legacy dry-run CLI input validation', () => {
  it('defaults: markdown, stdout, 50 ids, unlabelled, whole database', () => {
    expect(parseArgs([])).toEqual({
      format: 'markdown',
      out: null,
      patientIds: undefined,
      maxIds: 50,
      label: 'unlabelled',
    });
  });

  it('refuses an unknown format', () => {
    expect(() => parseArgs(['--format', 'csv'])).toThrow('--format');
  });

  it('refuses a patient id that is not a uuid, naming it', () => {
    expect(() => parseArgs(['--patient-ids', `${ID},nope`])).toThrow('not a uuid: nope');
  });

  it('trims and de-duplicates patient ids (case-insensitively)', () => {
    expect(parseArgs(['--patient-ids', ` ${ID} ,${ID.toUpperCase()},`]).patientIds).toEqual([ID]);
  });

  it.each(['abc', '0', '-1', '1.5', '10001', ''])('refuses --max-ids %j', (bad) => {
    expect(() => parseArgs(['--max-ids', bad])).toThrow('--max-ids');
  });

  it('accepts the bounds of --max-ids', () => {
    expect(parseArgs(['--max-ids', '1']).maxIds).toBe(1);
    expect(parseArgs(['--max-ids', '10000']).maxIds).toBe(10_000);
  });
});

describe('legacy dry-run acknowledgement', () => {
  it('refuses to run without MEDORA_LEGACY_DRY_RUN=read-only', () => {
    expect(() => assertAcknowledged({})).toThrow('MEDORA_LEGACY_DRY_RUN=read-only');
    expect(() => assertAcknowledged({ MEDORA_LEGACY_DRY_RUN: 'yes' })).toThrow('read-only');
  });

  it('in production requires a non-blank owner authorisation reference, and returns it', () => {
    const base = { MEDORA_LEGACY_DRY_RUN: 'read-only', NODE_ENV: 'production' } as NodeJS.ProcessEnv;
    expect(() => assertAcknowledged(base)).toThrow('MEDORA_LEGACY_DRY_RUN_AUTHORIZED');
    expect(() => assertAcknowledged({ ...base, MEDORA_LEGACY_DRY_RUN_AUTHORIZED: '  ' })).toThrow(
      'MEDORA_LEGACY_DRY_RUN_AUTHORIZED',
    );
    expect(assertAcknowledged({ ...base, MEDORA_LEGACY_DRY_RUN_AUTHORIZED: 'REF-1' })).toBe('REF-1');
  });

  it('outside production a reference is optional', () => {
    expect(assertAcknowledged({ MEDORA_LEGACY_DRY_RUN: 'read-only' })).toBeNull();
  });
});

describe('legacy rule catalogue', () => {
  it('has unique codes, and every rejecting or holding rule is a validation or missing-patient rule', () => {
    const codes = RULES.map((r) => r.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const rule of RULES.filter((r) => r.effect !== 'warn')) {
      expect(['validation', 'missing_patient']).toContain(rule.section);
    }
  });

  it('never infers ownership: no rule assigns a hospital', () => {
    expect(RULES.some((r) => /assign|infer|default hospital/i.test(r.rule))).toBe(false);
  });
});
