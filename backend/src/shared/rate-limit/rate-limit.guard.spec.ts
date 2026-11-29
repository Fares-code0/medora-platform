import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { AUTHENTICATED_USER } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import type { ConfigService } from '../../config';

import { RATE_LIMIT_BUCKET } from './rate-limit.decorator';
import { PrincipalRateLimitGuard, RateLimitGuard } from './rate-limit.guard';
import type { RateLimitHit, RateLimiter } from './rate-limit.types';

/**
 * `RateLimitGuard` (M37.2), with the counter faked. The counter itself is
 * `redis-rate-limiter.spec.ts`; the routes are `rate-limit.e2e-spec.ts`.
 */
function guardWith(options: {
  enabled: boolean;
  bucket: string | string[] | undefined;
  answer: RateLimitHit | null;
  principal?: boolean;
}): { guard: RateLimitGuard | PrincipalRateLimitGuard; keys: string[]; windows: number[] } {
  const keys: string[] = [];
  const windows: number[] = [];
  const limiter: RateLimiter = {
    hit: (key, window) => {
      keys.push(key);
      windows.push(window);
      return Promise.resolve(options.answer);
    },
  };
  const config = {
    rateLimit: { enabled: options.enabled, max: 3, windowSeconds: 60 },
    env: {
      RATE_LIMIT_ENABLED: options.enabled,
      RATE_LIMIT_PATIENT_BOOKING_MAX: 2,
      RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS: 30,
      RATE_LIMIT_ACCOUNT_LINK_MAX: 2,
      RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS: 30,
    },
  } as unknown as ConfigService;
  const reflector = new Reflector();
  reflector.getAllAndOverride = ((key: string) =>
    key === RATE_LIMIT_BUCKET ? options.bucket : undefined) as Reflector['getAllAndOverride'];

  const Guard = options.principal === true ? PrincipalRateLimitGuard : RateLimitGuard;
  return { guard: new Guard(reflector, config, limiter), keys, windows };
}

const context = {
  getHandler: () => () => undefined,
  getClass: () => class {},
  switchToHttp: () => ({ getRequest: () => ({ ip: '203.0.113.7' }) }),
} as unknown as ExecutionContext;

describe('RateLimitGuard', () => {
  it('ignores a route with no bucket', async () => {
    const { guard, keys } = guardWith({ enabled: true, bucket: undefined, answer: null });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(keys).toEqual([]);
  });

  it('counts nothing while the limit is disabled', async () => {
    const { guard, keys } = guardWith({ enabled: false, bucket: 'auth', answer: null });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(keys).toEqual([]);
  });

  it('keys the count on bucket and client address', async () => {
    const { guard, keys } = guardWith({
      enabled: true,
      bucket: 'auth',
      answer: { count: 3, resetSeconds: 10 },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(keys).toEqual(['auth:203.0.113.7']);
  });

  it('refuses past the limit with a 429 that says when to retry', async () => {
    const { guard } = guardWith({
      enabled: true,
      bucket: 'auth',
      answer: { count: 4, resetSeconds: 42 },
    });

    const refusal = await guard.canActivate(context).catch((error: unknown) => error);

    expect(refusal).toBeInstanceOf(AppException);
    expect((refusal as AppException).getStatus()).toBe(429);
    expect((refusal as AppException).retryAfterSeconds).toBe(42);
  });

  it('lets the request through when the counter is unavailable', async () => {
    const { guard } = guardWith({ enabled: true, bucket: 'auth', answer: null });
    await expect(guard.canActivate(context)).resolves.toBe(true);
  });

  it('does not count the per-user buckets before the principal exists (global guard)', async () => {
    const { guard, keys } = guardWith({
      enabled: true,
      bucket: ['auth', 'patient_booking'],
      answer: { count: 1, resetSeconds: 10 },
    });
    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(keys).toEqual(['auth:203.0.113.7']);
  });
});

const contextFor = (userId: string | undefined) =>
  ({
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({
      getRequest: () => ({ ip: '203.0.113.7', [AUTHENTICATED_USER]: userId === undefined ? undefined : { id: userId } }),
    }),
  }) as unknown as ExecutionContext;

describe('PrincipalRateLimitGuard (#78)', () => {
  it('keys a per-user bucket on the principal, with the bucket own window, and skips address buckets', async () => {
    const { guard, keys, windows } = guardWith({
      enabled: true,
      bucket: ['auth', 'patient_booking'],
      answer: { count: 1, resetSeconds: 10 },
      principal: true,
    });
    await expect(guard.canActivate(contextFor('user-a'))).resolves.toBe(true);
    expect(keys).toEqual(['patient_booking:u:user-a']);
    expect(windows).toEqual([30]);
  });

  it('answers 429 with Retry-After past the bucket max, using the bucket max not the auth one', async () => {
    const { guard } = guardWith({
      enabled: true,
      bucket: 'patient_booking',
      answer: { count: 3, resetSeconds: 17 },
      principal: true,
    });
    const refusal = await guard.canActivate(contextFor('user-a')).catch((error: unknown) => error);
    expect((refusal as AppException).getStatus()).toBe(429);
    expect((refusal as AppException).retryAfterSeconds).toBe(17);
  });

  it('isolates users: A past the limit is refused while B, with a fresh counter, is not', async () => {
    const counts = new Map<string, number>();
    const limiter: RateLimiter = {
      hit: (key) => {
        const count = (counts.get(key) ?? 0) + 1;
        counts.set(key, count);
        return Promise.resolve({ count, resetSeconds: 5 });
      },
    };
    const config = {
      rateLimit: { enabled: true, max: 3, windowSeconds: 60 },
      env: {
        RATE_LIMIT_ENABLED: true,
        RATE_LIMIT_ACCOUNT_LINK_MAX: 2,
        RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS: 60,
      },
    } as unknown as ConfigService;
    const reflector = new Reflector();
    reflector.getAllAndOverride = ((key: string) =>
      key === RATE_LIMIT_BUCKET ? ['account_link'] : undefined) as Reflector['getAllAndOverride'];
    const guard = new PrincipalRateLimitGuard(reflector, config, limiter);

    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    await expect(guard.canActivate(contextFor('A'))).resolves.toBe(true);
    const third = await guard.canActivate(contextFor('A')).catch((error: unknown) => error);
    expect((third as AppException).getStatus()).toBe(429);
    await expect(guard.canActivate(contextFor('B'))).resolves.toBe(true);
  });

  it('counts nothing while the limit is disabled, and fails open when the counter is unavailable', async () => {
    const off = guardWith({ enabled: false, bucket: 'patient_booking', answer: null, principal: true });
    await expect(off.guard.canActivate(contextFor('A'))).resolves.toBe(true);
    expect(off.keys).toEqual([]);
    const down = guardWith({ enabled: true, bucket: 'patient_booking', answer: null, principal: true });
    await expect(down.guard.canActivate(contextFor('A'))).resolves.toBe(true);
  });
});
