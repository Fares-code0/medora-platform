import { describe, expect, it } from 'vitest';

import { bypassReasons, signingReasons } from './runtime-role.check';

describe('bypassReasons', () => {
  it('accepts a non-owner, non-superuser role without BYPASSRLS', () => {
    expect(bypassReasons({ role: 'app', superuser: false, bypassRls: false, ownedTables: 0 })).toEqual([]);
    expect(bypassReasons({ role: 'app', superuser: false, bypassRls: false, ownedTables: 0, memberOfBypass: false })).toEqual(
      [],
    );
  });

  it('names every way a role would bypass RLS', () => {
    expect(
      bypassReasons({ role: 'medora', superuser: true, bypassRls: true, ownedTables: 3, memberOfBypass: true }),
    ).toEqual([
      'is a superuser',
      'has BYPASSRLS',
      'owns, or is a member of a role owning, 3 table(s)',
      'is a member of a SUPERUSER or BYPASSRLS role',
    ]);
  });

  it('refuses a role that owns nothing by name but is a member of a bypassing role (F-07)', () => {
    expect(bypassReasons({ role: 'app', superuser: false, bypassRls: false, ownedTables: 0, memberOfBypass: true })).toEqual([
      'is a member of a SUPERUSER or BYPASSRLS role',
    ]);
  });
});

describe('signingReasons (D-01)', () => {
  const ok = { installed: true, enforced: true, appSigns: true, verified: true } as const;

  it('accepts an enforced database that verifies this application', () => {
    expect(signingReasons(ok)).toEqual([]);
  });

  it('refuses a database without the migration', () => {
    expect(signingReasons({ ...ok, installed: false })[0]).toContain('not installed');
  });

  it('refuses a database that does not enforce signing, an unsigned application, and a key mismatch', () => {
    expect(signingReasons({ ...ok, enforced: false, verified: null })[0]).toContain('does not enforce');
    expect(signingReasons({ ...ok, appSigns: false, verified: null })[0]).toContain('DATABASE_CONTEXT_KEY is not set');
    expect(signingReasons({ ...ok, verified: false })[0]).toContain('rejected a tenant context');
  });
});
