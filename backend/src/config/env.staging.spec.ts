import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EnvValidationError, loadEnv, resetEnvForTesting } from './env';
import { isLoopbackHost } from './env.schema';

/**
 * ADR-056 — `APP_ENV=staging` runs the production rules plus the staging-only
 * rules. Every case replaces the whole process environment, as `env.spec.ts`
 * does, and asserts both that the right variable is named and that no secret
 * value reaches the message.
 */

const CONTEXT_KEY = Buffer.from('a-real-context-signing-key-of-32+bytes!!').toString('base64');
const JWT = 'a-real-staging-signing-key-0123456789abcdef';
const S3_SECRET = 'a-real-staging-object-store-secret';

const STAGING: Readonly<Record<string, string>> = {
  APP_ENV: 'staging',
  // #342: verified TLS to PostgreSQL is required here.
  DATABASE_SSL_MODE: 'verify-full',
  DATABASE_SSL_CA_FILE: '/run/secrets/medora-db-ca.pem',
  CORS_ORIGINS: 'https://staging.medora.health',
  DATABASE_URL: 'postgresql://medora_rt:an-unguessable-pw-9f3a@db.staging.medora.health:5432/medora?schema=public',
  REDIS_URL: 'rediss://redis.staging.medora.health:6379',
  S3_ENDPOINT: 'https://s3.staging.medora.health',
  S3_REGION: 'eu-central-1',
  S3_BUCKET: 'medora-staging',
  S3_ACCESS_KEY_ID: 'staging-key',
  S3_SECRET_ACCESS_KEY: S3_SECRET,
  JWT_SECRET: JWT,
  COOKIE_DOMAIN: 'staging.medora.health',
  APP_PUBLIC_URL: 'https://staging.medora.health',
  DATA_ENCRYPTION_KEY: 'ZW52ZWxvcGUta2V5LWZvci11bml0LXRlc3RzISEhISE=',
  SMTP_HOST: 'smtp.staging.medora.health',
  SMTP_PORT: '587',
  SMTP_USER: 'mailer',
  SMTP_PASSWORD: 'smtp-secret-value',
  SMTP_FROM: 'Medora <no-reply@medora.health>',
  CLAMAV_HOST: 'clamav',
  DATABASE_TENANT_CONTEXT: 'true',
  DATABASE_CONTEXT_KEY: CONTEXT_KEY,
  JOBS_DRIVER: 'bullmq',
  // Only production asks for it, and these tests run there too.
  CRITICAL_ROUTING_CLINICAL_APPROVAL: 'CLIN-2026-0417',
};

let original: NodeJS.ProcessEnv;

function setEnv(overrides: Readonly<Record<string, string | undefined>> = {}): void {
  for (const key of Object.keys(process.env)) delete process.env[key];
  for (const [key, value] of Object.entries({ ...STAGING, ...overrides })) {
    if (value !== undefined) process.env[key] = value;
  }
  resetEnvForTesting();
}

function refusal(): EnvValidationError {
  try {
    loadEnv();
  } catch (error) {
    if (error instanceof EnvValidationError) return error;
    throw error;
  }
  throw new Error('Expected loadEnv() to refuse the staging configuration');
}

beforeEach(() => {
  original = { ...process.env };
});

afterEach(() => {
  for (const key of Object.keys(process.env)) delete process.env[key];
  Object.assign(process.env, original);
  resetEnvForTesting();
});

describe('the clinical approval of the critical-result routing (ADR-065)', () => {
  const refused = [
    undefined, '', '  ', 'x', '...', '------', '123456', '11-22-11', 'aaaaa1',
    'none', 'None yet', 'PENDING', 'pending', 'PENDING CLINICAL APPROVAL', 'PENDING-2026-01', 'pending_2026',
    'TBD', 'TBD 2026', 'todo-1234', 'n/a', 'N/A 2026', 'not approved 2026', 'NotSigned2026', 'unsigned 2026',
    'TEST-REFERENCE', 'test-2026-01', 'example 2026', 'PLACEHOLDER1', 'change-me-2026', 'draft 3 of 2026', 'approved', 'قيد الانتظار 2026',
  ];
  describe.each(['production', 'staging'])('%s', (appEnv) => {
    it.each(refused)('does not start with %j', (reference) => {
      setEnv({ APP_ENV: appEnv, CRITICAL_ROUTING_CLINICAL_APPROVAL: reference });
      const { message } = refusal();
      expect(message).toContain('CRITICAL_ROUTING_CLINICAL_APPROVAL');
      expect(message).toContain(appEnv);
    });

    it.each(['CLIN-2026-0417', 'MED/DEC 17-2026', 'Decision no. 42 of 3 May 2026', 'قرار سريري ١٧/٢٠٢٦'])(
      'takes %j as a reference',
      (reference) => {
        setEnv({ APP_ENV: appEnv, CRITICAL_ROUTING_CLINICAL_APPROVAL: reference });
        expect(loadEnv().CRITICAL_ROUTING_CLINICAL_APPROVAL).toBe(reference);
      },
    );
  });

  it.each(['development', 'test'])('%s starts without it', (appEnv) => {
    setEnv({ APP_ENV: appEnv, CRITICAL_ROUTING_CLINICAL_APPROVAL: undefined });
    expect(loadEnv().APP_ENV).toBe(appEnv);
  });
});

