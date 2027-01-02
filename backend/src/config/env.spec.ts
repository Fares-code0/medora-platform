import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { parse } from 'dotenv';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { ConfigService } from './config.service';
import { EnvValidationError, loadEnv, resetEnvForTesting } from './env';
import { envSchema } from './env.schema';

/**
 * The M3.1 verification: "boot with a missing var exits with a readable
 * error naming the var."
 *
 * These specs assert the *message*, not just that something threw. The
 * whole value of fail-fast is the operator reading one line and knowing
 * what to fix; an accurate exception with an unreadable message would
 * pass a weaker test and help nobody at 3am.
 */

const COMPLETE_ENV: Readonly<Record<string, string>> = {
  APP_ENV: 'development',
  CORS_ORIGINS: 'http://localhost:5173',
  DATABASE_URL: 'postgresql://medora:medora@localhost:5432/medora?schema=public',
  REDIS_URL: 'redis://localhost:6379',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'medora-files',
  S3_ACCESS_KEY_ID: 'key',
  S3_SECRET_ACCESS_KEY: 'secret',
  JWT_SECRET: 'a-signing-key-that-is-long-enough-000000',
  COOKIE_DOMAIN: 'localhost',
  APP_PUBLIC_URL: 'http://localhost:5173',
  // base64 for exactly 32 bytes, which is what the schema requires.
  DATA_ENCRYPTION_KEY: 'ZW52ZWxvcGUta2V5LWZvci11bml0LXRlc3RzISEhISE=',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_FROM: 'Medora <no-reply@medora.health>',
};

let original: NodeJS.ProcessEnv;

/** Replaces the process environment wholesale so leakage is impossible. */
function setEnv(overrides: Readonly<Record<string, string | undefined>>): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries({ ...COMPLETE_ENV, ...overrides })) {
    if (value !== undefined) process.env[key] = value;
  }
  resetEnvForTesting();
}

beforeEach(() => {
  original = { ...process.env };
});

afterEach(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, original);
  resetEnvForTesting();
});

describe('PATIENT_APP_MINIMUM_VERSION (#500)', () => {
  it('is optional: unset and empty both mean no minimum', () => {
    setEnv({});
    expect(new ConfigService(loadEnv()).patientAppMinimumVersion).toBeUndefined();

    setEnv({ PATIENT_APP_MINIMUM_VERSION: '' });
    expect(new ConfigService(loadEnv()).patientAppMinimumVersion).toBeUndefined();
  });

  it('accepts a version, normalised to major.minor.patch', () => {
    setEnv({ PATIENT_APP_MINIMUM_VERSION: '1.4.0-beta.2' });
    expect(new ConfigService(loadEnv()).patientAppMinimumVersion).toBe('1.4.0');
  });

  it.each(['1.4', 'v1.4.0', '1.4.x', 'latest', ' ', '1.4.0.1', '99999999999999999999.0.0'])(
    'refuses %j and names the variable',
    (value) => {
      setEnv({ PATIENT_APP_MINIMUM_VERSION: value });
      expect(() => loadEnv()).toThrow(EnvValidationError);
      expect(() => loadEnv()).toThrow(/PATIENT_APP_MINIMUM_VERSION — must be a version such as 1\.4\.0/);
    },
  );
});

