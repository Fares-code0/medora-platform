import { Logger } from '@nestjs/common';
import { Client } from 'pg';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { EnvValidationError, loadEnv, resetEnvForTesting } from '../src/config/env';
import { productionEnvSchema } from '../src/config/env.schema';
import { installContextKey } from './support/context-key';
import { PrismaService } from '../src/shared/database/prisma.service';

/**
 * ADR-056 — the application refuses to start in `APP_ENV=staging` on an
 * unsafe configuration, with a message that carries no secret.
 *
 * Three layers, each with a control that must NOT refuse:
 *  1. the environment contract (no database needed);
 *  2. an unreachable database (the driver error must not leak the URL);
 *  3. a real database reached as the owner (bypasses RLS) — refused in
 *     staging, only warned in development; reached as the restricted
 *     runtime role (`E2E_RUNTIME_DATABASE_URL`, set by the harness) — boots.
 */

const PASSWORD = 'Sup3r-Secret-Db-Password-7731';
const JWT = 'a-real-staging-signing-key-0123456789abcdef';
const CONTEXT_KEY = process.env['DATABASE_CONTEXT_KEY'] ?? '';

const GOOD_STAGING: Record<string, string> = {
  APP_ENV: 'staging',
  CORS_ORIGINS: 'https://staging.medora.health',
  DATABASE_URL: `postgresql://medora_rt:${PASSWORD}@127.0.0.1:1/medora?schema=public`,
  REDIS_URL: 'rediss://redis.staging.medora.health:6379',
  S3_ENDPOINT: 'https://s3.staging.medora.health',
  S3_REGION: 'eu-central-1',
  S3_BUCKET: 'medora-staging',
  S3_ACCESS_KEY_ID: 'staging-key',
  S3_SECRET_ACCESS_KEY: 'a-real-staging-object-store-secret',
  JWT_SECRET: JWT,
  COOKIE_DOMAIN: 'staging.medora.health',
  APP_PUBLIC_URL: 'https://staging.medora.health',
  DATA_ENCRYPTION_KEY: 'ZW52ZWxvcGUta2V5LWZvci11bml0LXRlc3RzISEhISE=',
  SMTP_HOST: 'smtp.staging.medora.health',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'smtp-secret-value',
  SMTP_FROM: 'Medora <no-reply@medora.health>',
  CLAMAV_HOST: 'clamav',
  CRITICAL_ROUTING_CLINICAL_APPROVAL: 'CLIN-2026-0417',
  DATABASE_TENANT_CONTEXT: 'true',
  DATABASE_CONTEXT_KEY: CONTEXT_KEY,
  JOBS_DRIVER: 'bullmq',
  DATABASE_CONNECTION_TIMEOUT_MS: '1000',
  // #342: staging requires verified TLS to PostgreSQL.
  DATABASE_SSL_MODE: 'verify-full',
  DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
};

const SECRETS = [PASSWORD, JWT, 'smtp-secret-value', 'a-real-staging-object-store-secret', CONTEXT_KEY];

let original: NodeJS.ProcessEnv;

beforeEach(() => {
  original = { ...process.env };
  vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});
afterEach(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, original);
  resetEnvForTesting();
  vi.restoreAllMocks();
});

function replaceEnv(values: Record<string, string>): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, values);
  resetEnvForTesting();
}

/**
 * The staging environment is validated with TLS required (#342), then — for
 * these database-contact checks only — connected without TLS: the CI PostgreSQL
 * service offers none. What is under test here is the RLS/owner boot check, not
 * transport; verified TLS on the wire is proven in src/config/database-tls.spec.ts.
 */
function service(values: Record<string, string>): PrismaService {
  return new PrismaService(new ConfigService({ ...productionEnvSchema.parse(values), DATABASE_SSL_MODE: 'disable' }));
}

async function rejection(promise: Promise<unknown>): Promise<Error> {
  try {
    await promise;
  } catch (error) {
    return error as Error;
  }
  throw new Error('expected a refusal, but the service started');
}

