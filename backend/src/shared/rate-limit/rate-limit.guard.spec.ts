import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { AUTHENTICATED_USER } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import { ConfigService } from '../../config';
import { type Env, productionEnvSchema } from '../../config/env.schema';
import { RateLimitMetrics, renderRateLimitMetrics } from '../metrics';

import { MemoryRateLimiter } from './memory-rate-limiter';
import { RATE_LIMIT_BUCKET, RATE_LIMIT_REFUSAL_DEFERRED } from './rate-limit.decorator';
import { PrincipalRateLimitGuard, RateLimitGuard, deferredRateLimitRefusal, fallbackMax } from './rate-limit.guard';
import {
  AI_BUCKETS,
  PATIENT_BOOKING_BUCKETS,
  PRINCIPAL_KEYED_BUCKETS,
  PROTECTED_BUCKETS,
  TWO_FACTOR_REENROLL_LIMIT,
  type CounterStore,
  type RateLimitHit,
  type RateLimiter,
  type RateLimitResult,
} from './rate-limit.types';
import { ResilientRateLimiter } from './resilient-rate-limiter';

/** A complete valid environment, for the specs that build a full `Env` (no partial casts). */
const BASE_ENV: Readonly<Record<string, string>> = {
  APP_ENV: 'test',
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
  DATA_ENCRYPTION_KEY: 'ZW52ZWxvcGUta2V5LWZvci11bml0LXRlc3RzISEhISE=',
  SMTP_HOST: 'localhost',
  SMTP_PORT: '1025',
  SMTP_FROM: 'Medora <no-reply@medora.health>',
};

/**
 * The guards (M37.2, #78, D2), with the counter faked or built from real
 * stores. The Redis store is `redis-rate-limiter.spec.ts`; the routes are
 * `rate-limit*.e2e-spec.ts`.
 *
 * The configuration is a real `ConfigService` over every key the guards
 * read, so a key the guard starts reading and the spec forgets to set is
 * `undefined` in a visible way rather than silently defaulted by a cast.
 */

const BOOKING_MAX = 2;
const LINK_MAX = 2;
const AI_DOCTOR_MAX = 4;
const AI_THREAD_MAX = 3;
const PATIENT_AI_MAX = 6;
const AI_DOCTOR_THREAD_MAX = 7;
const DIRECTORY_MAX = 5;
const MESSAGE_MAX = 6;

function configFor(options: { enabled: boolean; appEnv?: Env['APP_ENV'] }): ConfigService {
  return new ConfigService({
    APP_ENV: options.appEnv ?? 'test',
    RATE_LIMIT_ENABLED: options.enabled,
    RATE_LIMIT_AUTH_MAX: 3,
    RATE_LIMIT_AUTH_WINDOW_SECONDS: 60,
    RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX: BOOKING_MAX,
    RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS: 30,
    RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX: 4,
    RATE_LIMIT_PATIENT_BOOKING_CANCEL_WINDOW_SECONDS: 31,
    RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX: 3,
    RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_WINDOW_SECONDS: 32,
    RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX: 6,
    RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_WINDOW_SECONDS: 33,
    RATE_LIMIT_ACCOUNT_LINK_MAX: LINK_MAX,
    RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS: 30,
    RATE_LIMIT_AI_DOCTOR_MAX: AI_DOCTOR_MAX,
    RATE_LIMIT_AI_DOCTOR_WINDOW_SECONDS: 45,
    RATE_LIMIT_AI_DOCTOR_THREAD_MAX: AI_DOCTOR_THREAD_MAX,
    RATE_LIMIT_AI_DOCTOR_THREAD_WINDOW_SECONDS: 46,
    RATE_LIMIT_PATIENT_AI_MAX: PATIENT_AI_MAX,
    RATE_LIMIT_PATIENT_AI_WINDOW_SECONDS: 21,
    RATE_LIMIT_PATIENT_AI_THREAD_MAX: AI_THREAD_MAX,
    RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS: 20,
    RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX: DIRECTORY_MAX,
    RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_WINDOW_SECONDS: 3600,
    RATE_LIMIT_PATIENT_MESSAGE_MAX: MESSAGE_MAX,
    RATE_LIMIT_PATIENT_MESSAGE_WINDOW_SECONDS: 40,
  } as Env);
}

function reflectorFor(bucket: string | string[] | undefined): Reflector {
  const reflector = new Reflector();
  reflector.getAllAndOverride = ((key: string) =>
    key === RATE_LIMIT_BUCKET ? bucket : undefined) as Reflector['getAllAndOverride'];
  return reflector;
}

