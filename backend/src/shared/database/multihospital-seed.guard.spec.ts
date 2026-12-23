import { afterEach, describe, expect, it } from 'vitest';

import { assertMultiHospitalSeedEnvironment } from '../../../prisma/seed/multihospital';

const previousEnvironment = {
  appEnv: process.env['APP_ENV'],
  disposable: process.env['MEDORA_DISPOSABLE_DB'],
  databaseUrl: process.env['DATABASE_URL'],
  ci: process.env['CI'],
  pgPort: process.env['PGPORT'],
};

function setSeedEnvironment(databaseUrl: string, ci: boolean): void {
  process.env['APP_ENV'] = 'development';
  process.env['MEDORA_DISPOSABLE_DB'] = 'true';
  process.env['DATABASE_URL'] = databaseUrl;
  if (ci) process.env['CI'] = 'true';
  else delete process.env['CI'];
}

function restore(name: string, value: string | undefined): void {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

afterEach(() => {
  restore('APP_ENV', previousEnvironment.appEnv);
  restore('MEDORA_DISPOSABLE_DB', previousEnvironment.disposable);
  restore('DATABASE_URL', previousEnvironment.databaseUrl);
  restore('CI', previousEnvironment.ci);
  restore('PGPORT', previousEnvironment.pgPort);
});

describe('multi-hospital seed environment guard', () => {
  it('in CI, accepts only an explicitly marked loopback medora_test database on 5432', () => {
    const url = 'postgresql://medora:medora@localhost:5432/medora_test?schema=public';
    setSeedEnvironment(url, true);

    expect(assertMultiHospitalSeedEnvironment()).toBe(url);
  });

  it('outside CI, accepts the disposable local test cluster on 5433 (G-8)', () => {
    const url = 'postgresql://medora:medora@localhost:5433/medora_test?schema=public';
    setSeedEnvironment(url, false);

    expect(assertMultiHospitalSeedEnvironment()).toBe(url);
  });

  it('outside CI, refuses 5432, the developer database port, explicit or default (G-8)', () => {
    setSeedEnvironment('postgresql://medora:medora@localhost:5432/medora_test', false);
    expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test:5433/);
    setSeedEnvironment('postgresql://medora:medora@localhost/medora_test', false);
    expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test:5433/);
  });

  it('outside CI, refuses any port other than 5433: CI being off does not open other ports (#372)', () => {
    for (const port of ['5434', '6543', '15433']) {
      setSeedEnvironment(`postgresql://medora:medora@localhost:${port}/medora_test`, false);
      expect(() => assertMultiHospitalSeedEnvironment(), port).toThrow(/loopback PostgreSQL medora_test:5433/);
    }
  });

  it('in CI, refuses the local test port', () => {
    setSeedEnvironment('postgresql://medora:medora@localhost:5433/medora_test', true);
    expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test:5432/);
  });

  it('rejects a development environment without the disposable marker', () => {
    setSeedEnvironment('postgresql://medora:medora@localhost:5432/medora_test', true);
    delete process.env['MEDORA_DISPOSABLE_DB'];

    expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/MEDORA_DISPOSABLE_DB=true/);
  });

  it('rejects a non-loopback database host', () => {
    for (const ci of [true, false]) {
      setSeedEnvironment(`postgresql://medora:medora@db.example.test:${ci ? '5432' : '5433'}/medora_test`, ci);
      expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test/);
    }
  });

  it('rejects any database other than medora_test', () => {
    for (const ci of [true, false]) {
      setSeedEnvironment(`postgresql://medora:medora@localhost:${ci ? '5432' : '5433'}/medora`, ci);
      expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test/);
    }
  });

  // node-postgres prefers these to the URL's own host and port (#398).
  it.each([
    ['host', 'host=db.example.test'],
    ['a percent-encoded host', '%68ost=db.example.test'],
    ['the last of a repeated host', 'host=localhost&host=db.example.test'],
    ['a socket directory', 'host=/var/run/postgresql'],
    ['port', 'port=5432'],
    ['host after an ordinary parameter', 'schema=public&host=db.example.test'],
  ])('rejects a loopback URL that a query parameter redirects: %s', (_case, query) => {
    setSeedEnvironment(`postgresql://medora:medora@localhost:5433/medora_test?${query}`, false);
    expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test:5433/);
  });

  it('accepts parameters that name the same disposable target', () => {
    const url = 'postgresql://medora:medora@localhost:5433/medora_test?host=127.0.0.1&port=5433&database=other';
    setSeedEnvironment(url, false);
    // `database` is not a redirect: the driver takes the database from the path.
    expect(assertMultiHospitalSeedEnvironment()).toBe(url);
  });

  it('rejects a URL without a port when PGPORT sends the driver elsewhere', () => {
    setSeedEnvironment('postgresql://medora:medora@localhost/medora_test', true);
    process.env['PGPORT'] = '6000';
    expect(() => assertMultiHospitalSeedEnvironment()).toThrow(/loopback PostgreSQL medora_test:5432/);
  });
});
