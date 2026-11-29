import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { AUTHENTICATED_USER } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import { ConfigService } from '../../config';
import type { Env } from '../../config/env.schema';
import { RateLimitMetrics, renderRateLimitMetrics } from '../metrics';

import { MemoryRateLimiter } from './memory-rate-limiter';
import { RATE_LIMIT_BUCKET } from './rate-limit.decorator';
import { PrincipalRateLimitGuard, RateLimitGuard } from './rate-limit.guard';
import type { CounterStore, RateLimitHit, RateLimiter, RateLimitResult } from './rate-limit.types';
import { ResilientRateLimiter } from './resilient-rate-limiter';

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

function configFor(options: { enabled: boolean; appEnv?: Env['APP_ENV'] }): ConfigService {
  return new ConfigService({
    APP_ENV: options.appEnv ?? 'test',
    RATE_LIMIT_ENABLED: options.enabled,
    RATE_LIMIT_AUTH_MAX: 3,
    RATE_LIMIT_AUTH_WINDOW_SECONDS: 60,
    RATE_LIMIT_PATIENT_BOOKING_MAX: BOOKING_MAX,
    RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS: 30,
    RATE_LIMIT_ACCOUNT_LINK_MAX: LINK_MAX,
    RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS: 30,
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
      bucket: ['auth', 'patient_booking'],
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
      bucket: ['auth', 'patient_booking'],
      answer: redisHit(1),
      principal: true,
    });
    await expect(guard.canActivate(contextFor('user-a'))).resolves.toBe(true);
    expect(calls).toEqual(['patient_booking:u:user-a']);
    expect(windows).toEqual([30]);
  });

  it('answers 429 with Retry-After past the bucket max, using the bucket max not the auth one', async () => {
    const { guard } = guardWith({
      enabled: true,
      bucket: 'patient_booking',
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
      bucket: 'patient_booking',
      answer: { source: 'unavailable' },
      principal: true,
    });
    await expect(off.guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect(off.calls).toEqual([]);
  });

  it.each(['patient_booking', 'account_link'])(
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

  it.each(['patient_booking', 'account_link'])(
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
    const guard = principalGuard(limiter, 'patient_booking');
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);

    const text = renderRateLimitMetrics(metrics.snapshot());
    expect(text).toContain('medora_rate_limit_fallback_total{bucket="patient_booking"} 3');
    expect(text).toContain('medora_rate_limit_backend{state="memory"} 1');
    expect(text).toContain('medora_rate_limit_backend{state="redis"} 0');
  });

  it('isolates users and isolates protected operations from each other', async () => {
    const { limiter } = resilientOver({ value: false });
    const booking = principalGuard(limiter, 'patient_booking');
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

    const protectedGuard = principalGuard(limiter, 'patient_booking');
    const refusal = await refusalOf(protectedGuard.canActivate(contextFor('A')));
    expect(refusal.getStatus()).toBe(503);
    expect(refusal.code).toBe('rate_limit_unavailable');

    const auth = new RateLimitGuard(reflectorFor('auth'), configFor({ enabled: true }), limiter);
    await expect(auth.canActivate(context)).resolves.toBe(true);

    const text = renderRateLimitMetrics(metrics.snapshot());
    expect(text).toContain('medora_rate_limit_unavailable_total{bucket="patient_booking"} 1');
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
      reflectorFor('patient_booking'),
      configFor({ enabled: false, appEnv: 'production' }),
      limiter,
    );
    await guard.canActivate(contextFor('A'));
    await guard.canActivate(contextFor('A'));
    expect((await refusalOf(guard.canActivate(contextFor('A')))).getStatus()).toBe(429);
  });
});