/** A limiter that answers a fixed result and records what it was asked. */
function fixed(answer: RateLimitResult): { limiter: RateLimiter; calls: string[]; windows: number[] } {
  const calls: string[] = [];
  const windows: number[] = [];
  return {
    calls,
    windows,
    limiter: {
      hit: (bucket, subject, window) => {
        calls.push(`${bucket}:${subject}`);
        windows.push(window);
        return Promise.resolve(answer);
      },
    },
  };
}

const redisHit = (count: number, resetSeconds = 10): RateLimitResult => ({
  source: 'redis',
  hit: { count, resetSeconds },
});

function guardWith(options: {
  enabled: boolean;
  appEnv?: Env['APP_ENV'];
  bucket: string | string[] | undefined;
  answer: RateLimitResult;
  principal?: boolean;
}): { guard: RateLimitGuard | PrincipalRateLimitGuard; calls: string[]; windows: number[] } {
  const { limiter, calls, windows } = fixed(options.answer);
  const Guard = options.principal === true ? PrincipalRateLimitGuard : RateLimitGuard;
  return {
    guard: new Guard(reflectorFor(options.bucket), configFor(options), limiter),
    calls,
    windows,
  };
}

const context = {
  getHandler: () => () => undefined,
  getClass: () => class {},
  switchToHttp: () => ({ getRequest: () => ({ ip: '203.0.113.7' }) }),
} as unknown as ExecutionContext;

const contextFor = (userId: string | undefined) =>
  ({
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({
        ip: '203.0.113.7',
        [AUTHENTICATED_USER]: userId === undefined ? undefined : { id: userId },
      }),
    }),
  }) as unknown as ExecutionContext;

const refusalOf = (promise: Promise<boolean>): Promise<AppException> =>
  promise.then(
    () => {
      throw new Error('expected a refusal');
    },
    (error: unknown) => error as AppException,
  );

