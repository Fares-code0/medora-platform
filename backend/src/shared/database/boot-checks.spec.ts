import { describe, expect, it } from 'vitest';

import {
  type ConnectionFacts,
  connectionCeiling,
  connectionFindings,
  connectFailureReason,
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

  describe('connectFailureReason (#488)', () => {
    const tls = (reason: string) => ({ code: 'P2010', meta: { driverAdapterError: { cause: { kind: 'TlsConnectionError', reason } } } });
    it('never repeats the driver text, which can name the host', () => {
      const reason = connectFailureReason(tls("Hostname/IP does not match certificate's altnames: Host: db.internal. is not in the cert's altnames"));
      expect(reason).toBe('TLS: the server certificate does not name the host in DATABASE_URL');
      expect(connectFailureReason(tls('certificate has expired on db.internal'))).toBe('TLS: the server certificate was rejected');
    });
    it('is undefined for a failure that is not about TLS', () => {
      expect(connectFailureReason({ code: 'P2010', meta: { driverAdapterError: { cause: { kind: 'DatabaseNotReachable' } } } })).toBeUndefined();
      expect(connectFailureReason(new Error('connect ECONNREFUSED'))).toBeUndefined();
      expect(connectFailureReason(undefined)).toBeUndefined();
    });
  });

  describe('connectionFindings (#57)', () => {
    const facts: ConnectionFacts = { maxConnections: 50, reservedConnections: 5, roleLimit: 30, databaseLimit: -1 };
    it('the ceiling is the smallest limit that applies; -1 is no limit and 0 is a limit', () => {
      expect(connectionCeiling(facts)).toBe(30);
      expect(connectionCeiling({ ...facts, roleLimit: -1 })).toBe(45);
      expect(connectionCeiling({ ...facts, databaseLimit: 20 })).toBe(20);
      expect(connectionCeiling({ ...facts, roleLimit: 0 })).toBe(0);
    });
    it('accepts a pool that fits exactly', () => expect(connectionFindings(facts, 30)).toEqual([]));
    it('warns, not refuses, when one pool exceeds the ceiling (a pooler may be in the path)', () => {
      const f = connectionFindings(facts, 31);
      expect(f.map((x) => x.level)).toEqual(['warn']);
      expect(f[0]?.message).toContain('DATABASE_POOL_MAX (31) exceeds the 30');
    });
    it('warns when the runtime role has no CONNECTION LIMIT', () => {
      const f = connectionFindings({ ...facts, roleLimit: -1 }, 1);
      expect(f.map((x) => x.level)).toEqual(['warn']);
      expect(f[0]?.message).toContain('no CONNECTION LIMIT');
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