describe('staging boot refuses unsafe configuration (ADR-056)', () => {
  it('refuses a development-shaped environment without echoing any value', () => {
    replaceEnv({
      ...GOOD_STAGING,
      CORS_ORIGINS: 'http://localhost:5173',
      APP_PUBLIC_URL: 'http://localhost:5173',
      JWT_SECRET: 'replace-me-with-a-generated-secret-0000',
      DATABASE_TENANT_CONTEXT: 'false',
    });
    let error: unknown;
    try {
      loadEnv();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EnvValidationError);
    const message = (error as Error).message;
    for (const variable of ['CORS_ORIGINS', 'APP_PUBLIC_URL', 'JWT_SECRET', 'DATABASE_TENANT_CONTEXT']) {
      expect(message).toContain(variable);
    }
    for (const secret of [...SECRETS, 'replace-me-with-a-generated-secret-0000']) {
      expect(message).not.toContain(secret);
    }
  });

  it('control: a good staging environment loads', () => {
    replaceEnv(GOOD_STAGING);
    expect(loadEnv().APP_ENV).toBe('staging');
  });

  // #342: no plaintext, no unverified TLS, no TLS settings in the URL.
  it.each([
    ['plaintext', { DATABASE_SSL_MODE: 'disable' }, 'DATABASE_SSL_MODE'],
    ['TLS mode unset', { DATABASE_SSL_MODE: undefined }, 'DATABASE_SSL_MODE'],
    ['no CA bundle', { DATABASE_SSL_CA_FILE: undefined }, 'DATABASE_SSL_CA_FILE'],
    [
      'a TLS override in the URL',
      { DATABASE_URL: `postgresql://medora_rt:${PASSWORD}@db.staging.medora.health:5432/medora?sslmode=no-verify` },
      'DATABASE_URL',
    ],
  ] as const)('refuses %s, secret-free', (_label, overrides, variable) => {
    const values: Record<string, string> = { ...GOOD_STAGING };
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete values[key];
      else values[key] = value;
    }
    replaceEnv(values);
    let error: unknown;
    try {
      loadEnv();
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(EnvValidationError);
    expect((error as Error).message).toContain(variable);
    for (const secret of SECRETS) expect((error as Error).message).not.toContain(secret);
  });

  it('an unreachable database refuses with a message that cannot carry the connection string', async () => {
    const error = await rejection(service(GOOD_STAGING).onModuleInit());
    expect(error.message).toMatch(/^Staging boot checks failed: could not connect/);
    for (const secret of SECRETS) expect(error.message).not.toContain(secret);
    expect(error.message).not.toContain('127.0.0.1');
  }, 30_000);

  it('control: the same unreachable database in development keeps the driver error', async () => {
    const dev = { ...GOOD_STAGING, APP_ENV: 'development' };
    await expect(service(dev).onModuleInit()).rejects.toBeInstanceOf(Error);
  }, 30_000);

  it('refuses a connection that bypasses Row-Level Security (owner role), secret-free', async () => {
    const url = process.env['DATABASE_URL'] ?? '';
    const prisma = service({ ...GOOD_STAGING, DATABASE_URL: url });
    const error = await rejection(prisma.onModuleInit());
    await prisma.$disconnect().catch(() => undefined);
    expect(error.message).toContain('bypasses Row-Level Security');
    expect(error.message).not.toContain('postgresql://');
    for (const secret of SECRETS) expect(error.message).not.toContain(secret);
  }, 30_000);

  it('control: development starts on the owner role with only a warning', async () => {
    const url = process.env['DATABASE_URL'] ?? '';
    const prisma = service({ ...GOOD_STAGING, APP_ENV: 'development', DATABASE_URL: url, DATABASE_TENANT_CONTEXT: 'false' });
    await expect(prisma.onModuleInit()).resolves.toBeUndefined();
    await prisma.$disconnect();
  }, 30_000);

  it.runIf(process.env['E2E_RUNTIME_DATABASE_URL'] !== undefined)(
    'control: staging boots as the restricted runtime role on PostgreSQL >= 16 with migrations applied',
    async () => {
      // What an operator does with prisma/roles/provision-context-key.sql.
      const owner = new Client({ connectionString: process.env['DATABASE_URL'] });
      await owner.connect();
      try {
        await installContextKey(owner);
      } finally {
        await owner.end();
      }
      const prisma = service({ ...GOOD_STAGING, DATABASE_URL: process.env['E2E_RUNTIME_DATABASE_URL'] ?? '' });
      await expect(prisma.onModuleInit()).resolves.toBeUndefined();
      await prisma.$disconnect();
    },
    30_000,
  );
});
