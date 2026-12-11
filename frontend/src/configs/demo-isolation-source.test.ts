import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

import { describe, expect, it } from 'vitest';

/**
 * M1 source rules, asserted over the tree: the transport guard has no way
 * around it, and only the test setup may step it aside.
 */

const SRC = join(__dirname, '..');

/**
 * A source file's path under `src/`, written with `/` on every platform.
 * `relative()` answers in the OS separator (`api\client.ts` on Windows),
 * while the expectations below are logical module paths. Splitting on `sep`
 * (not on every backslash) keeps a POSIX filename that contains `\` intact.
 */
function srcPath(file: string): string {
  return relative(SRC, file).split(sep).join('/');
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('mock transport isolation (source rules)', () => {
  it('has exactly one fetch call site, and it is inside ApiClient behind the guard', () => {
    const code = (file: string): string =>
      readFileSync(file, 'utf8')
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .join('\n');
    const callers = sources(SRC).filter((file) =>
      /(?<![\w.])(?:(?:window|globalThis)\.)?fetch\(/.test(code(file)),
    );
    expect(callers.map(srcPath)).toStrictEqual(['api/client.ts']);
    expect(readFileSync(join(SRC, 'api/client.ts'), 'utf8')).toMatch(
      /assertMockTransportAllowed\(method\);[\s\S]*await fetch\(/,
    );
  });

  it('has no other network transport', () => {
    const offenders = sources(SRC).filter((file) =>
      /EventSource|new WebSocket|XMLHttpRequest|sendBeacon/.test(readFileSync(file, 'utf8')),
    );
    expect(offenders).toStrictEqual([]);
  });

  it('lets only the test setup disable the guard', () => {
    const users = sources(SRC).filter((file) =>
      readFileSync(file, 'utf8').includes('mockTransportBypassForTests'),
    );
    expect(users.map(srcPath).sort()).toStrictEqual([
      'configs/demo-isolation.ts',
      'test/setup.ts',
    ]);
  });
});
