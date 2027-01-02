/**
 * The runtime-role e2e mode, made explicit and fail-closed (issue #136).
 *
 * `npm run test:e2e:runtime-role` provisions the restricted role and runs the
 * whole e2e directory with `E2E_RUNTIME_DATABASE_URL` pointing at it. Until
 * #136 a suite that could not use the role (it builds a database of its own)
 * or that booted Nest without `createAuthHarness` silently kept the owner
 * connection, so a green run proved less than it said. The runner now also
 * sets `E2E_REQUIRE_RUNTIME_ROLE=true`, and in that mode:
 *
 * - every application booted through `createAuthHarness` or `withRuntimeRole`
 *   must, once it is up, prove through ITS OWN Prisma connection that it is
 *   the runtime role, NOSUPERUSER and NOBYPASSRLS — otherwise it throws;
 * - an application that cannot use the role must say so with a reason
 *   (`ownerConnectionReason` on the harness, or an entry in
 *   `OWNER_CONNECTION_SPECS`), and every such exemption is reported at the end;
 * - `runtime-role-coverage.e2e-spec.ts` fails if a spec boots Nest in a way
 *   that is neither routed through here nor listed with a reason.
 *
 * Outside that mode (plain `npm test`) nothing here changes behaviour.
 */

import { appendFileSync } from 'node:fs';

import type { INestApplication } from '@nestjs/common';
import type { TestingModuleBuilder } from '@nestjs/testing';

import { ConfigService } from '../../src/config';
import { loadEnv } from '../../src/config/env';
import { PrismaService } from '../../src/shared/database';

/** Set by the runner; turns every "may fall back to the owner" into a failure. */
export const REQUIRE_RUNTIME_ROLE_ENV = 'E2E_REQUIRE_RUNTIME_ROLE';
/** Set by the runner: the connection string of the provisioned runtime role. */
export const RUNTIME_URL_ENV = 'E2E_RUNTIME_DATABASE_URL';
/** Set by the runner: a file the workers append proof / exemption lines to. */
export const REPORT_FILE_ENV = 'E2E_RUNTIME_ROLE_REPORT';

/**
 * Specs that boot Nest (or Prisma) directly and keep the owner connection on
 * purpose. Keyed by file name under `test/`; the reason is printed in the
 * runner's summary. Keep each reason specific: "it is a schema test" is a
 * reason, "it is easier" is not.
 */
export const OWNER_CONNECTION_SPECS: Readonly<Record<string, string>> = {
  'transport.e2e-spec.ts': 'boots DemoModule only; no database connection at all',
  'database-pool.e2e-spec.ts':
    'measures the pool bounds of the owner connection string it builds itself',
  'database.e2e-spec.ts':
    'proves the owner-side DatabaseModule/Prisma wiring and migrations are applied',
  'envelope-key-rotation.e2e-spec.ts':
    'rotates keys in a fresh isolated database where the runtime role is not provisioned; insurance-encryption.e2e-spec.ts rotates as that role',
  'seed-reference-data.e2e-spec.ts':
    'runs the owner-only seed against the database and asserts its rows',
  'multihospital-seed.e2e-spec.ts':
    'runs the multi-hospital development seed (an owner operation, like the reference seed) in a transaction that is always rolled back',
  'permission-version.e2e-spec.ts':
    'asserts owner-side trigger behaviour (authz_version) with owner fixtures',
  'schema-adr010.e2e-spec.ts':
    'schema/constraint test; needs the owner to insert rows that policies would refuse',
  'schema-catalogues.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-communication.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-db-branch.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-identity.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-labs-pharmacy.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-patients.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-people.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-platform.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-records.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-reference.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-scalar-lists.e2e-spec.ts': 'schema/constraint test run as the owner',
  'schema-scheduling.e2e-spec.ts': 'schema/constraint test run as the owner',
};

/**
 * Files that build a `new PrismaClient(` / `new PrismaService(` of their own,
 * keyed by path under `test/`. Each is either not an owner connection or an
 * owner client on purpose; the coverage spec fails on any other file.
 */
