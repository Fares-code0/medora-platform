import type { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';

import { AUTHENTICATED_USER } from '../../common/auth/authenticated-user';
import { ConfigService } from '../../config';
import { productionEnvSchema } from '../../config/env.schema';

import { MemoryRateLimiter } from './memory-rate-limiter';
import { RATE_LIMIT_BUCKET } from './rate-limit.decorator';
import { PrincipalRateLimitGuard } from './rate-limit.guard';
import type { CounterStore, RateLimitHit } from './rate-limit.types';
import { ResilientRateLimiter } from './resilient-rate-limiter';

/**
 * Issue #100, option C: the per-instance budget partition, simulated.
 *
 * Each "instance" is its own full stack (own memory counter, own resilient
 * limiter, own guard) over a Redis that is down, all reading one injected
 * clock. One user's requests are spread over the instances and the total
 * admitted within one window is counted.
 *
 * The bound proved here holds ONLY when the number of distinct processes that
 * serve the user in the window is at most N (`RATE_LIMIT_MAX_INSTANCES`).
 * That is a deployment assumption, not something the code can enforce; the
 * counterexample specs below pin what happens when it is violated.
 */
const WINDOW_SECONDS = 60;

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

function configFor(N: number, L: number, mode: 'partition' | 'refuse' = 'partition'): ConfigService {
  return new ConfigService(
    productionEnvSchema.parse({
      ...BASE_ENV,
      RATE_LIMIT_ENABLED: 'true',
      RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX: String(L),
      RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX: String(L),
      RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX: String(L),
      RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX: String(L),
      RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS: String(WINDOW_SECONDS),
      RATE_LIMIT_ACCOUNT_LINK_MAX: String(L),
      RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS: String(WINDOW_SECONDS),
      RATE_LIMIT_MAX_INSTANCES: String(N),
      RATE_LIMIT_PROTECTED_FALLBACK: mode,
    }),
  );
}

class Clock {
  constructor(public ms = 1_000_000) {}
  now = (): number => this.ms;
  advanceSeconds(seconds: number): void {
    this.ms += seconds * 1_000;
  }
}

interface Redis extends CounterStore {
  up: boolean;
}

/** A shared Redis stand-in that can be switched off, with a fixed window per key. */
function fakeRedis(clock: Clock): Redis {
  const windows = new Map<string, { count: number; expiresAt: number }>();
  const redis: Redis = {
    up: false,
    hit: (key, windowSeconds): Promise<RateLimitHit | null> => {
      if (!redis.up) return Promise.resolve(null);
      let window = windows.get(key);
      if (window === undefined || window.expiresAt <= clock.now()) {
        window = { count: 0, expiresAt: clock.now() + windowSeconds * 1_000 };
        windows.set(key, window);
      }
      window.count += 1;
      return Promise.resolve({
        count: window.count,
        resetSeconds: Math.max(1, Math.ceil((window.expiresAt - clock.now()) / 1_000)),
      });
    },
  };
  return redis;
}

function contextFor(userId: string): ExecutionContext {
  return {
    getHandler: () => () => undefined,
    getClass: () => class {},
    switchToHttp: () => ({ getRequest: () => ({ ip: '203.0.113.7', [AUTHENTICATED_USER]: { id: userId } }) }),
  } as unknown as ExecutionContext;
}

function reflectorFor(bucket: string): Reflector {
  const reflector = new Reflector();
  reflector.getAllAndOverride = ((key: string) =>
    key === RATE_LIMIT_BUCKET ? bucket : undefined) as Reflector['getAllAndOverride'];
  return reflector;
}

/** One process: its own memory counters and guard; Redis (shared) is injected. */
interface Instance {
  /** True when admitted, false when refused 429. Any other failure rethrows. */
  request(user: string, bucket?: string): Promise<boolean>;
}

function instance(config: ConfigService, clock: Clock, redis: Redis): Instance {
  const limiter = new ResilientRateLimiter(
    redis,
    new MemoryRateLimiter(50_000, clock.now),
    undefined,
    new MemoryRateLimiter(50_000, clock.now),
  );
  const guards = new Map<string, PrincipalRateLimitGuard>();
  return {
    async request(user, bucket = 'patient_booking_create') {
      let guard = guards.get(bucket);
      if (guard === undefined) {
        guard = new PrincipalRateLimitGuard(reflectorFor(bucket), config, limiter);
        guards.set(bucket, guard);
      }
      try {
        return await guard.canActivate(contextFor(user));
      } catch (error) {
        if ((error as { getStatus?: () => number }).getStatus?.() === 429) return false;
        throw error;
      }
    },
  };
}

/** Deterministic PRNG (mulberry32) so the random distribution is reproducible. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

async function admitted(
  instances: readonly Instance[],
  pick: (i: number) => number,
  requests: number,
  user = 'user-a',
  bucket = 'patient_booking_create',
): Promise<number> {
  let total = 0;
  for (let i = 0; i < requests; i += 1) {
    const target = instances[pick(i)];
    if (target === undefined) throw new Error('no instance');
    if (await target.request(user, bucket)) total += 1;
  }
  return total;
}

const GRID = Array.from({ length: 10 }, (_, k) => k + 1).flatMap((N) =>
  Array.from({ length: 20 - N + 1 }, (_, k) => [N, N + k] as const),
);

describe('per-instance budget partition (#100): K <= N instances stay within L', () => {
  it.each(GRID)('N=%i, L=%i: round-robin, all-on-one and seeded-random never exceed L', async (N, L) => {
    const budget = Math.floor(L / N);
    const flood = 3 * L;

    // Round-robin over exactly N instances saturates every budget.
    const clockRr = new Clock();
    const redisRr = fakeRedis(clockRr);
    const rr = Array.from({ length: N }, () => instance(configFor(N, L), clockRr, redisRr));
    expect(await admitted(rr, (i) => i % N, flood)).toBe(N * budget);

    // Everything on one instance: exactly one budget.
    const clockOne = new Clock();
    const redisOne = fakeRedis(clockOne);
    const one = Array.from({ length: N }, () => instance(configFor(N, L), clockOne, redisOne));
    expect(await admitted(one, () => 0, flood)).toBe(budget);

    // Random spread over K in 1..N instances.
    for (let K = 1; K <= N; K += 1) {
      const clock = new Clock();
      const redis = fakeRedis(clock);
      const stacks = Array.from({ length: K }, () => instance(configFor(N, L), clock, redis));
      const random = seeded(N * 1000 + L * 10 + K);
      const total = await admitted(stacks, () => Math.floor(random() * K), flood * 2);
      expect(total).toBeLessThanOrEqual(L);
    }
  });

  it('isolates different users and different protected buckets', async () => {
    const clock = new Clock();
    const redis = fakeRedis(clock);
    const a = instance(configFor(2, 10), clock, redis);
    expect(await admitted([a], () => 0, 20, 'user-a', 'patient_booking_create')).toBe(5);
    expect(await admitted([a], () => 0, 20, 'user-b', 'patient_booking_create')).toBe(5);
    expect(await admitted([a], () => 0, 20, 'user-a', 'account_link')).toBe(5);
  });

  it('admits exactly floor(L/N) of 50 concurrent hits on one instance', async () => {
    const clock = new Clock();
    const a = instance(configFor(3, 10), clock, fakeRedis(clock));
    const results = await Promise.all(Array.from({ length: 50 }, () => a.request('user-a')));
    expect(results.filter(Boolean)).toHaveLength(3);
  });

  it('resets the budget when the window expires', async () => {
    const clock = new Clock();
    const a = instance(configFor(2, 10), clock, fakeRedis(clock));
    expect(await admitted([a], () => 0, 10)).toBe(5);
    clock.advanceSeconds(WINDOW_SECONDS - 1);
    expect(await admitted([a], () => 0, 3)).toBe(0);
    clock.advanceSeconds(2);
    expect(await admitted([a], () => 0, 10)).toBe(5);
  });

  it('on recovery serves the full L from Redis, and a transition spends at most 2L', async () => {
    const N = 2;
    const L = 10;
    const clock = new Clock();
    const redis = fakeRedis(clock);
    const stacks = Array.from({ length: N }, () => instance(configFor(N, L), clock, redis));

    const duringOutage = await admitted(stacks, (i) => i % N, 3 * L);
    expect(duringOutage).toBe(N * Math.floor(L / N));

    redis.up = true; // same window: Redis starts from its own count
    const afterRecovery = await admitted(stacks, (i) => i % N, 3 * L);
    expect(afterRecovery).toBe(L);
    expect(duringOutage + afterRecovery).toBeLessThanOrEqual(2 * L);

    // A fresh window after recovery is the full L, shared across instances.
    clock.advanceSeconds(WINDOW_SECONDS + 1);
    expect(await admitted(stacks, (i) => i % N, 3 * L)).toBe(L);
  });

  it('refuse mode admits nothing from memory on any instance', async () => {
    const clock = new Clock();
    const redis = fakeRedis(clock);
    const a = instance(configFor(2, 10, 'refuse'), clock, redis);
    await expect(a.request('user-a')).rejects.toMatchObject({ code: 'rate_limit_unavailable' });
    redis.up = true;
    await expect(a.request('user-a')).resolves.toBe(true);
  });
});

describe('KNOWN LIMITATION (#100): the bound needs N >= distinct serving processes', () => {
  it('N+1 instances serving one user in a window exceed L', async () => {
    const N = 2;
    const L = 10;
    const clock = new Clock();
    const redis = fakeRedis(clock);
    const stacks = Array.from({ length: N + 1 }, () => instance(configFor(N, L), clock, redis));
    const total = await admitted(stacks, (i) => i % (N + 1), 5 * L);
    expect(total).toBe((N + 1) * Math.floor(L / N));
    expect(total).toBeGreaterThan(L);
  });

  it('a restart mid-window (fresh empty counter) hands the user a second budget', async () => {
    const N = 2;
    const L = 10;
    const clock = new Clock();
    const redis = fakeRedis(clock);
    const survivors = Array.from({ length: N }, () => instance(configFor(N, L), clock, redis));
    const before = await admitted(survivors, (i) => i % N, 5 * L);
    expect(before).toBe(L);

    const restarted = instance(configFor(N, L), clock, redis);
    const extra = await admitted([restarted], () => 0, 5 * L);
    expect(extra).toBe(Math.floor(L / N));
    expect(before + extra).toBeGreaterThan(L);
  });
});
