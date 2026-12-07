/**
 * The database copy of the category ceilings (ADR-053, migration
 * 20261206100000_global_hospital_policy: `app_rls.permission_ceiling`) must
 * equal `CEILING` here. The migration is final once applied, so a ceiling
 * change is a NEW migration that redefines the function — and this spec then
 * reads the newest definition.
 *
 * (`test/global-hospital-policy-rls.e2e-spec.ts` checks the same against a
 * live database.)
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ADMIN_ONLY, ceilingFor, type RoleCategory } from './authz-policy';
import { PERMISSION_CAPABILITIES } from './permission-catalogue';

const MIGRATIONS = join(__dirname, '../../../prisma/migrations');

function latestDefinition(fn: string): string {
  const pattern = new RegExp(`CREATE OR REPLACE FUNCTION app_rls\\.${fn}\\(`);
  const source = readdirSync(MIGRATIONS)
    .filter((name) => /^\d{14}_/.test(name))
    .sort()
    .map((name) => readFileSync(join(MIGRATIONS, name, 'migration.sql'), 'utf8'))
    .filter((sql) => pattern.test(sql))
    .at(-1);
  if (source === undefined) throw new Error(`no migration defines app_rls.${fn}`);
  const start = source.search(pattern);
  return source.slice(start, source.indexOf('$fn$;', start));
}

function sqlCeiling(category: string): string[] {
  const body = latestDefinition('permission_ceiling');
  const match = new RegExp(`WHEN '${category}' THEN ARRAY\\[([^\\]]*)\\]`).exec(body);
  if (match === null) return [];
  return [...match[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!);
}

describe('database ceiling parity (ADR-053)', () => {
  const categories: RoleCategory[] = ['admin', 'doctor', 'nurse', 'reception', 'laboratory', 'pharmacy', 'patient'];

  it.each(categories)('%s: app_rls.permission_ceiling equals CEILING', (category) => {
    expect(sqlCeiling(category).sort()).toEqual([...ceilingFor(category)].sort());
  });

  it('platform-only capabilities are admin-only in the API too, and locked off every other matrix role', () => {
    const platformOnly = [...latestDefinition('platform_only_permissions').matchAll(/'([^']+)'/g)].map((m) => m[1]!);
    expect(platformOnly.length).toBeGreaterThan(0);
    for (const permission of platformOnly) {
      expect(ADMIN_ONLY).toContain(permission);
      for (const category of categories.filter((c) => c !== 'admin')) {
        expect(ceilingFor(category).has(permission as never), `${category}:${permission}`).toBe(false);
      }
      const meta = PERMISSION_CAPABILITIES.find((capability) => capability.id === permission);
      expect(meta?.lockedOff, permission).toEqual(['doctor', 'reception', 'laboratory', 'pharmacy']);
    }
  });
});
