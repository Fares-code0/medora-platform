import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { parseEnv } from '@/configs/env';

/**
 * The EAS profiles, and the check that stops a misconfigured build.
 *
 * `eas.json` is read by a service this repository cannot run, so what it
 * promises is asserted here: which environment each profile claims to be,
 * that no test or store build shows sample data, and that a build with no
 * usable API address fails on the build machine and not on a tester's phone.
 */
const ROOT = path.resolve(__dirname, '../..');

interface Profile {
  readonly node?: string;
  readonly environment?: string;
  readonly distribution?: string;
  readonly android?: { readonly buildType?: string };
  readonly env: Record<string, string>;
}

const readJson = <T>(file: string): T =>
  JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8')) as T;

const { build } = readJson<{ build: Record<string, Profile> }>('eas.json');
const { expo } = readJson<{ expo: { extra?: { eas?: { projectId?: string } } } }>('app.json');
const pkg = readJson<{ scripts: Record<string, string> }>('package.json');

function profile(name: string): Profile {
  const found = build[name];
  if (found === undefined) throw new Error(`eas.json has no "${name}" profile`);
  return found;
}

describe('eas.json', () => {
  it.each([
    ['development', 'development', 'development'],
    ['preview', 'preview', 'staging'],
    ['production', 'production', 'production'],
    ['device-check', 'development', 'development'],
  ])('%s reads the %s variables and calls itself %s', (name, environment, appEnv) => {
    expect(profile(name).environment).toBe(environment);
    expect(profile(name).env.EXPO_PUBLIC_APP_ENV).toBe(appEnv);
  });

  it.each(['preview', 'production'])('%s never shows sample data', (name) => {
    expect(profile(name).env.EXPO_PUBLIC_ENABLE_MOCKS).toBe('false');
  });

  it('gives testers an Android file they can install directly', () => {
    expect(profile('preview').distribution).toBe('internal');
    expect(profile('preview').android?.buildType).toBe('apk');
  });

  /** The accessibility and Arabic checks need a phone, not a server. */
  it('has a sample-data build that installs and opens without a backend', () => {
    const { distribution, android, env } = profile('device-check');
    expect(distribution).toBe('internal');
    expect(android?.buildType).toBe('apk');
    expect(profile('device-check')).not.toHaveProperty('developmentClient');
    expect(parseEnv(env).enableMocks).toBe(true);
  });

  /** `eas init` refuses to link a project while any ID is present, a made-up one included. */
  it('carries a real EAS project ID or none', () => {
    const id = expo.extra?.eas?.projectId;
    if (id !== undefined)
      expect(id).toMatch(/^(?!0{8}-)[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  });

  it('builds on the Node.js major the repository uses', () => {
    for (const name of Object.keys(build)) expect(profile(name).node).toMatch(/^24\./);
  });

  /** An address belongs in the EAS environment; one written here would be a guess. */
  it('names no API address', () => {
    for (const name of Object.keys(build)) {
      expect(profile(name).env).not.toHaveProperty('EXPO_PUBLIC_API_BASE_URL');
    }
  });

  it.each(['preview', 'production'])(
    '%s is refused without an API address, and accepted with one',
    (name) => {
      const { env } = profile(name);
      expect(() => parseEnv(env)).toThrow(/EXPO_PUBLIC_API_BASE_URL/);
      const url = 'https://api.example.com/api/v1';
      expect(parseEnv({ ...env, EXPO_PUBLIC_API_BASE_URL: url }).apiBaseUrl).toBe(url);
    },
  );
});

describe('the build check', () => {
  it('is run by EAS after install', () => {
    expect(pkg.scripts['eas-build-post-install']).toBe('npm run check:build-env');
    expect(pkg.scripts['check:build-env']).toBe('node scripts/check-build-env.mjs');
  });

  /** A real process: the hook works only if Node can load `env.ts` by itself. */
  function check(url?: string) {
    const env: NodeJS.ProcessEnv = { ...process.env, ...profile('preview').env };
    delete env.EXPO_PUBLIC_API_BASE_URL;
    delete env.NODE_OPTIONS;
    if (url !== undefined) env.EXPO_PUBLIC_API_BASE_URL = url;
    return spawnSync(process.execPath, ['scripts/check-build-env.mjs'], {
      cwd: ROOT,
      env,
      encoding: 'utf8',
    });
  }

  it('stops a preview build that has no API address, naming the variable', () => {
    const { status, stderr } = check();
    expect(status).toBe(1);
    expect(stderr).toContain('EXPO_PUBLIC_API_BASE_URL');
  });

  it('lets a complete preview build through', () => {
    const { status, stdout } = check('https://api.example.com/api/v1');
    expect(status).toBe(0);
    expect(stdout).toContain('sample data off');
  });
});
