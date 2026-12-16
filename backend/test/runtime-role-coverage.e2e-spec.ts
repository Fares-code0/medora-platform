import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DATABASE_CLIENT_FILES, OWNER_CONNECTION_SPECS } from './support/runtime-role';

/**
 * #136 — no silent fallback to the owner connection.
 *
 * Under `npm run test:e2e:runtime-role` every application a spec boots has to
 * be the restricted role. This is the static half of that promise, checked
 * PER BOOT and over all of `test/` (support files and subdirectories too): a
 * `Test.createTestingModule(` must be wrapped in `withRuntimeRole(` (which
 * the spec follows with `proveRuntimeRole`), or its file must be listed in
 * `OWNER_CONNECTION_SPECS` with a reason; a hand-built Prisma client must be
 * listed in `DATABASE_CLIENT_FILES`. A new spec that does neither fails here,
 * in the ordinary suite, before it can quietly weaken the gate.
 */
const ROOT = __dirname;
const SELF = 'runtime-role-coverage.e2e-spec.ts';

/**
 * Every `.ts` file under `test/`, keyed by its path relative to `test/` with
 * `/` separators on every platform: the allow-lists in `support/runtime-role.ts`
 * and `HARNESS` are written that way, and Windows' backslash form would match none of
 * them. Files are still read through `join`, so native paths are kept there.
 */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return sources(full);
    return name.endsWith('.ts') ? [relative(ROOT, full).split(sep).join('/')] : [];
  });
}

const read = (file: string): string => readFileSync(join(ROOT, file), 'utf8');
const files = sources(ROOT).filter((f) => f !== SELF);
const count = (text: string, re: RegExp): number => text.match(re)?.length ?? 0;

const MODULES = /\bTest\s*\.\s*createTestingModule\s*\(/g;
const WRAPPED = /withRuntimeRole\(\s*Test\s*\.\s*createTestingModule\s*\(/g;
const NEST_FACTORY = /\bNestFactory\s*\.\s*create\w*\s*\(/g;
const CLIENTS = /new\s+(PrismaClient|PrismaService)\s*\(/g;

// The harness wraps its own builder through `runtimeUrlFor` and proves the role.
const HARNESS = 'support/auth-app.ts';

describe('runtime-role coverage (#136)', () => {
  it('every booted module is wrapped in withRuntimeRole, or its file is listed with a reason', () => {
    const unwrapped = files
      .filter((f) => f !== HARNESS && !(f in OWNER_CONNECTION_SPECS))
      .filter((f) => {
        const text = read(f);
        return count(text, MODULES) > count(text, WRAPPED) || count(text, NEST_FACTORY) > 0;
      });
    expect(unwrapped).toEqual([]);
  });

  it('every wrapped boot is followed by a proof of the role', () => {
    const unproven = files.filter((f) => {
      const text = read(f);
      return count(text, WRAPPED) > 0 && count(text, /proveRuntimeRole\(/g) < count(text, WRAPPED);
    });
    expect(unproven).toEqual([]);
  });

  it('lists only specs that exist, still boot Nest by hand, and give a reason', () => {
    const stale = Object.keys(OWNER_CONNECTION_SPECS).filter((f) => {
      if (!files.includes(f)) return true;
      const text = read(f);
      return count(text, MODULES) + count(text, NEST_FACTORY) === 0;
    });
    expect(stale).toEqual([]);
    for (const reason of Object.values(OWNER_CONNECTION_SPECS))
      expect(reason.trim().length).toBeGreaterThan(10);
  });

  it('does not list a spec that also wraps a boot (an exemption must cover the whole file)', () => {
    const redundant = Object.keys(OWNER_CONNECTION_SPECS).filter(
      (f) => count(read(f), WRAPPED) > 0,
    );
    expect(redundant).toEqual([]);
  });

  it('builds a Prisma client of its own only in an allow-listed file', () => {
    const unlisted = files.filter(
      (f) => count(read(f), CLIENTS) > 0 && !(f in DATABASE_CLIENT_FILES),
    );
    expect(unlisted).toEqual([]);
    const stale = Object.keys(DATABASE_CLIENT_FILES).filter(
      (f) => !files.includes(f) || count(read(f), CLIENTS) === 0,
    );
    expect(stale).toEqual([]);
  });
});