export const DATABASE_CLIENT_FILES: Readonly<Record<string, string>> = {
  'support/auth-app.ts':
    'the harness: its owner fixture client is deliberate, and the app it boots is proven',
  'support/runtime-role.ts':
    'connectOwnerPrisma(): the owner fixture/assertion client, separate from the app under test',
  'auth-refresh.e2e-spec.ts':
    "a second pool built from the harness app's own ConfigService, so it is the runtime role when the mode is on",
  'restore-drill-tls.e2e-spec.ts':
    'boots PrismaService under APP_ENV=staging on a restored copy where the runtime role is not provisioned: TLS must refuse first, and the owner refusal is the control that TLS passed',
  'database-connection-limit.e2e-spec.ts':
    'a login of its own with a CONNECTION LIMIT, not the owner: it proves what the application sees when the server refuses a connection',
  'staging-boot-checks.e2e-spec.ts':
    'boots PrismaService itself under APP_ENV=staging: the owner connection must be REFUSED (the point of the test), an unreachable URL must fail sanitised, and the runtime role (E2E_RUNTIME_DATABASE_URL) is the control that boots',
  'envelope-key-rotation-hardening.e2e-spec.ts':
    'owner client on a fresh isolated database where the runtime role is not provisioned (insurance-encryption.e2e-spec.ts rotates as that role)',
  'envelope-key-rotation-safety.e2e-spec.ts':
    'owner client on a fresh isolated database where the runtime role is not provisioned (insurance-encryption.e2e-spec.ts rotates as that role)',
  'insurance-encryption.e2e-spec.ts':
    'owner client and a runtime role of its own (tenant context on) on an isolated database: each command runs as both, and is refused when Row-Level Security would hide rows',
  'db-perf-query-shape.e2e-spec.ts':
    'owner client that only records the SQL Prisma generates (query shape, EXPLAIN); asserts no RLS behaviour',
  'db-privilege-session-timezone.e2e-spec.ts':
    "the application's own PrismaService (its session TimeZone=UTC pin) against a bare owner client as the negative control; asserts timestamp storage, not RLS",
  'appointment-open-cap-connection.e2e-spec.ts':
    'a one-connection pool built from E2E_RUNTIME_DATABASE_URL (the runtime role, tenant context on) when the mode is on, the owner URL otherwise: it proves the cap count needs no second connection',
  'booking-concurrency-lock-holder.e2e-spec.ts':
    'a one-connection pool built from E2E_RUNTIME_DATABASE_URL (the runtime role, tenant context on) when the mode is on, the owner URL otherwise: it proves the schedule-lock holder needs no second connection (#281)',
  'tenant-context-read-pipeline.e2e-spec.ts':
    'a four-connection pool built from E2E_RUNTIME_DATABASE_URL (the runtime role, tenant context on) when the mode is on, the owner URL otherwise: it proves context reads sharing few connections never mix (#175)',
  'pgbouncer-context.e2e-spec.ts':
    'opt-in (PGBOUNCER_URL): an owner fixture client plus the runtime role through PgBouncer, whose role and signed-context probe run at boot (onModuleInit); asserts context isolation across pooled backends',
  'lab-order-isolation.e2e-spec.ts':
    "PrismaService on the spec's own isolated database: as a runtime role it provisions there (tenant context on; one boot must be REFUSED for want of a signing key), and once as the owner with the context off, which is the development set-up under test (#236)",
};

export function runtimeRoleRequired(): boolean {
  return process.env[REQUIRE_RUNTIME_ROLE_ENV] === 'true';
}

/**
 * The environment of the vitest run that `run-e2e-as-runtime-role.ts` spawns
 * (#372). The caller's own `CI` passes through unchanged and is never
 * invented: under GitHub Actions (which sets CI=true) the run is CI, and on a
 * developer machine it is not, so the port guards expect the disposable 5433
 * cluster and keep requiring their opt-ins, and test/setup-env.ts refuses
 * 5432 in the child as well. The runner's own values win over anything the
 * caller set under the same names.
 */
export function runtimeRoleChildEnv(
  parent: NodeJS.ProcessEnv,
  run: { ownerUrl: string; runtimeUrl: string; reportFile: string },
): NodeJS.ProcessEnv {
  return {
    ...parent,
    DATABASE_URL: run.ownerUrl,
    [RUNTIME_URL_ENV]: run.runtimeUrl,
    // Fail closed (#136): an application that is not this role, and has no
    // declared reason, fails its suite instead of passing as the owner.
    [REQUIRE_RUNTIME_ROLE_ENV]: 'true',
    [REPORT_FILE_ENV]: run.reportFile,
  };
}

function report(line: string): void {
  const file = process.env[REPORT_FILE_ENV];
  if (file !== undefined && file !== '') appendFileSync(file, `${line}\n`);
}

