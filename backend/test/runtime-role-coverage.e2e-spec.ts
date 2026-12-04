import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { OWNER_CONNECTION_SPECS } from './support/runtime-role';

/**
 * #136 — no silent fallback to the owner connection.
 *
 * Under `npm run test:e2e:runtime-role` every application a spec boots has to
 * be the restricted role. This is the static half of that promise: a spec
 * that boots Nest or Prisma by hand must either route it through
 * `withRuntimeRole` (which proves the role after boot) or be listed in
 * `OWNER_CONNECTION_SPECS` with a reason. A new spec that does neither fails
 * here, in the ordinary suite, before it can quietly weaken the gate.
 */
const DIR = __dirname;
const BOOTS_NEST = /createNestApplication|createTestingModule|NestFactory\.create/;

const specs = readdirSync(DIR).filter((f) => f.endsWith('.e2e-spec.ts') && f !== 'runtime-role-coverage.e2e-spec.ts');
const booting = specs.filter((f) => BOOTS_NEST.test(readFileSync(join(DIR, f), 'utf8')));

describe('runtime-role coverage (#136)', () => {
  it('every spec that boots Nest by hand is routed through the runtime role or listed with a reason', () => {
    const unaccounted = booting.filter(
      (f) => !readFileSync(join(DIR, f), 'utf8').includes('withRuntimeRole(') && !(f in OWNER_CONNECTION_SPECS),
    );
    expect(unaccounted).toEqual([]);
  });

  it('lists only specs that exist, still boot Nest by hand, and give a reason', () => {
    const stale = Object.keys(OWNER_CONNECTION_SPECS).filter((f) => !booting.includes(f));
    expect(stale).toEqual([]);
    for (const reason of Object.values(OWNER_CONNECTION_SPECS)) expect(reason.trim().length).toBeGreaterThan(10);
  });

  it('does not list a spec that is already routed through the runtime role', () => {
    const redundant = Object.keys(OWNER_CONNECTION_SPECS).filter((f) =>
      readFileSync(join(DIR, f), 'utf8').includes('withRuntimeRole('),
    );
    expect(redundant).toEqual([]);
  });
});