describe('APP_ENV=staging (ADR-056)', () => {
  it('accepts a complete, production-shaped staging configuration', () => {
    setEnv();
    expect(loadEnv().APP_ENV).toBe('staging');
  });

  it.each(['staging', 'production'])('accepts NODE_ENV=production with APP_ENV=%s (#398)', (appEnv) => {
    setEnv({ NODE_ENV: 'production', APP_ENV: appEnv });
    expect(loadEnv().APP_ENV).toBe(appEnv);
  });

  it.each([
    ['JWT_SECRET', { JWT_SECRET: 'replace-me-with-a-generated-secret' }],
    ['DATABASE_TENANT_CONTEXT', { DATABASE_TENANT_CONTEXT: 'false' }],
    ['DATABASE_CONTEXT_KEY', { DATABASE_CONTEXT_KEY: undefined }],
    ['CLAMAV_HOST', { CLAMAV_HOST: undefined }],
    ['SMTP_USER', { SMTP_USER: undefined }],
    ['COOKIE_DOMAIN', { COOKIE_DOMAIN: 'localhost' }],
    ['S3_SECRET_ACCESS_KEY', { S3_SECRET_ACCESS_KEY: 'medora-dev-secret' }],
    ['JOBS_DRIVER', { JOBS_DRIVER: 'inline', JOBS_ENABLED: 'true' }],
    ['DATA_ENCRYPTION_KEY', { DATA_ENCRYPTION_KEY: 'cmVwbGFjZS1tZS13aXRoLW9wZW5zc2wtcmFuZC1iNjQ=' }],
  ])('refuses %s the way production does', (variable, overrides) => {
    setEnv(overrides);
    const error = refusal();
    expect(error.issues.map((issue) => issue.variable)).toContain(variable);
    expect(error.message).not.toContain('in production');
  });

  it.each([
    ['APP_PUBLIC_URL', { APP_PUBLIC_URL: 'http://staging.medora.health' }, 'https'],
    ['APP_PUBLIC_URL', { APP_PUBLIC_URL: 'https://127.0.0.1' }, 'loopback'],
    ['CORS_ORIGINS', { CORS_ORIGINS: 'https://staging.medora.health,http://localhost:5173' }, 'localhost'],
    ['CORS_ORIGINS', { CORS_ORIGINS: 'https://*.medora.health' }, 'wildcard'],
    ['CORS_ORIGINS', { CORS_ORIGINS: 'http://staging.medora.health' }, 'https'],
    ['CORS_ORIGINS', { CORS_ORIGINS: 'https://staging.medora.health/app' }, 'bare origin'],
    ['CORS_ORIGINS', { CORS_ORIGINS: 'https://127.0.0.1:5173' }, 'loopback'],
    ['COOKIE_DOMAIN', { COOKIE_DOMAIN: '127.0.0.1' }, 'loopback'],
    ['SMTP_HOST', { SMTP_HOST: 'mailhog' }, 'mail sink'],
    ['SMTP_HOST', { SMTP_HOST: '127.0.0.1' }, 'loopback'],
    ['S3_ENDPOINT', { S3_ENDPOINT: 'https://127.0.0.1:9000' }, 'loopback'],
    ['AI_PROVIDER', { AI_PROVIDER: 'mock', AI_API_KEY: 'k' }, 'mock provider'],
    ['AI_API_KEY', { AI_PROVIDER: 'openai-compatible' }, 'required'],
    ['RATE_LIMIT_ENABLED', { AI_PROVIDER: 'some-provider', AI_API_KEY: 'k' }, 'must be true in staging'],
    ['RATE_LIMIT_ENABLED', { AI_PROVIDER: 'some-provider' }, 'must be true in staging'],
    ['SMS_PROVIDER', { SMS_PROVIDER: 'fake' }, 'mock provider'],
    ['DATABASE_URL', { DATABASE_URL: 'postgresql://medora:medora-dev-secret@db:5432/medora' }, 'placeholder'],
  ])('refuses a staging-only unsafe %s (%#)', (variable, overrides, fragment) => {
    setEnv(overrides);
    const error = refusal();
    const issue = error.issues.find((i) => i.variable === variable);
    expect(issue?.message).toContain(fragment);
  });

  it('never prints a secret value when it refuses', () => {
    setEnv({
      JWT_SECRET: 'replace-me-with-a-generated-secret',
      S3_SECRET_ACCESS_KEY: 'changeme-also-a-secret',
      DATABASE_URL: 'postgresql://medora:medora-dev-secret@localhost:5432/medora',
      CORS_ORIGINS: 'http://localhost:5173',
      SMTP_HOST: 'localhost',
      SMTP_USER: undefined,
    });
    const text = refusal().message;
    for (const secret of [
      'replace-me-with-a-generated-secret',
      'changeme-also-a-secret',
      'medora-dev-secret',
      'smtp-secret-value',
      CONTEXT_KEY,
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it('leaves production untouched: staging-only rules do not apply there', () => {
    // http public URLs and loopback-looking mail and S3 hosts are not refused in production
    // by ADR-056 (production behaviour is unchanged).
    setEnv({
      APP_ENV: 'production',
      SMTP_HOST: 'mailhog',
      S3_ENDPOINT: 'https://127.0.0.1:9000',
      APP_PUBLIC_URL: 'http://app.medora.health',
      CORS_ORIGINS: 'http://app.medora.health',
      AI_PROVIDER: 'mock',
      // Asked in production too, of any provider (#269).
      RATE_LIMIT_ENABLED: 'true',
    });
    expect(loadEnv().APP_ENV).toBe('production');
  });

  it('keeps production messages naming production', () => {
    setEnv({ APP_ENV: 'production', DATABASE_TENANT_CONTEXT: 'false' });
    const message = refusal().message;
    expect(message).toContain('must be on in production');
  });

  it('does not make development or test stricter', () => {
    setEnv({
      APP_ENV: 'development',
      CORS_ORIGINS: 'http://localhost:5173',
      SMTP_HOST: 'localhost',
      DATABASE_TENANT_CONTEXT: 'false',
      DATABASE_CONTEXT_KEY: undefined,
      JOBS_DRIVER: 'inline',
    });
    expect(loadEnv().APP_ENV).toBe('development');
  });
});

describe('verified TLS to Redis and object storage (#341)', () => {
  const PASSWORD = 'redis-pw-4417';

  describe.each(['staging', 'production'])('APP_ENV=%s', (appEnv) => {
    it('accepts rediss:// and https://', () => {
      setEnv({ APP_ENV: appEnv, REDIS_URL: `rediss://default:${PASSWORD}@redis.medora.health:6380/1` });
      expect(loadEnv().APP_ENV).toBe(appEnv);
    });

    it.each([
      ['REDIS_URL', `redis://default:${PASSWORD}@redis.medora.health:6379`],
      ['REDIS_URL', `REDISS://default:${PASSWORD}@redis.medora.health:6379`],
      ['REDIS_URL', `rediss://default:${PASSWORD}@redis.medora.health:6379?tls=`],
      ['S3_ENDPOINT', `http://key:${PASSWORD}@s3.medora.health`],
      ['NODE_TLS_REJECT_UNAUTHORIZED', '0'],
    ])('refuses %s=%s with a secret-free message', (variable, value) => {
      setEnv({ APP_ENV: appEnv, [variable]: value });
      const error = refusal();
      expect(error.issues.map((issue) => issue.variable)).toEqual([variable]);
      expect(error.message).toContain(`required in ${appEnv}`);
      expect(error.message).not.toContain(PASSWORD);
      expect(error.message).not.toContain('medora.health');
    });
  });

  it.each(['development', 'test'])('APP_ENV=%s keeps cleartext Redis and MinIO', (appEnv) => {
    setEnv({ APP_ENV: appEnv, REDIS_URL: 'redis://localhost:6379', S3_ENDPOINT: 'http://localhost:9000' });
    expect(loadEnv().APP_ENV).toBe(appEnv);
  });
});

describe('mail credentials (#491)', () => {
  describe.each(['staging', 'production'])('APP_ENV=%s', (appEnv) => {
    it.each([undefined, '', '  '])('refuses SMTP_USER with SMTP_PASSWORD=%j, naming only the setting', (password) => {
      setEnv({ APP_ENV: appEnv, SMTP_USER: 'relay-login-5521', SMTP_PASSWORD: password });
      const error = refusal();
      expect(error.issues.map((issue) => issue.variable)).toEqual(['SMTP_PASSWORD']);
      expect(error.message).toContain(`is required in ${appEnv} when SMTP_USER is set`);
      expect(error.message).not.toContain('relay-login-5521');
      expect(error.message).not.toContain('medora.health');
    });

    it.each(['465', '587'])('accepts both together on port %s', (port) => {
      setEnv({ APP_ENV: appEnv, SMTP_PORT: port });
      expect(loadEnv().SMTP_PASSWORD).toBe('smtp-secret-value');
    });
  });
});

describe('isLoopbackHost', () => {
  it.each(['localhost', 'LOCALHOST', 'app.localhost', '127.0.0.1', '127.1.2.3', '::1', '[::1]', '0.0.0.0'])(
    'treats %s as this machine',
    (host) => expect(isLoopbackHost(host)).toBe(true),
  );
  it.each(['staging.medora.health', '10.0.0.5', 'localhost.example.com', '128.0.0.1'])(
    'does not treat %s as this machine',
    (host) => expect(isLoopbackHost(host)).toBe(false),
  );
});