describe('RateLimitGuard', () => {
  it('ignores a route with no bucket', async () => {
    const { guard, calls } = guardWith({ enabled: true, bucket: undefined, answer: { source: 'unavailable' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual([]);
  });

  it('counts nothing while the limit is disabled', async () => {
    const { guard, calls } = guardWith({ enabled: false, bucket: 'auth', answer: { source: 'unavailable' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual([]);
  });

  it('keys the count on bucket and client address', async () => {
    const { guard, calls } = guardWith({ enabled: true, bucket: 'auth', answer: redisHit(3) });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual(['auth:203.0.113.7']);
  });

  it('refuses past the limit with a 429 that says when to retry', async () => {
    const { guard } = guardWith({ enabled: true, bucket: 'auth', answer: redisHit(4, 42) });
    const refusal = await refusalOf(guard.canActivate(context));
    expect(refusal).toBeInstanceOf(AppException);
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.retryAfterSeconds).toBe(42);
  });

  it('applies the limit to an in-memory count exactly as to a Redis one', async () => {
    const { guard } = guardWith({
      enabled: true,
      bucket: 'auth',
      answer: { source: 'memory', hit: { count: 4, resetSeconds: 9 } },
    });
    expect((await refusalOf(guard.canActivate(context))).getStatus()).toBe(429);
  });

  it('lets an address-keyed request through only when no store can count at all', async () => {
    const { guard } = guardWith({ enabled: true, bucket: 'auth', answer: { source: 'unavailable' } });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('does not count the per-user buckets before the principal exists (global guard)', async () => {
    const { guard, calls } = guardWith({
      enabled: true,
      bucket: ['auth', 'patient_booking_create'],
      answer: redisHit(1),
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual(['auth:203.0.113.7']);
  });

  it('does not enforce the address buckets in production while the flag is off', async () => {
    const { guard, calls } = guardWith({
      enabled: false,
      appEnv: 'production',
      bucket: 'auth',
      answer: { source: 'unavailable' },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('PrincipalRateLimitGuard (#78, D2)', () => {
  it('keys a per-user bucket on the principal, with the bucket own window, and skips address buckets', async () => {
    const { guard, calls, windows } = guardWith({
      enabled: true,
      bucket: ['auth', 'patient_booking_create'],
      answer: redisHit(1),
      principal: true,
    });
    await expect(guard.canActivate(contextFor('user-a'))).resolves.toBe(true);
    expect(calls).toEqual(['patient_booking_create:u:user-a']);
    expect(windows).toEqual([30]);
  });

  it('answers 429 with Retry-After past the bucket max, using the bucket max not the auth one', async () => {
    const { guard } = guardWith({
      enabled: true,
      bucket: 'patient_booking_create',
      answer: redisHit(BOOKING_MAX + 1, 17),
      principal: true,
    });
    const refusal = await refusalOf(guard.canActivate(contextFor('user-a')));
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.retryAfterSeconds).toBe(17);
  });

  it('counts nothing while the flag is off outside production', async () => {
    const off = guardWith({
      enabled: false,
      bucket: 'patient_booking_create',
      answer: { source: 'unavailable' },
      principal: true,
    });
    await expect(off.guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect(off.calls).toEqual([]);
  });

  it.each([...PATIENT_BOOKING_BUCKETS, 'account_link'])(
    'enforces %s in production even with RATE_LIMIT_ENABLED off',
    async (bucket) => {
      const over = guardWith({
        enabled: false,
        appEnv: 'production',
        bucket,
        answer: redisHit(99),
        principal: true,
      });
      expect((await refusalOf(over.guard.canActivate(contextFor('A')))).getStatus()).toBe(429);
      expect(over.calls).toEqual([`${bucket}:u:A`]);
    },
  );

  it.each([...PATIENT_BOOKING_BUCKETS, 'account_link'])(
    'refuses %s 503 rate_limit_unavailable (never unlimited) when no store can count',
    async (bucket) => {
      for (const appEnv of ['test', 'production'] as const) {
        const { guard } = guardWith({
          enabled: appEnv === 'test',
          appEnv,
          bucket,
          answer: { source: 'unavailable' },
          principal: true,
        });
        const refusal = await refusalOf(guard.canActivate(contextFor('A')));
        expect(refusal.getStatus()).toBe(503);
        expect(refusal.code).toBe('rate_limit_unavailable');
        expect(refusal.retryAfterSeconds).toBeGreaterThan(0);
      }
    },
  );
});

describe('the ai_doctor bucket (M-8)', () => {
  it('is per-user: counted by the principal guard with its own window, not by the address guard', async () => {
    const principal = guardWith({ enabled: true, bucket: 'ai_doctor', answer: redisHit(1), principal: true });
    await expect(principal.guard.canActivate(contextFor('doc-1'))).resolves.toBe(true);
    expect(principal.calls).toEqual(['ai_doctor:u:doc-1']);
    expect(principal.windows).toEqual([45]);

    const address = guardWith({ enabled: true, bucket: 'ai_doctor', answer: redisHit(1) });
    await expect(address.guard.canActivate(context)).resolves.toBe(true);
    expect(address.calls).toEqual([]);
  });

  it('answers 429 + Retry-After past RATE_LIMIT_AI_DOCTOR_MAX', async () => {
    const atLimit = guardWith({ enabled: true, bucket: 'ai_doctor', answer: redisHit(AI_DOCTOR_MAX), principal: true });
    await expect(atLimit.guard.canActivate(contextFor('doc-1'))).resolves.toBe(true);

    const over = guardWith({ enabled: true, bucket: 'ai_doctor', answer: redisHit(AI_DOCTOR_MAX + 1, 9), principal: true });
    const refusal = await refusalOf(over.guard.canActivate(contextFor('doc-1')));
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.code).toBe('rate_limited');
    expect(refusal.retryAfterSeconds).toBe(9);
  });

});

/** #269: an assistant route is never served without a limit in production or staging. */
describe('the assistants\u2019 buckets (#269)', () => {
  const expected = [
    ['patient_ai', PATIENT_AI_MAX, 21],
    ['patient_ai_thread', AI_THREAD_MAX, 20],
    ['ai_doctor', AI_DOCTOR_MAX, 45],
    ['ai_doctor_thread', AI_DOCTOR_THREAD_MAX, 46],
  ] as const;

  it('are the four of the two assistants, each per account and protected', () => {
    expect([...AI_BUCKETS].sort()).toEqual(expected.map(([bucket]) => bucket).sort());
    for (const bucket of AI_BUCKETS) {
      expect(PRINCIPAL_KEYED_BUCKETS).toContain(bucket);
      expect(PROTECTED_BUCKETS).toContain(bucket);
    }
  });

  it.each(expected)('%s is counted per account in production and staging with the flag off, with its own numbers', async (bucket, max, window) => {
    for (const appEnv of ['production', 'staging'] as const) {
      const within = guardWith({ enabled: false, appEnv, bucket, answer: redisHit(max), principal: true });
      await expect(within.guard.canActivate(contextFor('u-1'))).resolves.toBe(true);
      expect(within.calls).toEqual([`${bucket}:u:u-1`]);
      expect(within.windows).toEqual([window]);

      const over = guardWith({ enabled: false, appEnv, bucket, answer: redisHit(max + 1, 8), principal: true });
      const refusal = await refusalOf(over.guard.canActivate(contextFor('u-1')));
      expect(refusal.getStatus()).toBe(429);
      expect(refusal.retryAfterSeconds).toBe(8);

      const uncounted = guardWith({ enabled: false, appEnv, bucket, answer: { source: 'unavailable' }, principal: true });
      const unavailable = await refusalOf(uncounted.guard.canActivate(contextFor('u-1')));
      expect(unavailable.getStatus()).toBe(503);
      expect(unavailable.code).toBe('rate_limit_unavailable');
    }
  });

  it.each(AI_BUCKETS)('%s is not counted in development or test with the flag off', async (bucket) => {
    for (const appEnv of ['development', 'test'] as const) {
      const off = guardWith({ enabled: false, appEnv, bucket, answer: { source: 'unavailable' }, principal: true });
      await expect(off.guard.canActivate(contextFor('u-1'))).resolves.toBe(true);
      expect(off.calls).toEqual([]);
    }
  });

  it('staging forces only the assistants\u2019 buckets: the booking buckets keep following the flag there', async () => {
    const booking = guardWith({
      enabled: false,
      appEnv: 'staging',
      bucket: 'patient_booking_create',
      answer: { source: 'unavailable' },
      principal: true,
    });
    await expect(booking.guard.canActivate(contextFor('u-1'))).resolves.toBe(true);
    expect(booking.calls).toEqual([]);
  });
});

describe('a deferred refusal (@DeferRateLimitRefusal, #269)', () => {
  function run(answer: RateLimitResult, deferred: boolean) {
    const reflector = new Reflector();
    reflector.getAllAndOverride = ((key: string) =>
      key === RATE_LIMIT_BUCKET ? ['patient_ai'] : key === RATE_LIMIT_REFUSAL_DEFERRED ? deferred : undefined) as Reflector['getAllAndOverride'];
    const request = { ip: '203.0.113.7', [AUTHENTICATED_USER]: { id: 'pat-1' } };
    const guard = new PrincipalRateLimitGuard(reflector, configFor({ enabled: true }), fixed(answer).limiter);
    const execution = {
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({ getRequest: () => request }),
    } as unknown as ExecutionContext;
    return { outcome: guard.canActivate(execution), refusal: () => deferredRateLimitRefusal(request as never) };
  }

  it('is left on the request for the handler, with the same status and wait', async () => {
    const over = run(redisHit(PATIENT_AI_MAX + 1, 9), true);
    await expect(over.outcome).resolves.toBe(true);
    expect(over.refusal()?.getStatus()).toBe(429);
    expect(over.refusal()?.retryAfterSeconds).toBe(9);

    const uncounted = run({ source: 'unavailable' }, true);
    await expect(uncounted.outcome).resolves.toBe(true);
    expect(uncounted.refusal()?.code).toBe('rate_limit_unavailable');
  });

  it('is absent within the limit, and any other route is still refused by the guard', async () => {
    const within = run(redisHit(1), true);
    await expect(within.outcome).resolves.toBe(true);
    expect(within.refusal()).toBeUndefined();

    const plain = run(redisHit(PATIENT_AI_MAX + 1), false);
    expect((await refusalOf(plain.outcome)).getStatus()).toBe(429);
    expect(plain.refusal()).toBeUndefined();
  });
});

describe('the four patient booking buckets (#78, owner decision)', () => {
  const expected = [
    ['patient_booking_create', 2, 30],
    ['patient_booking_cancel', 4, 31],
    ['patient_reschedule_request', 3, 32],
    ['patient_reschedule_withdraw', 6, 33],
  ] as const;

  it.each(expected)('%s uses its own max and window', async (bucket, max, window) => {
    const at = guardWith({ enabled: true, bucket, answer: redisHit(max), principal: true });
    await expect(at.guard.canActivate(contextFor('user-a'))).resolves.toBe(true);
    expect(at.windows).toEqual([window]);
    const over = guardWith({ enabled: true, bucket, answer: redisHit(max + 1, 9), principal: true });
    const refusal = await refusalOf(over.guard.canActivate(contextFor('user-a')));
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.retryAfterSeconds).toBe(9);
  });

  it('a route is counted against its own bucket only', async () => {
    const { guard, calls } = guardWith({
      enabled: true,
      bucket: 'patient_booking_cancel',
      answer: redisHit(1),
      principal: true,
    });
    await guard.canActivate(contextFor('user-a'));
    expect(calls).toEqual(['patient_booking_cancel:u:user-a']);
  });

  it('are per-account, protected and not counted by the address guard', () => {
    for (const bucket of PATIENT_BOOKING_BUCKETS) {
      expect(PRINCIPAL_KEYED_BUCKETS).toContain(bucket);
      expect(PROTECTED_BUCKETS).toContain(bucket);
    }
  });

  it('default to the owner values: 5 / 10 / 5 / 10 per 60 s', () => {
    const env = productionEnvSchema.parse({ ...BASE_ENV });
    expect([
      env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX,
      env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX,
      env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX,
      env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX,
    ]).toEqual([5, 10, 5, 10]);
    expect([
      env.RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS,
      env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_WINDOW_SECONDS,
      env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_WINDOW_SECONDS,
      env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_WINDOW_SECONDS,
    ]).toEqual([60, 60, 60, 60]);
  });

  it('the retired RATE_LIMIT_PATIENT_BOOKING_MAX does not change any of them', async () => {
    const config = new ConfigService(
      productionEnvSchema.parse({ ...BASE_ENV, RATE_LIMIT_ENABLED: 'true', RATE_LIMIT_PATIENT_BOOKING_MAX: '99' }),
    );
    const over = guardWith({ enabled: true, bucket: 'patient_booking_create', answer: redisHit(6), principal: true });
    expect((await refusalOf(over.guard.canActivate(contextFor('user-a')))).getStatus()).toBe(429);
    expect(config.env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX).toBe(5);
  });
});

describe('the patient_ai_thread bucket (#269)', () => {
  it('is per-user with its own max and window, counted by the principal guard only', async () => {
    const principal = guardWith({ enabled: true, bucket: 'patient_ai_thread', answer: redisHit(1), principal: true });
    await expect(principal.guard.canActivate(contextFor('pat-1'))).resolves.toBe(true);
    expect(principal.calls).toEqual(['patient_ai_thread:u:pat-1']);
    expect(principal.windows).toEqual([20]);

    const address = guardWith({ enabled: true, bucket: 'patient_ai_thread', answer: redisHit(1) });
    await expect(address.guard.canActivate(context)).resolves.toBe(true);
    expect(address.calls).toEqual([]);
  });

  it('answers 429 + Retry-After past RATE_LIMIT_PATIENT_AI_THREAD_MAX', async () => {
    const atLimit = guardWith({
      enabled: true,
      bucket: 'patient_ai_thread',
      answer: redisHit(AI_THREAD_MAX),
      principal: true,
    });
    await expect(atLimit.guard.canActivate(contextFor('pat-1'))).resolves.toBe(true);

    const over = guardWith({
      enabled: true,
      bucket: 'patient_ai_thread',
      answer: redisHit(AI_THREAD_MAX + 1, 7),
      principal: true,
    });
    const refusal = await refusalOf(over.guard.canActivate(contextFor('pat-1')));
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.code).toBe('rate_limited');
    expect(refusal.retryAfterSeconds).toBe(7);
  });

  it('is protected: counted in production with the flag off, and 503 when no store can count', async () => {
    const production = guardWith({
      enabled: false,
      appEnv: 'production',
      bucket: 'patient_ai_thread',
      answer: redisHit(1),
      principal: true,
    });
    await expect(production.guard.canActivate(contextFor('pat-1'))).resolves.toBe(true);
    expect(production.calls).toEqual(['patient_ai_thread:u:pat-1']);

    const unavailable = guardWith({
      enabled: true,
      bucket: 'patient_ai_thread',
      answer: { source: 'unavailable' },
      principal: true,
    });
    const refusal = await refusalOf(unavailable.guard.canActivate(contextFor('pat-1')));
    expect(refusal.getStatus()).toBe(503);
    expect(refusal.code).toBe('rate_limit_unavailable');
  });

  it('is not counted outside production with the flag off', async () => {
    const off = guardWith({ enabled: false, bucket: 'patient_ai_thread', answer: redisHit(99), principal: true });
    await expect(off.guard.canActivate(contextFor('pat-1'))).resolves.toBe(true);
    expect(off.calls).toEqual([]);
  });

  it('does not spend the patient_ai send allowance (a different counter key)', async () => {
    const thread = guardWith({ enabled: true, bucket: 'patient_ai_thread', answer: redisHit(1), principal: true });
    await thread.guard.canActivate(contextFor('pat-1'));
    const send = guardWith({ enabled: true, bucket: 'patient_ai', answer: redisHit(1), principal: true });
    await send.guard.canActivate(contextFor('pat-1'));
    expect(thread.calls[0]).not.toBe(send.calls[0]);
    expect(send.calls).toEqual(['patient_ai:u:pat-1']);
  });

  it('every per-user bucket is protected, and only the credential routes are not', () => {
    expect(PROTECTED_BUCKETS).toEqual([
      'patient_booking_create',
      'patient_booking_cancel',
      'patient_reschedule_request',
      'patient_reschedule_withdraw',
      'account_link',
      'patient_ai',
      'patient_ai_thread',
      'ai_doctor',
      'ai_doctor_thread',
      'patient_directory_search',
      'patient_message',
      'two_factor_reenroll',
    ]);
    expect([...PRINCIPAL_KEYED_BUCKETS].sort()).toEqual([...PROTECTED_BUCKETS].sort());
  });
});

describe('the patient_message bucket (#203)', () => {
  const bucket = 'patient_message';

  it('counts per account in production even with the flag off, and refuses past the max', async () => {
    const within = guardWith({ enabled: false, appEnv: 'production', bucket, answer: redisHit(MESSAGE_MAX), principal: true });
    await expect(within.guard.canActivate(context)).resolves.toBe(true);
    expect(within.windows).toEqual([40]);

    const past = guardWith({ enabled: true, bucket, answer: redisHit(MESSAGE_MAX + 1, 9), principal: true });
    await expect(past.guard.canActivate(context)).rejects.toMatchObject({ status: 429 });
  });
});

describe('the patient_directory_search bucket', () => {
  const search = (role: string, query: Record<string, string>) =>
    ({
      getHandler: () => () => undefined,
      getClass: () => class {},
      switchToHttp: () => ({
        getRequest: () => ({ ip: '203.0.113.7', query, [AUTHENTICATED_USER]: { id: 'staff-1', role } }),
      }),
    }) as unknown as ExecutionContext;
  const bucket = 'patient_directory_search';

  it.each(['reception', 'laboratory', 'pharmacy', 'nurse', 'admin', 'custom-role'])(
    'counts a %s search, in production with the flag off too, and refuses past the limit',
    async (role) => {
      const within = guardWith({ enabled: false, appEnv: 'production', bucket, answer: redisHit(DIRECTORY_MAX), principal: true });
      await expect(within.guard.canActivate(search(role, { q: 'x' }))).resolves.toBe(true);
      expect(within.calls).toEqual(['patient_directory_search:u:staff-1']);
      expect(within.windows).toEqual([3600]);

      const past = guardWith({ enabled: true, bucket, answer: redisHit(DIRECTORY_MAX + 1, 60), principal: true });
      expect((await refusalOf(past.guard.canActivate(search(role, { q: 'x' })))).getStatus()).toBe(429);
    },
  );

  it('is protected: 503 when no counter can answer', async () => {
    const { guard } = guardWith({ enabled: true, bucket, answer: { source: 'unavailable' }, principal: true });
    expect((await refusalOf(guard.canActivate(search('reception', { q: 'x' })))).getStatus()).toBe(503);
  });

  it('does not count a doctor, or a list read without a term', async () => {
    const { guard, calls } = guardWith({ enabled: true, bucket, answer: redisHit(99), principal: true });
    await expect(guard.canActivate(search('doctor', { q: 'x' }))).resolves.toBe(true);
    await expect(guard.canActivate(search('reception', { page: '2' }))).resolves.toBe(true);
    expect(calls).toEqual([]);
  });
});

describe('the two_factor_reenroll bucket', () => {
  const bucket = 'two_factor_reenroll';
  const { max, windowSeconds } = TWO_FACTOR_REENROLL_LIMIT;

  it('is counted per account, in production with the flag off too, and refuses past the limit', async () => {
    const within = guardWith({ enabled: false, appEnv: 'production', bucket, answer: redisHit(max), principal: true });
    await expect(within.guard.canActivate(contextFor('user-1'))).resolves.toBe(true);
    expect(within.calls).toEqual(['two_factor_reenroll:u:user-1']);
    expect(within.windows).toEqual([windowSeconds]);

    const past = guardWith({ enabled: true, bucket, answer: redisHit(max + 1, 60), principal: true });
    expect((await refusalOf(past.guard.canActivate(contextFor('user-1')))).getStatus()).toBe(429);

    const address = guardWith({ enabled: true, bucket, answer: redisHit(max + 1) });
    await expect(address.guard.canActivate(context)).resolves.toBe(true);
    expect(address.calls).toEqual([]);
  });

  it('is protected: 503 when no counter can answer', async () => {
    const { guard } = guardWith({ enabled: true, bucket, answer: { source: 'unavailable' }, principal: true });
    expect((await refusalOf(guard.canActivate(contextFor('user-1')))).getStatus()).toBe(503);
  });
});

/** A Redis stand-in that can be switched off, behind the real memory fallback. */
function resilientOver(redisUp: { value: boolean }, memory: CounterStore = new MemoryRateLimiter()) {
  const counts = new Map<string, number>();
  const redis: CounterStore = {
    hit: (key): Promise<RateLimitHit | null> => {
      if (!redisUp.value) return Promise.resolve(null);
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return Promise.resolve({ count, resetSeconds: 5 });
    },
  };
  const metrics = new RateLimitMetrics();
  return { limiter: new ResilientRateLimiter(redis, memory, metrics), metrics };
}

describe('the guards over the resilient limiter', () => {
  const principalGuard = (limiter: RateLimiter, bucket: string, appEnv: Env['APP_ENV'] = 'test') =>
    new PrincipalRateLimitGuard(reflectorFor(bucket), configFor({ enabled: true, appEnv }), limiter);

  it('enforces in Redis while it is healthy: the third request past a max of 2 is 429', async () => {
    const { limiter } = resilientOver({ value: true });
    const guard = principalGuard(limiter, 'account_link');
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    const refusal = await refusalOf(guard.canActivate(contextFor('A')));
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.retryAfterSeconds).toBe(5);
  });

  it('falls back to a finite in-memory limit when Redis is down, and says so in the metrics', async () => {
    const { limiter, metrics } = resilientOver({ value: false });
    const guard = principalGuard(limiter, 'patient_booking_create');
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);

    const text = renderRateLimitMetrics(metrics.snapshot());
    expect(text).toContain('medora_rate_limit_fallback_total{bucket="patient_booking_create"} 3');
    expect(text).toContain('medora_rate_limit_backend{state="memory"} 1');
    expect(text).toContain('medora_rate_limit_backend{state="redis"} 0');
  });

  it('isolates users and isolates protected operations from each other', async () => {
    const { limiter } = resilientOver({ value: false });
    const booking = principalGuard(limiter, 'patient_booking_create');
    const link = principalGuard(limiter, 'account_link');

    await booking.canActivate(contextFor('A'));
    await booking.canActivate(contextFor('A'));
    expect((await refusalOf(booking.canActivate(contextFor('A')))).getStatus()).toBe(429);

    await expect(booking.canActivate(contextFor('B'))).resolves.toBe(true);
    await expect(link.canActivate(contextFor('A'))).resolves.toBe(true);
  });

  it('refuses a protected bucket 503 when the memory fallback cannot enforce either, and opens auth', async () => {
    const full = new MemoryRateLimiter(0);
    const { limiter, metrics } = resilientOver({ value: false }, full);

    const protectedGuard = principalGuard(limiter, 'patient_booking_create');
    const refusal = await refusalOf(protectedGuard.canActivate(contextFor('A')));
    expect(refusal.getStatus()).toBe(503);
    expect(refusal.code).toBe('rate_limit_unavailable');

    const auth = new RateLimitGuard(reflectorFor('auth'), configFor({ enabled: true }), limiter);
    await expect(auth.canActivate(context)).resolves.toBe(true);

    const text = renderRateLimitMetrics(metrics.snapshot());
    expect(text).toContain('medora_rate_limit_unavailable_total{bucket="patient_booking_create"} 1');
    expect(text).toContain('medora_rate_limit_unavailable_total{bucket="auth"} 1');
    expect(text).toContain('medora_rate_limit_backend{state="unavailable"} 1');
  });

  it('treats a memory store that throws as unavailable', async () => {
    const throwing: CounterStore = {
      hit: () => Promise.reject(new Error('boom')),
    };
    const { limiter } = resilientOver({ value: false }, throwing);
    const refusal = await refusalOf(principalGuard(limiter, 'account_link').canActivate(contextFor('A')));
    expect(refusal.code).toBe('rate_limit_unavailable');
  });

  it('enforces protected buckets in production with the flag off, memory-only when no Redis exists', async () => {
    const limiter = new ResilientRateLimiter(null, new MemoryRateLimiter());
    const guard = new PrincipalRateLimitGuard(
      reflectorFor('patient_booking_create'),
      configFor({ enabled: false, appEnv: 'production' }),
      limiter,
    );
    await guard.canActivate(contextFor('A'));
    await guard.canActivate(contextFor('A'));
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);
  });
});

/** Issue #100: the per-instance budget partition and the refuse mode. */
describe('the protected fallback on the memory source (#100)', () => {
  const memoryHit = (count: number, resetSeconds = 12): RateLimitResult => ({
    source: 'memory',
    hit: { count, resetSeconds },
  });

  function configWith(
    N: number | undefined,
    L: number,
    mode?: 'partition' | 'refuse',
  ): ConfigService {
    return new ConfigService(
      productionEnvSchema.parse({
        ...BASE_ENV,
        RATE_LIMIT_ENABLED: 'true',
        RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX: String(L),
        RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX: String(L),
        RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX: String(L),
        RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX: String(L),
        RATE_LIMIT_ACCOUNT_LINK_MAX: String(L),
        ...(N === undefined ? {} : { RATE_LIMIT_MAX_INSTANCES: String(N) }),
        ...(mode === undefined ? {} : { RATE_LIMIT_PROTECTED_FALLBACK: mode }),
      }),
    );
  }

  function guardOver(config: ConfigService, bucket: string, answers: (n: number) => RateLimitResult) {
    let n = 0;
    const limiter: RateLimiter = { hit: () => Promise.resolve(answers((n += 1))) };
    const metrics = new RateLimitMetrics();
    return { guard: new PrincipalRateLimitGuard(reflectorFor(bucket), config, limiter, metrics), metrics };
  }

  it('computes the budget as max(1, floor(max / n))', () => {
    expect(fallbackMax(10, 1)).toBe(10);
    expect(fallbackMax(10, 3)).toBe(3);
    expect(fallbackMax(10, 10)).toBe(1);
    expect(fallbackMax(2, 5)).toBe(1);
  });

  it('with N=2, L=10 admits requests 1-5 on memory and answers the 6th 429 with Retry-After', async () => {
    const { guard, metrics } = guardOver(configWith(2, 10), 'patient_booking_create', memoryHit);
    for (let i = 1; i <= 5; i += 1) await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    const refusal = await refusalOf(guard.canActivate(contextFor('A')));
    expect(refusal.getStatus()).toBe(429);
    expect(refusal.retryAfterSeconds).toBe(12);
    expect(renderRateLimitMetrics(metrics.snapshot())).toContain(
      'medora_rate_limit_refused_total{bucket="patient_booking_create",source="memory"} 1',
    );
  });

  it.each([undefined, 1])('with N=%s the memory source keeps the full max (unchanged behaviour)', async (n) => {
    const { guard } = guardOver(configWith(n, 10), 'account_link', memoryHit);
    for (let i = 1; i <= 10; i += 1) await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);
  });

  it('does not apply N to a Redis count, and counts the refusal as source redis', async () => {
    const { guard, metrics } = guardOver(configWith(5, 10), 'patient_booking_create', (n) => redisHit(n));
    for (let i = 1; i <= 10; i += 1) await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);
    expect(renderRateLimitMetrics(metrics.snapshot())).toContain(
      'medora_rate_limit_refused_total{bucket="patient_booking_create",source="redis"} 1',
    );
  });

  it('does not apply N to a non-protected bucket counted in memory', async () => {
    const config = configWith(5, 10);
    const limiter: RateLimiter = { hit: () => Promise.resolve(memoryHit(config.rateLimit.max)) };
    const guard = new RateLimitGuard(reflectorFor('auth'), config, limiter);
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it.each(['patient_booking_create', 'account_link'])(
    'refuse mode answers %s 503 rate_limit_unavailable on the memory source',
    async (bucket) => {
      const { guard } = guardOver(configWith(2, 10, 'refuse'), bucket, () => memoryHit(1));
      const refusal = await refusalOf(guard.canActivate(contextFor('A')));
      expect(refusal.getStatus()).toBe(503);
      expect(refusal.code).toBe('rate_limit_unavailable');
      expect(refusal.retryAfterSeconds).toBeGreaterThan(0);
    },
  );

  it('refuse mode still enforces normally on the Redis source', async () => {
    const { guard } = guardOver(configWith(2, 10, 'refuse'), 'patient_booking_create', (n) => redisHit(n));
    for (let i = 1; i <= 10; i += 1) await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);
  });

  it('refuse mode leaves a non-protected bucket on memory alone', async () => {
    const config = configWith(2, 10, 'refuse');
    const limiter: RateLimiter = { hit: () => Promise.resolve(memoryHit(1)) };
    await expect(new RateLimitGuard(reflectorFor('auth'), config, limiter).canActivate(context)).resolves.toBe(true);
  });
});