describe('loadEnv (RM M3.1)', () => {
  it('accepts a complete environment and applies the documented defaults', () => {
    setEnv({});
    const env = loadEnv();

    expect(env.APP_ENV).toBe('development');
    expect(env.PORT).toBe(3000);
    // API §1.2 — 30 days and 12 hours.
    expect(env.REFRESH_TTL_REMEMBER).toBe(2_592_000);
    expect(env.REFRESH_TTL_DEFAULT).toBe(43_200);
    expect(env.JWT_ACCESS_TTL).toBe(900);
    // The frontend's seeded SecurityPolicySettings.
    expect(env.SECURITY_LOGIN_ATTEMPT_LIMIT).toBe(5);
    expect(env.SECURITY_PASSWORD_EXPIRY_DAYS).toBe(180);
    expect(env.SECURITY_SESSION_TIMEOUT_MINUTES).toBe(60);
    expect(env.SECURITY_TWO_FACTOR_REQUIRED).toBe(false);
    expect(env.SECURITY_SINGLE_SESSION_PER_USER).toBe(false);
    // M6.2 — a backend default, not a transcription (ADR-025).
    expect(env.SECURITY_LOCKOUT_MINUTES).toBe(15);
  });

  it('keeps audit partition deletion OFF unless the value is exactly "true" (fail-safe)', () => {
    setEnv({});
    expect(loadEnv().AUDIT_PARTITION_DROP_ENABLED).toBe(false);
    for (const value of ['', 'TRUE', 'True', '1', 'yes', 'on', 'tru', ' true', 'true ', 'false', 'null']) {
      resetEnvForTesting();
      setEnv({ AUDIT_PARTITION_DROP_ENABLED: value });
      expect(loadEnv().AUDIT_PARTITION_DROP_ENABLED, JSON.stringify(value)).toBe(false);
    }
    resetEnvForTesting();
    setEnv({ AUDIT_PARTITION_DROP_ENABLED: 'true' });
    expect(loadEnv().AUDIT_PARTITION_DROP_ENABLED).toBe(true);
  });

  it('has no staff two-factor start date until one is set, and refuses an unclear one (#404)', () => {
    for (const value of [undefined, '']) {
      resetEnvForTesting();
      setEnv({ SECURITY_STAFF_TWO_FACTOR_START: value });
      expect(loadEnv().SECURITY_STAFF_TWO_FACTOR_START).toBeUndefined();
    }
    resetEnvForTesting();
    setEnv({ SECURITY_STAFF_TWO_FACTOR_START: '2030-01-31T00:00:00+02:00' });
    expect(loadEnv().SECURITY_STAFF_TWO_FACTOR_START).toEqual(new Date('2030-01-30T22:00:00Z'));
    for (const value of ['2030-01-31', '2030-01-31T00:00:00', 'soon', 'false', '0']) {
      resetEnvForTesting();
      setEnv({ SECURITY_STAFF_TWO_FACTOR_START: value });
      expect(() => loadEnv(), value).toThrow(/SECURITY_STAFF_TWO_FACTOR_START/);
    }
  });

  it('names the missing variable in the error message', () => {
    setEnv({ DATABASE_URL: undefined });

    let thrown: unknown;
    try {
      loadEnv();
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(EnvValidationError);
    const message = (thrown as EnvValidationError).message;
    expect(message).toContain('DATABASE_URL');
    expect(message).toContain('Invalid environment configuration');
    // The operator needs the next step, not just the diagnosis.
    expect(message).toContain('backend/.env.example');
  });

  describe('APP_ENV when NODE_ENV=production (#398)', () => {
    it('refuses a missing APP_ENV, and reports it with every other problem', () => {
      setEnv({ NODE_ENV: 'production', APP_ENV: undefined });
      const error = captureError();
      expect(error.issues.map((issue) => issue.variable)).toEqual(['APP_ENV']);
      expect(error.message).toContain('is required when NODE_ENV=production');
      for (const secret of [COMPLETE_ENV['JWT_SECRET'], COMPLETE_ENV['DATABASE_URL'], COMPLETE_ENV['DATA_ENCRYPTION_KEY']]) {
        expect(error.message).not.toContain(secret);
      }

      setEnv({ NODE_ENV: 'production', APP_ENV: undefined, REDIS_URL: undefined });
      expect(captureError().issues.map((issue) => issue.variable)).toEqual(['APP_ENV', 'REDIS_URL']);
    });

    it('does not point at the example file, which would set APP_ENV=development', () => {
      setEnv({ NODE_ENV: 'production', APP_ENV: undefined });
      expect(captureError().message).not.toContain('.env.example');
    });

    it.each(['Production', 'PRODUCTION', ' production '])('refuses a missing APP_ENV with NODE_ENV=%j', (nodeEnv) => {
      setEnv({ NODE_ENV: nodeEnv, APP_ENV: undefined });
      expect(captureError().issues.map((issue) => issue.variable)).toEqual(['APP_ENV']);
    });

    it.each(['', ' ', 'Production', 'prod'])('refuses APP_ENV=%j, with or without NODE_ENV=production', (value) => {
      for (const nodeEnv of ['production', undefined]) {
        setEnv({ NODE_ENV: nodeEnv, APP_ENV: value });
        expect(captureError().issues.map((issue) => issue.variable)).toEqual(['APP_ENV']);
      }
    });

    it.each(['development', 'test'])('accepts an explicit APP_ENV=%s (CI starts the image with test)', (value) => {
      setEnv({ NODE_ENV: 'production', APP_ENV: value });
      expect(loadEnv().APP_ENV).toBe(value);
    });

    it.each([undefined, '', 'development', 'test'])('still defaults to development with NODE_ENV=%s', (nodeEnv) => {
      setEnv({ NODE_ENV: nodeEnv, APP_ENV: undefined });
      expect(loadEnv().APP_ENV).toBe('development');
    });
  });

  it('reports every problem at once rather than one per restart', () => {
    setEnv({ DATABASE_URL: undefined, REDIS_URL: undefined, JWT_SECRET: undefined });

    const error = captureError();
    expect(error.issues.map((issue) => issue.variable).sort()).toEqual([
      'DATABASE_URL',
      'JWT_SECRET',
      'REDIS_URL',
    ]);
  });

  it('rejects a malformed value, not just a missing one', () => {
    setEnv({ DATABASE_URL: 'not-a-url' });
    expect(captureError().message).toContain('DATABASE_URL');
  });

  it('rejects an access token TTL above the 15-minute ceiling (MG §11.1-1)', () => {
    setEnv({ JWT_ACCESS_TTL: '86400' });
    // A 24-hour access token would make the refresh design pointless and
    // nothing else in the system would notice.
    expect(captureError().message).toContain('JWT_ACCESS_TTL');
  });

  it('rejects a signing key short enough to brute force', () => {
    setEnv({ JWT_SECRET: 'short' });
    expect(captureError().message).toContain('JWT_SECRET');
  });

  it('refuses an SMTP host carrying a port or a scheme', () => {
    // nodemailer resolves these as hostnames and fails with ENOTFOUND,
    // which the mailer swallows — so without this the symptom is a 201
    // from registration and an empty mailhog inbox.
    for (const bad of ['localhost:1025', 'mailhog:1025', 'smtp://localhost']) {
      setEnv({ SMTP_HOST: bad });
      expect(captureError().message).toContain('SMTP_HOST');
    }
  });

  it('accepts a bare SMTP host, including the compose service name and IPv6', () => {
    for (const good of ['localhost', 'mailhog', '127.0.0.1', '::1', 'smtp.example.com']) {
      setEnv({ SMTP_HOST: good });
      expect(loadEnv().SMTP_HOST).toBe(good);
    }
  });

  it('reads `false` as false', () => {
    // `z.coerce.boolean()` would read the string 'false' as true, which
    // is the opposite of what anyone writing it means.
    setEnv({ SECURITY_TWO_FACTOR_REQUIRED: 'false' });
    expect(loadEnv().SECURITY_TWO_FACTOR_REQUIRED).toBe(false);

    setEnv({ SECURITY_TWO_FACTOR_REQUIRED: 'true' });
    expect(loadEnv().SECURITY_TWO_FACTOR_REQUIRED).toBe(true);
  });

  it('does not read the .env file', () => {
    // `loadDotenvFile()` is a bootstrap step `main.ts` performs once.
    // If validation re-read the file, anything that re-validated would
    // find the file's values reappearing underneath a deliberately
    // constructed environment — which is exactly what these specs do.
    setEnv({ DATABASE_URL: undefined });

    expect(captureError().issues.map((issue) => issue.variable)).toEqual(['DATABASE_URL']);
  });

  it('memoises, so every caller sees the same environment', () => {
    setEnv({});
    expect(loadEnv()).toBe(loadEnv());
  });
});

describe('the auth envelope key (RM M6.4)', () => {
  it('rejects a key that is not base64 for exactly 32 bytes', () => {
    // AES-256 needs 256 bits. A 44-character passphrase decodes to *some*
    // buffer — `Buffer.from` skips what it does not recognise — so the
    // check re-encodes and compares rather than measuring the result.
    for (const bad of [
      Buffer.alloc(16).toString('base64'),
      Buffer.alloc(48).toString('base64'),
      'a-passphrase-that-is-not-base64-at-all!!!!!!!',
    ]) {
      setEnv({ DATA_ENCRYPTION_KEY: bad });
      expect(captureError().message).toContain('DATA_ENCRYPTION_KEY');
    }
  });

  it('accepts base64 for exactly 32 bytes', () => {
    setEnv({ DATA_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64') });
    expect(() => loadEnv()).not.toThrow();
  });
});

describe('the envelope write format (review finding F2)', () => {
  it('defaults to legacy — the layout every earlier build reads', () => {
    setEnv({});
    expect(loadEnv().DATA_ENCRYPTION_WRITE_FORMAT).toBe('legacy');
  });

  it('accepts keyed only when it is set explicitly', () => {
    setEnv({ DATA_ENCRYPTION_WRITE_FORMAT: 'keyed' });
    expect(loadEnv().DATA_ENCRYPTION_WRITE_FORMAT).toBe('keyed');
  });

  it('refuses any other value, naming the variable', () => {
    setEnv({ DATA_ENCRYPTION_WRITE_FORMAT: 'v2' });
    expect(captureError().message).toContain('DATA_ENCRYPTION_WRITE_FORMAT');
  });
});

describe('previous envelope keys (M37, key rotation)', () => {
  const previousA = Buffer.alloc(32, 4).toString('base64');
  const previousB = Buffer.alloc(32, 5).toString('base64');

  it('defaults to no previous key', () => {
    setEnv({});
    expect(loadEnv().DATA_ENCRYPTION_KEY_PREVIOUS).toEqual([]);
  });

  it('treats an empty value as unset, which is what `DATA_ENCRYPTION_KEY_PREVIOUS=` means', () => {
    setEnv({ DATA_ENCRYPTION_KEY_PREVIOUS: '' });
    expect(loadEnv().DATA_ENCRYPTION_KEY_PREVIOUS).toEqual([]);
  });

  it('parses a comma-separated list, in order, tolerating spaces', () => {
    setEnv({ DATA_ENCRYPTION_KEY_PREVIOUS: ` ${previousA} , ${previousB}` });
    expect(loadEnv().DATA_ENCRYPTION_KEY_PREVIOUS).toEqual([previousA, previousB]);
  });

  it('rejects an entry that is not base64 for exactly 32 bytes, naming its position', () => {
    setEnv({
      DATA_ENCRYPTION_KEY_PREVIOUS: `${previousA},${Buffer.alloc(16).toString('base64')}`,
    });
    const message = captureError().message;
    expect(message).toContain('DATA_ENCRYPTION_KEY_PREVIOUS');
    expect(message).toContain('entry 2');
  });

  it('rejects a repeated entry', () => {
    setEnv({ DATA_ENCRYPTION_KEY_PREVIOUS: `${previousA},${previousA}` });
    expect(captureError().message).toContain('repeats an earlier entry');
  });

  it('rejects the current key listed as a previous one — a rotation that never happened', () => {
    setEnv({
      DATA_ENCRYPTION_KEY_PREVIOUS: `${previousA},${COMPLETE_ENV['DATA_ENCRYPTION_KEY'] ?? ''}`,
    });
    const message = captureError().message;
    expect(message).toContain('DATA_ENCRYPTION_KEY_PREVIOUS');
    expect(message).toContain('is the current DATA_ENCRYPTION_KEY');
  });
});

/** Base64 for 39 bytes — a well-formed DATABASE_CONTEXT_KEY (D-01). */
const CONTEXT_KEY = Buffer.from('a-real-context-signing-key-of-32+bytes!!').toString('base64');

describe('production hardening (RM M3.1)', () => {
  const PRODUCTION = {
    APP_ENV: 'production',
    CRITICAL_ROUTING_CLINICAL_APPROVAL: 'TEST-REFERENCE',
    // #342: verified TLS to PostgreSQL is required here.
    DATABASE_SSL_MODE: 'verify-full',
    DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
    // #341: so is TLS to Redis and object storage.
    REDIS_URL: 'rediss://redis.medora.health:6379',
    S3_ENDPOINT: 'https://s3.medora.health',
    COOKIE_DOMAIN: 'medora.health',
    CORS_ORIGINS: 'https://app.medora.health',
    SMTP_USER: 'mailer',
    SMTP_PASSWORD: 'smtp-secret-value',
    JWT_SECRET: 'a-signing-key-that-is-long-enough-000000',
    APP_PUBLIC_URL: 'https://app.medora.health',
    CLAMAV_HOST: 'clamav',
    DATABASE_TENANT_CONTEXT: 'true',
    DATABASE_CONTEXT_KEY: CONTEXT_KEY,
    // #138: production refuses unattested inline schedules.
    JOBS_DRIVER: 'bullmq',
  } as const;

  it('refuses to start with the example JWT secret', () => {
    setEnv({ ...PRODUCTION, JWT_SECRET: 'replace-me-with-a-generated-secret-padded' });
    const message = captureError().message;
    expect(message).toContain('JWT_SECRET');
    expect(message).toContain('openssl rand');
  });

  it('refuses a refresh cookie scoped to localhost', () => {
    // Scoped to localhost the cookie is never sent to the real origin,
    // so silent refresh fails for every user (ADR-011).
    setEnv({ ...PRODUCTION, COOKIE_DOMAIN: 'localhost' });
    expect(captureError().message).toContain('COOKIE_DOMAIN');
  });

  it('refuses a localhost CORS origin', () => {
    setEnv({ ...PRODUCTION, CORS_ORIGINS: 'https://app.medora.health,http://localhost:5173' });
    expect(captureError().message).toContain('CORS_ORIGINS');
  });

  it('refuses production without the RLS tenant context (§2.15)', () => {
    setEnv({ ...PRODUCTION, DATABASE_TENANT_CONTEXT: undefined });
    expect(captureError().message).toContain('DATABASE_TENANT_CONTEXT');
  });

  it('refuses production without the context signing key (D-01)', () => {
    setEnv({ ...PRODUCTION, DATABASE_CONTEXT_KEY: undefined });
    expect(captureError().message).toContain('DATABASE_CONTEXT_KEY');
  });

  it('refuses the example context signing key in production (D-01)', () => {
    setEnv({ ...PRODUCTION, DATABASE_CONTEXT_KEY: Buffer.from('replace-me-with-openssl-rand-b64').toString('base64') });
    expect(captureError().message).toContain('DATABASE_CONTEXT_KEY');
  });

  it('refuses a context signing key shorter than 32 bytes, anywhere (D-01)', () => {
    setEnv({ DATABASE_CONTEXT_KEY: Buffer.from('too-short').toString('base64') });
    expect(captureError().message).toContain('DATABASE_CONTEXT_KEY');
  });

  it('refuses to run without a malware scan engine (M25.3)', () => {
    setEnv({ ...PRODUCTION, CLAMAV_HOST: undefined });
    expect(captureError().message).toContain('CLAMAV_HOST');
  });

  it('refuses a clamd address carrying a port or a scheme', () => {
    for (const bad of ['clamav:3310', 'tcp://clamav']) {
      setEnv({ CLAMAV_HOST: bad });
      expect(captureError().message).toContain('CLAMAV_HOST');
    }
  });

  it('treats an empty CLAMAV_HOST as unset outside production', () => {
    setEnv({ CLAMAV_HOST: '' });
    expect(loadEnv().CLAMAV_HOST).toBeUndefined();
  });

  it('refuses an unauthenticated SMTP relay', () => {
    setEnv({ ...PRODUCTION, SMTP_USER: undefined });
    expect(captureError().message).toContain('SMTP_USER');
  });

  it('leaves SMTP_USER without SMTP_PASSWORD alone in development (#491)', () => {
    setEnv({ SMTP_USER: 'mailer', SMTP_PASSWORD: undefined });
    expect(loadEnv().SMTP_USER).toBe('mailer');
  });

  it('refuses the example data-encryption key', () => {
    // The example value is base64, so the placeholder text is inside the
    // encoding — the rule decodes before it looks (M6.4).
    setEnv({
      ...PRODUCTION,
      DATA_ENCRYPTION_KEY: Buffer.from('replace-me-with-openssl-rand-b64').toString('base64'),
    });
    const message = captureError().message;
    expect(message).toContain('DATA_ENCRYPTION_KEY');
    expect(message).toContain('openssl rand');
  });

  it('refuses an app URL pointing at localhost', () => {
    // Auth emails link to it. A localhost value in production is a
    // verification link nobody outside the server can open (M6.1).
    setEnv({ ...PRODUCTION, APP_PUBLIC_URL: 'http://localhost:5173' });
    expect(captureError().message).toContain('APP_PUBLIC_URL');
  });

  it('accepts a properly configured production environment', () => {
    setEnv({ ...PRODUCTION, S3_SECRET_ACCESS_KEY: 'a-real-production-key' });
    expect(loadEnv().APP_ENV).toBe('production');
  });

  describe('an AI provider needs the rate limiter (#269)', () => {
    const PROVIDER = { AI_PROVIDER: 'some-provider', AI_API_KEY: 'an-ai-key-value-7731' };
    const READY = { ...PRODUCTION, S3_SECRET_ACCESS_KEY: 'a-real-production-key' };

    it.each([undefined, 'false', '0'])('refuses a configured provider with RATE_LIMIT_ENABLED=%s', (value) => {
      setEnv({ ...READY, ...PROVIDER, RATE_LIMIT_ENABLED: value });
      const error = captureError();
      expect(error.issues.map((issue) => issue.variable)).toEqual(['RATE_LIMIT_ENABLED']);
      expect(error.message).toContain('must be true in production when an AI provider is configured');
      expect(error.message).not.toContain('an-ai-key-value-7731');
    });

    it('starts with the provider and the limiter', () => {
      setEnv({ ...READY, ...PROVIDER, RATE_LIMIT_ENABLED: 'true' });
      expect(loadEnv().RATE_LIMIT_ENABLED).toBe(true);
    });

    // Today's deployments: no provider, and the limiter waits for a verified proxy.
    // Some providers sign in without an API key, so the name alone decides.
    it('refuses a provider that is named without a key', () => {
      setEnv({ ...READY, AI_PROVIDER: 'some-provider' });
      expect(captureError().issues.map((issue) => issue.variable)).toEqual(['RATE_LIMIT_ENABLED']);
    });

    it.each([{}, { AI_PROVIDER: '', AI_API_KEY: '' }, { AI_PROVIDER: ' ' }, { AI_API_KEY: 'k' }])(
      'asks nothing of a deployment without a configured provider (%#)',
      (ai) => {
        setEnv({ ...READY, ...ai });
        expect(new ConfigService(loadEnv()).isAiConfigured).toBe(false);
      },
    );

    it('asks nothing of development or test', () => {
      for (const APP_ENV of ['development', 'test']) {
        setEnv({ APP_ENV, ...PROVIDER });
        expect(loadEnv().RATE_LIMIT_ENABLED).toBe(false);
      }
    });
  });

  it('applies none of these rules outside production', () => {
    // Development ships working defaults on purpose; the cost of that
    // convenience is that they must be impossible to deploy.
    setEnv({ APP_ENV: 'development', JWT_SECRET: 'replace-me-with-a-generated-secret-padded' });
    expect(() => loadEnv()).not.toThrow();
  });
});

describe('the hospital scope shadow switch (Phase 22, opt-in after the resource-safety audit)', () => {
  it('is off when the variable is unset', () => {
    setEnv({});
    expect(loadEnv().HOSPITAL_SCOPE_SHADOW_COMPARISON).toBe(false);
    expect(new ConfigService(loadEnv()).hospitalScopeShadowComparison).toBe(false);
  });

  it.each([
    ['true', true],
    ['1', true],
    ['false', false],
    ['0', false],
  ] as const)('reads an explicit %s as %s', (value, expected) => {
    setEnv({ HOSPITAL_SCOPE_SHADOW_COMPARISON: value });
    expect(loadEnv().HOSPITAL_SCOPE_SHADOW_COMPARISON).toBe(expected);
    expect(new ConfigService(loadEnv()).hospitalScopeShadowComparison).toBe(expected);
  });

  it.each(['yes', 'TRUE', 'on', '', '2'])('refuses %j at startup, naming the variable', (value) => {
    setEnv({ HOSPITAL_SCOPE_SHADOW_COMPARISON: value });
    expect(captureError().message).toContain('HOSPITAL_SCOPE_SHADOW_COMPARISON');
  });

  it('stays off in production when unset — production rules do not enable it', () => {
    // Same production fixture as 'production hardening (RM M3.1)'.
    setEnv({
      APP_ENV: 'production',
      CRITICAL_ROUTING_CLINICAL_APPROVAL: 'TEST-REFERENCE',
      // #342: verified TLS to PostgreSQL is required here.
      DATABASE_SSL_MODE: 'verify-full',
      DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
      // #341: so is TLS to Redis and object storage.
      REDIS_URL: 'rediss://redis.medora.health:6379',
      S3_ENDPOINT: 'https://s3.medora.health',
      COOKIE_DOMAIN: 'medora.health',
      CORS_ORIGINS: 'https://app.medora.health',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'smtp-secret-value',
      JWT_SECRET: 'a-signing-key-that-is-long-enough-000000',
      APP_PUBLIC_URL: 'https://app.medora.health',
      CLAMAV_HOST: 'clamav',
      DATABASE_TENANT_CONTEXT: 'true',
      DATABASE_CONTEXT_KEY: CONTEXT_KEY,
      JOBS_DRIVER: 'bullmq',
    });
    expect(loadEnv().HOSPITAL_SCOPE_SHADOW_COMPARISON).toBe(false);
  });
});

describe('the hospital scope shadow bounds (C1, #26)', () => {
  it('defaults to 4 in flight and a 250 ms statement timeout', () => {
    setEnv({});
    expect(new ConfigService(loadEnv()).hospitalScopeShadowLimits).toEqual({
      maxInFlight: 4,
      statementTimeoutMs: 250,
    });
  });

  it('reads explicit values', () => {
    setEnv({
      HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT: '2',
      HOSPITAL_SCOPE_SHADOW_STATEMENT_TIMEOUT_MS: '500',
    });
    expect(new ConfigService(loadEnv()).hospitalScopeShadowLimits).toEqual({
      maxInFlight: 2,
      statementTimeoutMs: 500,
    });
  });

  it.each(['0', '-1', '9', '1.5', 'many'])(
    'refuses an in-flight cap of %j (below the pool size, at least one)',
    (value) => {
      setEnv({ HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT: value });
      expect(captureError().message).toContain('HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT');
    },
  );

  it.each(['0', '9', '5001', 'soon'])('refuses a statement timeout of %j', (value) => {
    setEnv({ HOSPITAL_SCOPE_SHADOW_STATEMENT_TIMEOUT_MS: value });
    expect(captureError().message).toContain('HOSPITAL_SCOPE_SHADOW_STATEMENT_TIMEOUT_MS');
  });
});

describe('the shadow cannot hold the whole pool (#57)', () => {
  const env = (inFlight: string, pool: string, on = 'true') =>
    setEnv({
      HOSPITAL_SCOPE_SHADOW_COMPARISON: on,
      HOSPITAL_SCOPE_SHADOW_MAX_IN_FLIGHT: inFlight,
      DATABASE_POOL_MAX: pool,
    });

  it.each([
    ['4', '4'],
    ['8', '3'],
  ])('refuses %s in flight on a pool of %s', (inFlight, pool) => {
    env(inFlight, pool);
    expect(captureError().message).toContain('could hold every pooled connection');
  });

  it('accepts a cap below the pool, and any pool while the comparison is off', () => {
    env('4', '5');
    expect(loadEnv().DATABASE_POOL_MAX).toBe(5);
    env('4', '1', 'false');
    expect(loadEnv().DATABASE_POOL_MAX).toBe(1);
  });
});

describe('the link-code HMAC secret (R-18, #80)', () => {
  it('is optional: unset and empty both read as unset', () => {
    setEnv({});
    expect(loadEnv().LINK_CODE_HMAC_SECRET).toBeUndefined();
    setEnv({ LINK_CODE_HMAC_SECRET: '' });
    expect(loadEnv().LINK_CODE_HMAC_SECRET).toBeUndefined();
  });

  it('refuses a secret shorter than 32 characters', () => {
    setEnv({ LINK_CODE_HMAC_SECRET: 'too-short' });
    expect(captureError().message).toContain('LINK_CODE_HMAC_SECRET');
  });

  it('refuses the example placeholder in production', () => {
    setEnv({
      APP_ENV: 'production',
      CRITICAL_ROUTING_CLINICAL_APPROVAL: 'TEST-REFERENCE',
      // #342: verified TLS to PostgreSQL is required here.
      DATABASE_SSL_MODE: 'verify-full',
      DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
      // #341: so is TLS to Redis and object storage.
      REDIS_URL: 'rediss://redis.medora.health:6379',
      S3_ENDPOINT: 'https://s3.medora.health',
      COOKIE_DOMAIN: 'medora.health',
      CORS_ORIGINS: 'https://app.medora.health',
      SMTP_USER: 'mailer',
      SMTP_PASSWORD: 'smtp-secret-value',
      JWT_SECRET: 'a-signing-key-that-is-long-enough-000000',
      APP_PUBLIC_URL: 'https://app.medora.health',
      CLAMAV_HOST: 'clamav',
      DATABASE_TENANT_CONTEXT: 'true',
      LINK_CODE_HMAC_SECRET: 'replace-me-with-a-generated-secret-padded',
    });
    expect(captureError().message).toContain('LINK_CODE_HMAC_SECRET');
  });
});

describe('the per-user rate limits (#78)', () => {
  it('defaults the four booking routes to 5 / 10 / 5 / 10 per 60 s and the link bucket to 10 per 60 s', () => {
    setEnv({});
    const env = loadEnv();
    expect(env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX).toBe(5);
    expect(env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX).toBe(10);
    expect(env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX).toBe(5);
    expect(env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX).toBe(10);
    expect(env.RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS).toBe(60);
    expect(env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_WINDOW_SECONDS).toBe(60);
    expect(env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_WINDOW_SECONDS).toBe(60);
    expect(env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_WINDOW_SECONDS).toBe(60);
    expect(env.RATE_LIMIT_PATIENT_BOOKING_MAX).toBeUndefined();
    expect(env.RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS).toBeUndefined();
    expect(env.RATE_LIMIT_ACCOUNT_LINK_MAX).toBe(10);
    expect(env.RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS).toBe(60);
  });

  it.each([
    'RATE_LIMIT_PATIENT_BOOKING_CREATE',
    'RATE_LIMIT_PATIENT_BOOKING_CANCEL',
    'RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST',
    'RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW',
  ])('accepts and refuses %s_MAX / _WINDOW_SECONDS like the other limits', (prefix) => {
    setEnv({ [`${prefix}_MAX`]: '7', [`${prefix}_WINDOW_SECONDS`]: '90' });
    const env = loadEnv() as unknown as Record<string, number>;
    expect(env[`${prefix}_MAX`]).toBe(7);
    expect(env[`${prefix}_WINDOW_SECONDS`]).toBe(90);
    for (const value of ['0', '-1', 'lots']) {
      setEnv({ [`${prefix}_MAX`]: value });
      expect(captureError().message).toContain(`${prefix}_MAX`);
    }
  });

  it('still accepts the retired shared booking variables so an existing deployment boots', () => {
    setEnv({ RATE_LIMIT_PATIENT_BOOKING_MAX: '3', RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS: '120' });
    const env = loadEnv();
    expect(env.RATE_LIMIT_PATIENT_BOOKING_MAX).toBe(3);
    // ...and they do not touch the per-route values.
    expect(env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX).toBe(5);
    expect(env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX).toBe(10);
  });
});

describe('the patient_directory_search limit', () => {
  it('defaults to 100 per hour, and refuses a non-positive max', () => {
    setEnv({});
    const env = loadEnv();
    expect(env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX).toBe(100);
    expect(env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_WINDOW_SECONDS).toBe(3600);
    setEnv({ RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX: '0' });
    expect(captureError().message).toContain('RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX');
  });
});

describe('the patient_message limit (#203)', () => {
  it('defaults to 20 per 60 s, and refuses a non-positive max', () => {
    setEnv({});
    const env = loadEnv();
    expect(env.RATE_LIMIT_PATIENT_MESSAGE_MAX).toBe(20);
    expect(env.RATE_LIMIT_PATIENT_MESSAGE_WINDOW_SECONDS).toBe(60);
    setEnv({ RATE_LIMIT_PATIENT_MESSAGE_MAX: '0' });
    expect(captureError().message).toContain('RATE_LIMIT_PATIENT_MESSAGE_MAX');
  });
});

describe('the patient_ai_thread limit (#269)', () => {
  it('defaults to 10 per 60 s without any variable set', () => {
    setEnv({});
    const env = loadEnv();
    expect(env.RATE_LIMIT_PATIENT_AI_THREAD_MAX).toBe(10);
    expect(env.RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS).toBe(60);
  });

  it('reads the two variables and refuses a non-positive max', () => {
    setEnv({ RATE_LIMIT_PATIENT_AI_THREAD_MAX: '4', RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS: '120' });
    const env = loadEnv();
    expect(env.RATE_LIMIT_PATIENT_AI_THREAD_MAX).toBe(4);
    expect(env.RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS).toBe(120);
    setEnv({ RATE_LIMIT_PATIENT_AI_THREAD_MAX: '0' });
    expect(captureError().message).toContain('RATE_LIMIT_PATIENT_AI_THREAD_MAX');
  });

  it.each(['PATIENT_AI', 'AI_DOCTOR', 'AI_DOCTOR_THREAD'] as const)(
    'RATE_LIMIT_%s_* defaults to 20 per 60 s and refuses a non-positive max',
    (name) => {
      setEnv({});
      const env = loadEnv();
      expect(env[`RATE_LIMIT_${name}_MAX`]).toBe(20);
      expect(env[`RATE_LIMIT_${name}_WINDOW_SECONDS`]).toBe(60);
      setEnv({ [`RATE_LIMIT_${name}_MAX`]: '0' });
      expect(captureError().message).toContain(`RATE_LIMIT_${name}_MAX`);
    },
  );

  it('RATE_LIMIT_ENABLED unset is false: the boot contract needs no new variable', () => {
    setEnv({});
    expect(loadEnv().RATE_LIMIT_ENABLED).toBe(false);
  });
});

describe('the protected fallback partition (#100)', () => {
  const productionEnv = {
    APP_ENV: 'production',
    CRITICAL_ROUTING_CLINICAL_APPROVAL: 'TEST-REFERENCE',
    // #342: verified TLS to PostgreSQL is required here.
    DATABASE_SSL_MODE: 'verify-full',
    DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
    // #341: so is TLS to Redis and object storage.
    REDIS_URL: 'rediss://redis.medora.health:6379',
    S3_ENDPOINT: 'https://s3.medora.health',
    COOKIE_DOMAIN: 'medora.health',
    CORS_ORIGINS: 'https://app.medora.health',
    SMTP_USER: 'mailer',
    SMTP_PASSWORD: 'smtp-secret-value',
    APP_PUBLIC_URL: 'https://app.medora.health',
    CLAMAV_HOST: 'clamav',
    DATABASE_TENANT_CONTEXT: 'true',
    LINK_CODE_HMAC_SECRET: 'a-generated-link-code-secret-0000000000',
  };

  it('defaults to one instance in partition mode, and says it was not set', () => {
    setEnv({});
    const env = loadEnv();
    expect(env.RATE_LIMIT_MAX_INSTANCES).toBeUndefined();
    expect(env.RATE_LIMIT_PROTECTED_FALLBACK).toBe('partition');
    expect(new ConfigService(env).rateLimitFallback).toEqual({
      maxInstances: 1,
      explicit: false,
      mode: 'partition',
    });
  });

  it('treats an empty fallback mode as not set (review L6)', () => {
    setEnv({ RATE_LIMIT_PROTECTED_FALLBACK: '' });
    expect(loadEnv().RATE_LIMIT_PROTECTED_FALLBACK).toBe('partition');
  });

  it('parses an explicit count and the refuse mode', () => {
    setEnv({ RATE_LIMIT_MAX_INSTANCES: '3', RATE_LIMIT_PROTECTED_FALLBACK: 'refuse' });
    expect(new ConfigService(loadEnv()).rateLimitFallback).toEqual({
      maxInstances: 3,
      explicit: true,
      mode: 'refuse',
    });
  });

  it('reads an empty RATE_LIMIT_MAX_INSTANCES (the .env.example line) as not set', () => {
    setEnv({ RATE_LIMIT_MAX_INSTANCES: '' });
    expect(new ConfigService(loadEnv()).rateLimitFallback.explicit).toBe(false);
  });

  it.each(['0', '-1', '65', 'many'])('refuses RATE_LIMIT_MAX_INSTANCES=%j', (value) => {
    setEnv({ RATE_LIMIT_MAX_INSTANCES: value });
    expect(captureError().message).toContain('RATE_LIMIT_MAX_INSTANCES');
  });

  it('refuses an unknown fallback mode', () => {
    setEnv({ RATE_LIMIT_PROTECTED_FALLBACK: 'open' });
    expect(captureError().message).toContain('RATE_LIMIT_PROTECTED_FALLBACK');
  });

  it.each([
    'RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX',
    'RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX',
    'RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX',
    'RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX',
    'RATE_LIMIT_ACCOUNT_LINK_MAX',
    'RATE_LIMIT_PATIENT_AI_MAX',
    'RATE_LIMIT_PATIENT_AI_THREAD_MAX',
    'RATE_LIMIT_AI_DOCTOR_MAX',
    'RATE_LIMIT_AI_DOCTOR_THREAD_MAX',
    'RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX',
    'RATE_LIMIT_PATIENT_MESSAGE_MAX',
  ])(
    'refuses more instances than %s',
    (variable) => {
      setEnv({ RATE_LIMIT_MAX_INSTANCES: '6', [variable]: '5' });
      const message = captureError().message;
      expect(message).toContain('RATE_LIMIT_MAX_INSTANCES');
      expect(message).toContain(variable);
    },
  );

  it('accepts instances equal to both maxima', () => {
    setEnv({
      RATE_LIMIT_MAX_INSTANCES: '5',
      RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX: '5',
      RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX: '5',
      RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX: '5',
      RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX: '5',
      RATE_LIMIT_ACCOUNT_LINK_MAX: '5',
    });
    expect(loadEnv().RATE_LIMIT_MAX_INSTANCES).toBe(5);
  });

  it('does not require it in production', () => {
    setEnv(productionEnv);
    let message = '';
    try {
      loadEnv();
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).not.toContain('RATE_LIMIT_MAX_INSTANCES');
  });
});

describe('the database pool bounds (OPS-03)', () => {
  const keys = [
    'DATABASE_POOL_MAX',
    'DATABASE_CONNECTION_TIMEOUT_MS',
    'DATABASE_IDLE_TIMEOUT_MS',
    'DATABASE_STATEMENT_TIMEOUT_MS',
    'DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS',
  ] as const;

  it('defaults to a pool of 10, no statement ceiling, and is optional in production', () => {
    setEnv({});
    const env = loadEnv();
    expect(keys.map((k) => env[k])).toEqual([10, 5_000, 30_000, 0, 60_000]);
  });

  it('defaults the ADR-057 knobs to today’s behaviour: no recycling, no keepalive, medora-api', () => {
    setEnv({});
    const env = loadEnv();
    expect(env.DATABASE_POOL_MAX_LIFETIME_SECONDS).toBe(0);
    expect(env.DATABASE_KEEPALIVE).toBe(false);
    expect(env.DATABASE_KEEPALIVE_INITIAL_DELAY_MS).toBe(10_000);
    expect(env.DATABASE_APPLICATION_NAME).toBe('medora-api');
  });

  it('reads explicit values and allows 0 to disable a server timeout', () => {
    setEnv({
      DATABASE_POOL_MAX: '20',
      DATABASE_STATEMENT_TIMEOUT_MS: '0',
      DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS: '0',
    });
    const env = loadEnv();
    expect(env.DATABASE_POOL_MAX).toBe(20);
    expect(env.DATABASE_STATEMENT_TIMEOUT_MS).toBe(0);
    expect(env.DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS).toBe(0);
  });

  it.each([
    ['DATABASE_POOL_MAX', '0'],
    ['DATABASE_POOL_MAX', '201'],
    ['DATABASE_POOL_MAX', '2.5'],
    ['DATABASE_POOL_MAX', 'lots'],
    ['DATABASE_CONNECTION_TIMEOUT_MS', '99'],
    ['DATABASE_IDLE_TIMEOUT_MS', '10'],
    ['DATABASE_STATEMENT_TIMEOUT_MS', '-1'],
    ['DATABASE_STATEMENT_TIMEOUT_MS', 'soon'],
    ['DATABASE_IDLE_IN_TRANSACTION_TIMEOUT_MS', '3600001'],
    ['DATABASE_POOL_MAX_LIFETIME_SECONDS', '-1'],
    ['DATABASE_POOL_MAX_LIFETIME_SECONDS', '86401'],
    ['DATABASE_KEEPALIVE', 'sometimes'],
    ['DATABASE_APPLICATION_NAME', 'has space'],
    ['DATABASE_APPLICATION_NAME', 'x'.repeat(64)],
  ])('refuses %s=%j', (key, value) => {
    setEnv({ [key]: value });
    expect(captureError().message).toContain(key);
  });
});

describe('LINK_CODE_SPENT_RETENTION_DAYS (#87)', () => {
  it('is unset by default and when empty: spent link codes are kept', () => {
    setEnv({});
    expect(loadEnv().LINK_CODE_SPENT_RETENTION_DAYS).toBeUndefined();
    expect(new ConfigService(loadEnv()).linkCodeSpentRetentionDays).toBeNull();

    setEnv({ LINK_CODE_SPENT_RETENTION_DAYS: '' });
    expect(loadEnv().LINK_CODE_SPENT_RETENTION_DAYS).toBeUndefined();
  });

  it('reads a positive integer up to 3650', () => {
    setEnv({ LINK_CODE_SPENT_RETENTION_DAYS: '30' });
    expect(new ConfigService(loadEnv()).linkCodeSpentRetentionDays).toBe(30);
    setEnv({ LINK_CODE_SPENT_RETENTION_DAYS: '3650' });
    expect(loadEnv().LINK_CODE_SPENT_RETENTION_DAYS).toBe(3650);
  });

  it.each(['0', '-1', '1.5', 'abc', '3651'])('refuses %s at boot', (value) => {
    setEnv({ LINK_CODE_SPENT_RETENTION_DAYS: value });
    expect(captureError().message).toContain('LINK_CODE_SPENT_RETENTION_DAYS');
  });
});

describe('.env.example (RM M3.2)', () => {
  it('is itself a valid environment', () => {
    // The classic rot: the schema gains a required variable and the
    // example file does not, so the documented one-step setup stops
    // working. Parsing the real file here makes that impossible.
    const parsed = parse(readFileSync(resolve(process.cwd(), '.env.example')));
    setEnv({ ...COMPLETE_ENV, ...parsed });

    expect(() => loadEnv()).not.toThrow();
  });

  it('documents every variable the schema declares', () => {
    const parsed = parse(readFileSync(resolve(process.cwd(), '.env.example')));
    const documented = new Set(Object.keys(parsed));
    // Retired variables are still accepted by the schema (so an existing
    // deployment boots) but are deliberately NOT set in the example: copying
    // it must not trigger the retired-variable boot warning. They are
    // documented in comments there (see the next test).
    const retired = ['RATE_LIMIT_PATIENT_BOOKING_MAX', 'RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS'];
    const declared = Object.keys(envSchema.shape).filter((key) => !retired.includes(key));

    // A variable that exists in the schema but not the example is one a
    // developer can only discover by reading source.
    expect(declared.filter((key) => !documented.has(key))).toEqual([]);
    for (const key of retired) expect(documented.has(key)).toBe(false);
    const raw = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');
    for (const key of retired) expect(raw).toContain(key);
  });

  it('carries no real secret', () => {
    const raw = readFileSync(resolve(process.cwd(), '.env.example'), 'utf8');

    // Whatever is committed here must be inert. The two credential-shaped
    // values are placeholders the production rules actively reject.
    expect(raw).toContain('JWT_SECRET=replace-me');
    expect(raw).toContain('S3_SECRET_ACCESS_KEY=medora-dev-secret');
    expect(raw).toMatch(/^SMS_API_KEY=\s*$/m);
    expect(raw).toMatch(/^AI_API_KEY=\s*$/m);
  });
});

function captureError(): EnvValidationError {
  try {
    loadEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) return error;
    throw error;
  }
  throw new Error('Expected loadEnv() to throw an EnvValidationError');
}

describe('background-job topology guard (#138)', () => {
  const PRODUCTION = {
    APP_ENV: 'production',
    CRITICAL_ROUTING_CLINICAL_APPROVAL: 'TEST-REFERENCE',
    // #342: verified TLS to PostgreSQL is required here.
    DATABASE_SSL_MODE: 'verify-full',
    DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
    // #341: so is TLS to Redis and object storage.
    REDIS_URL: 'rediss://redis.medora.health:6379',
    S3_ENDPOINT: 'https://s3.medora.health',
    COOKIE_DOMAIN: 'medora.health',
    CORS_ORIGINS: 'https://app.medora.health',
    SMTP_USER: 'mailer',
    SMTP_PASSWORD: 'smtp-secret-value',
    JWT_SECRET: 'a-signing-key-that-is-long-enough-000000',
    APP_PUBLIC_URL: 'https://app.medora.health',
    CLAMAV_HOST: 'clamav',
    DATABASE_TENANT_CONTEXT: 'true',
    DATABASE_CONTEXT_KEY: CONTEXT_KEY,
    S3_SECRET_ACCESS_KEY: 'a-real-production-key',
  } as const;

  // Staging also refuses development services (ADR-056); production does not.
  const STAGING_SERVICES = { SMTP_HOST: 'smtp.staging.example', S3_ENDPOINT: 'https://s3.staging.example' };

  // [APP_ENV, JOBS_ENABLED, JOBS_DRIVER, JOBS_INLINE_SINGLE_INSTANCE, refused]
  const matrix: readonly (readonly [string, string, string, string | undefined, boolean])[] = [
    ['production', 'true', 'inline', undefined, true],
    ['production', 'true', 'inline', 'false', true],
    ['production', 'true', 'inline', 'true', false],
    ['production', 'true', 'bullmq', undefined, false],
    ['production', 'true', 'bullmq', 'true', false],
    ['production', 'false', 'inline', undefined, false],
    ['production', 'false', 'bullmq', undefined, false],
    // ADR-056: staging runs the production topology rule.
    ['staging', 'true', 'inline', undefined, true],
    ['staging', 'true', 'inline', 'true', false],
    ['staging', 'true', 'bullmq', undefined, false],
    ['staging', 'false', 'inline', undefined, false],
    ['development', 'true', 'inline', undefined, false],
    ['test', 'false', 'inline', undefined, false],
  ];

  it.each(matrix)(
    '%s JOBS_ENABLED=%s JOBS_DRIVER=%s declared=%s -> refused=%s',
    (appEnv, enabled, driver, declared, refused) => {
      setEnv({
        ...(appEnv === 'production' || appEnv === 'staging' ? { ...PRODUCTION, APP_ENV: appEnv, ...(appEnv === 'staging' ? STAGING_SERVICES : {}) } : { APP_ENV: appEnv }),
        JOBS_ENABLED: enabled,
        JOBS_DRIVER: driver,
        JOBS_INLINE_SINGLE_INSTANCE: declared,
      });

      if (refused) {
        const message = captureError().message;
        expect(message).toContain('JOBS_DRIVER');
        expect(message).toContain('JOBS_DRIVER=bullmq');
        expect(message).toContain('JOBS_INLINE_SINGLE_INSTANCE=true');
        expect(message).toContain('JOBS_ENABLED=false');
      } else {
        expect(loadEnv().JOBS_DRIVER).toBe(driver);
      }
    },
  );

  it('defaults the declaration to false and exposes it on ConfigService', () => {
    setEnv({});
    expect(loadEnv().JOBS_INLINE_SINGLE_INSTANCE).toBe(false);
    setEnv({ JOBS_INLINE_SINGLE_INSTANCE: 'true' });
    expect(new ConfigService(loadEnv()).jobsInlineSingleInstance).toBe(true);
  });
});

describe('the AI gateway resilience settings (M-8)', () => {
  it('defaults to safe, bounded values', () => {
    setEnv({});
    const config = new ConfigService(loadEnv());
    expect(config.aiGatewayResilience).toEqual({
      deadlineMs: 120_000,
      firstTokenTimeoutMs: 20_000,
      maxRetries: 2,
      retryBaseDelayMs: 250,
      retryMaxDelayMs: 4_000,
      breakerFailureThreshold: 5,
      breakerCooldownMs: 30_000,
    });
    expect(config.env.AI_DOCTOR_MAX_CONCURRENT_GENERATIONS).toBe(2);
    expect(config.env.RATE_LIMIT_AI_DOCTOR_MAX).toBe(20);
    expect(config.env.RATE_LIMIT_AI_DOCTOR_WINDOW_SECONDS).toBe(60);
  });

  it('accepts zero retries', () => {
    setEnv({ AI_GATEWAY_MAX_RETRIES: '0' });
    expect(new ConfigService(loadEnv()).aiGatewayResilience.maxRetries).toBe(0);
  });

  it.each([
    ['AI_GATEWAY_MAX_RETRIES', '6'],
    ['AI_GATEWAY_DEADLINE_MS', '0'],
    ['AI_GATEWAY_BREAKER_FAILURE_THRESHOLD', '0'],
    ['AI_DOCTOR_MAX_CONCURRENT_GENERATIONS', '0'],
  ])('refuses %s=%j', (variable, value) => {
    setEnv({ [variable]: value });
    expect(captureError().message).toContain(variable);
  });

  it('refuses a first-token timeout longer than the deadline', () => {
    setEnv({ AI_GATEWAY_DEADLINE_MS: '5000', AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS: '6000' });
    expect(captureError().message).toContain('AI_GATEWAY_FIRST_TOKEN_TIMEOUT_MS');
  });

  it('refuses a base backoff above the max backoff', () => {
    setEnv({ AI_GATEWAY_RETRY_BASE_DELAY_MS: '5000', AI_GATEWAY_RETRY_MAX_DELAY_MS: '1000' });
    expect(captureError().message).toContain('AI_GATEWAY_RETRY_BASE_DELAY_MS');
  });
});
