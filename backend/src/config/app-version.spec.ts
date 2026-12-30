import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';

import { ModuleKind, transpileModule } from 'typescript';
import { describe, expect, it } from 'vitest';

import { MINIMUM_APP_VERSION_HEADER } from '../common/http/minimum-app-version';
import { normalizeAppVersion } from './app-version';

/**
 * #500: the backend must accept exactly what the patient app can read. The
 * app ignores a value it cannot parse, so a version accepted here and not
 * there would be a block that silently never happens. The app's own source
 * is compiled and run here, so neither its dependencies nor its `tsconfig`
 * (absent from a backend install) is needed.
 */
interface AppVersionModule {
  readonly MINIMUM_VERSION_HEADER: string;
  parseVersion(raw: string): { major: number; minor: number; patch: number } | null;
}

function loadAppModule(): AppVersionModule {
  const source = readFileSync(
    resolve(__dirname, '../../../patient-app/src/features/app-version/version.ts'),
    'utf8',
  );
  const { outputText } = transpileModule(source, {
    compilerOptions: { module: ModuleKind.CommonJS, esModuleInterop: true },
  });
  const exports = {};
  // Its one import is `app.json`, for the running build's version.
  const require = () => ({ expo: { version: '0.0.0' } });
  runInNewContext(outputText, { exports, require });
  return exports as AppVersionModule;
}

const VALUES = [
  '0.0.0', '0.1.0', '1.4.0', '10.20.30', '01.2.3', ' 1.4.0 ', '1.4.0\n',
  '1.4.0-beta.1', '1.4.0+42', '1.4.0-beta.1+42', '1.4.0-', '1.4.0-é', '1.4.0-a\nb',
  '9007199254740991.0.0', '9007199254740992.0.0',
  '', ' ', '1', '1.4', '1.4.0.1', 'v1.4.0', '1.4.x', '1.4.0beta', '-1.4.0', '1. 4.0', '1,4,0', 'latest', '١.٤.٠',
];

const app = loadAppModule();

describe('the version floor matches the patient app (#500)', () => {
  it('uses the header name the app reads', () => {
    expect(MINIMUM_APP_VERSION_HEADER).toBe(app.MINIMUM_VERSION_HEADER);
  });

  it.each(VALUES)('agrees with the app on %j', (value) => {
    const read = app.parseVersion(value);
    const expected = read === null ? null : `${read.major}.${read.minor}.${read.patch}`;

    expect(normalizeAppVersion(value)).toBe(expected);
  });

  it('only produces values the app reads back as the same version', () => {
    for (const value of VALUES) {
      const sent = normalizeAppVersion(value);
      if (sent === null) continue;
      expect(sent).toMatch(/^\d+\.\d+\.\d+$/);
      expect(app.parseVersion(sent)).toEqual(app.parseVersion(value));
    }
  });
});
