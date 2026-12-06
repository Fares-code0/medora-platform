import { describe, expect, it } from 'vitest';

import {
  databaseFindings,
  migrationFindings,
  refusalMessage,
} from './boot-checks';

describe('staging boot checks (ADR-056)', () => {
  describe('databaseFindings', () => {
    it('accepts PostgreSQL 19 on UTC with no finding', () => {
      expect(databaseFindings({ serverVersionNum: 190_000, timeZone: 'UTC' })).toEqual([]);
    });
    it('warns, not refuses, on 16-18', () => {
      for (const v of [160_004, 170_000, 180_002]) {
        const f = databaseFindings({ serverVersionNum: v, timeZone: 'UTC' });
        expect(f.map((x) => x.level)).toEqual(['warn']);
        expect(f[0]?.message).toContain('19');
      }
    });
    it('refuses below 16', () => {
      const f = databaseFindings({ serverVersionNum: 150_011, timeZone: 'UTC' });
      expect(f).toEqual([{ level: 'refuse', message: 'PostgreSQL 15 is below the supported minimum (16)' }]);
    });
    it('refuses a session TimeZone that is not UTC', () => {
      const f = databaseFindings({ serverVersionNum: 190_000, timeZone: 'Europe/Bucharest' });
      expect(f.map((x) => x.level)).toEqual(['refuse']);
      expect(f[0]?.message).toContain('Europe/Bucharest');
    });
    it('accepts Etc/UTC', () => {
      expect(databaseFindings({ serverVersionNum: 190_000, timeZone: 'Etc/UTC' })).toEqual([]);
    });
  });

  describe('migrationFindings', () => {
    const ok = { tablePresent: true, unfinished: 0, rolledBack: 0, applied: 120 };
    it('passes a fully applied history', () => expect(migrationFindings(ok)).toEqual([]));
    it('refuses a missing or empty history', () => {
      expect(migrationFindings({ ...ok, tablePresent: false })[0]?.level).toBe('refuse');
      expect(migrationFindings({ ...ok, applied: 0 })[0]?.level).toBe('refuse');
    });
    it('refuses an unfinished migration', () => {
      expect(migrationFindings({ ...ok, unfinished: 1 })[0]?.message).toContain('never finished');
    });
    it('refuses a rolled-back migration that was not re-applied', () => {
      expect(migrationFindings({ ...ok, rolledBack: 2 })[0]?.message).toContain('rolled back');
    });
  });

  describe('refusalMessage', () => {
    it('is undefined with only warnings', () => {
      expect(refusalMessage([{ level: 'warn', message: 'x' }])).toBeUndefined();
    });
    it('joins every refusal and ignores warnings', () => {
      expect(
        refusalMessage([
          { level: 'refuse', message: 'a' },
          { level: 'warn', message: 'b' },
          { level: 'refuse', message: 'c' },
        ]),
      ).toBe('Staging boot checks failed: a; c');
    });
  });
});
