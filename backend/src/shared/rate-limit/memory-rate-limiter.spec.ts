import { Logger } from '@nestjs/common';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { MemoryRateLimiter } from './memory-rate-limiter';
import type { CounterStore } from './rate-limit.types';
import { ResilientRateLimiter } from './resilient-rate-limiter';
import { RateLimitMetrics } from '../metrics';

describe('MemoryRateLimiter', () => {
  it('counts a fixed window that traffic cannot extend, then starts a new one', async () => {
    let now = 1_000_000;
    const limiter = new MemoryRateLimiter(10, () => now);

    expect(await limiter.hit('k', 60)).toEqual({ count: 1, resetSeconds: 60 });
    now += 30_000;
    expect(await limiter.hit('k', 60)).toEqual({ count: 2, resetSeconds: 30 });
    now += 30_000;
    expect(await limiter.hit('k', 60)).toEqual({ count: 1, resetSeconds: 60 });
  });

  it('keeps keys apart', async () => {
    const limiter = new MemoryRateLimiter();
    await limiter.hit('a', 60);
    expect((await limiter.hit('b', 60))?.count).toBe(1);
  });

  it('prunes expired windows to make room, but never evicts a live counter', async () => {
    let now = 0;
    const limiter = new MemoryRateLimiter(2, () => now);
    await limiter.hit('a', 10);
    await limiter.hit('b', 100);

    // Full of live counters: a new key cannot be counted, and 'b' is untouched.
    expect(await limiter.hit('c', 10)).toBeNull();
    expect((await limiter.hit('b', 100))?.count).toBe(2);

    // 'a' expires: it is pruned, and 'c' fits.
    now = 11_000;
    expect((await limiter.hit('c', 10))?.count).toBe(1);
    expect(limiter.size).toBe(2);
  });

  it('keeps counting an existing key when full', async () => {
    const limiter = new MemoryRateLimiter(1);
    await limiter.hit('a', 60);
    expect((await limiter.hit('a', 60))?.count).toBe(2);
  });
});

describe('ResilientRateLimiter state', () => {
  it('reports each transition once and recovers', async () => {
    let redisUp = true;
    const redis: CounterStore = {
      hit: () => Promise.resolve(redisUp ? { count: 1, resetSeconds: 5 } : null),
    };
    const states: string[] = [];
    const metrics = new RateLimitMetrics();
    const original = metrics.setBackend.bind(metrics);
    metrics.setBackend = (state) => {
      states.push(state);
      original(state);
    };
    const limiter = new ResilientRateLimiter(redis, new MemoryRateLimiter(), metrics);

    expect((await limiter.hit('auth', 'x', 60)).source).toBe('redis');
    redisUp = false;
    expect((await limiter.hit('auth', 'x', 60)).source).toBe('memory');
    expect((await limiter.hit('auth', 'x', 60)).source).toBe('memory');
    redisUp = true;
    expect((await limiter.hit('auth', 'x', 60)).source).toBe('redis');

    expect(states).toEqual(['redis', 'memory', 'redis']);
  });
});

describe('ResilientRateLimiter protected memory pool (M1)', () => {
  it('an address-keyed store filled to its cap does not 503 a protected bucket', async () => {
    const down: CounterStore = { hit: () => Promise.resolve(null) };
    const limiter = new ResilientRateLimiter(down, new MemoryRateLimiter(2), undefined, new MemoryRateLimiter(2));

    expect((await limiter.hit('auth', 'ip-1', 60)).source).toBe('memory');
    expect((await limiter.hit('patient_ai', 'ip-2', 60)).source).toBe('memory');
    // The address pool is full of live counters: a new address cannot be counted.
    expect((await limiter.hit('auth', 'ip-3', 60)).source).toBe('unavailable');

    // Protected buckets have their own capacity.
    expect((await limiter.hit('patient_booking_create', 'u:1', 60)).source).toBe('memory');
    expect((await limiter.hit('account_link', 'u:2', 60)).source).toBe('memory');
    // And are only refused when their own store is full.
    expect((await limiter.hit('patient_booking_create', 'u:3', 60)).source).toBe('unavailable');
  });
});

describe('ResilientRateLimiter per-pool transitions (log flood)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('Redis down + protected pool full + address pool counting: one log per pool, not per request', async () => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const down: CounterStore = { hit: () => Promise.resolve(null) };
    const states: string[] = [];
    const metrics = new RateLimitMetrics();
    const original = metrics.setBackend.bind(metrics);
    metrics.setBackend = (state) => {
      states.push(state);
      original(state);
    };
    // The protected pool holds one live counter, so any other user is refused.
    const protectedMemory = new MemoryRateLimiter(1);
    const limiter = new ResilientRateLimiter(down, new MemoryRateLimiter(), metrics, protectedMemory);
    await limiter.hit('patient_booking_create', 'u:first', 60);
    warn.mockClear();
    error.mockClear();
    states.length = 0;

    for (let i = 0; i < 10; i += 1) {
      expect((await limiter.hit('patient_booking_create', `u:${String(i)}x`, 60)).source).toBe('unavailable');
      expect((await limiter.hit('auth', `ip-${String(i)}`, 60)).source).toBe('memory');
    }

    // Protected pool: memory -> unavailable once. Address pool: redis -> memory once.
    expect(error).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(log).not.toHaveBeenCalled();
    // The gauge is the worst state across pools and settles, instead of flapping.
    expect(states).toEqual(['unavailable']);
  });
});