/** `true` when `runtimeUrl` addresses the very database `ownerUrl` does. */
export function sameDatabase(runtimeUrl: string | undefined, ownerUrl: string): boolean {
  if (runtimeUrl === undefined || runtimeUrl === '') return false;
  const a = new URL(runtimeUrl);
  const b = new URL(ownerUrl);
  return a.host === b.host && a.pathname === b.pathname;
}

/**
 * The runtime URL this app must use, or `undefined` for the owner connection.
 * In required mode the owner connection is only allowed with a reason.
 */
export function runtimeUrlFor(
  ownerUrl: string,
  label: string,
  ownerConnectionReason?: string,
): string | undefined {
  const runtimeUrl = process.env[RUNTIME_URL_ENV];
  if (sameDatabase(runtimeUrl, ownerUrl)) return runtimeUrl;
  if (!runtimeRoleRequired()) return undefined;
  if (ownerConnectionReason === undefined || ownerConnectionReason.trim() === '') {
    throw new Error(
      `${label}: ${REQUIRE_RUNTIME_ROLE_ENV}=true but this application would connect as the database owner ` +
        `(${RUNTIME_URL_ENV} is unset or targets another database). Boot it against the provisioned database, ` +
        'or declare why it cannot with an `ownerConnectionReason`.',
    );
  }
  report(`EXEMPT\t${label}\t${ownerConnectionReason}`);
  return undefined;
}

/** The ConfigService an app uses to connect as the runtime role. */
export function runtimeConfigService(runtimeUrl: string): ConfigService {
  return new ConfigService({
    ...loadEnv(),
    DATABASE_URL: runtimeUrl,
    DATABASE_TENANT_CONTEXT: true,
  });
}

/**
 * Routes a testing module builder through the runtime role when the mode is
 * on. Call it on any testing-module builder that boots the real
 * database; follow `app.init()` with `proveRuntimeRole(app, label)`.
 */
export function withRuntimeRole(
  builder: TestingModuleBuilder,
  label: string,
  ownerConnectionReason?: string,
): TestingModuleBuilder {
  const url = runtimeUrlFor(loadEnv().DATABASE_URL, label, ownerConnectionReason);
  return url === undefined
    ? builder
    : builder.overrideProvider(ConfigService).useValue(runtimeConfigService(url));
}

/**
 * The fail-closed proof, asked of the application's OWN connection: it is the
 * runtime role, and that role is neither superuser nor BYPASSRLS. A no-op
 * outside the required mode.
 */
export async function proveRuntimeRole(app: INestApplication, label: string): Promise<void> {
  if (!runtimeRoleRequired()) return;
  const prisma = app.get(PrismaService);
  const rows = await prisma.$queryRaw<
    { current_user: string; rolsuper: boolean; rolbypassrls: boolean }[]
  >`
    SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user`;
  const row = rows[0];
  const expected = new URL(process.env[RUNTIME_URL_ENV] ?? 'postgresql://unset').username;
  if (
    row === undefined ||
    row.current_user !== decodeURIComponent(expected) ||
    row.rolsuper ||
    row.rolbypassrls
  ) {
    throw new Error(
      `${label}: the application is NOT connected as the restricted runtime role ` +
        `(expected ${expected}, got ${JSON.stringify(row)}).`,
    );
  }
  report(`PROVEN\t${label}\t${row.current_user}`);
}

/**
 * The owner-side Prisma client for fixtures and assertions, kept apart from
 * the application's own connection (the split `createAuthHarness` makes).
 * Always the owner, tenant context off. The caller disconnects it.
 */
export async function connectOwnerPrisma(databaseUrl?: string): Promise<PrismaService> {
  // `databaseUrl`: the owner on another disposable database (an isolated one, #257).
  const env = loadEnv();
  const owner = new PrismaService(
    new ConfigService({ ...env, DATABASE_URL: databaseUrl ?? env.DATABASE_URL, DATABASE_TENANT_CONTEXT: false }),
  );
  await owner.$connect();
  return owner;
}

/**
 * `env` with the runtime-role connection applied, for a spec that builds its
 * own `ConfigService` override (a feature switch on top of the real
 * environment). Same rules as `withRuntimeRole`: in the required mode the
 * owner connection is refused without a reason.
 */
export function runtimeRoleEnv(
  env: ReturnType<typeof loadEnv>,
  label: string,
  ownerConnectionReason?: string,
): ReturnType<typeof loadEnv> {
  const url = runtimeUrlFor(env.DATABASE_URL, label, ownerConnectionReason);
  return url === undefined ? env : { ...env, DATABASE_URL: url, DATABASE_TENANT_CONTEXT: true };
}
