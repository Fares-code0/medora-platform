import { Logger, type OnModuleDestroy } from '@nestjs/common';

import type { RateLimitBackendState } from '../metrics';

import { PROTECTED_BUCKETS } from './rate-limit.types';
import type { CounterStore, RateLimitBucket, RateLimitHit, RateLimiter, RateLimitResult } from './rate-limit.types';

/** What the limiter reports to monitoring (satisfied by `RateLimitMetrics`). */
export interface RateLimitObserver {
  observeFallback(bucket: string): void;
  observeUnavailable(bucket: string): void;
  setBackend(state: RateLimitBackendState): void;
}

type Pool = 'protected' | 'address';

const SEVERITY: Record<RateLimitBackendState, number> = { redis: 0, memory: 1, unavailable: 2 };

function worst(a: RateLimitBackendState, b: RateLimitBackendState): RateLimitBackendState {
  return SEVERITY[a] >= SEVERITY[b] ? a : b;
}

/**
 * Redis first, per-instance memory behind it (owner decision D2).
 *
 * 1. Redis answers: `{ source: 'redis' }`. One count shared by every instance.
 * 2. Redis cannot (no connection, timeout, malformed reply): the same key is
 *    counted in this process's memory with the same window, so the limit
 *    stays finite: `{ source: 'memory' }`. Counters are per instance, so with
 *    N instances a user can spend up to N x the limit until Redis returns —
 *    unless `RATE_LIMIT_MAX_INSTANCES` partitions the protected budget
 *    (floor(limit / N) per instance, Issue #100), or
 *    `RATE_LIMIT_PROTECTED_FALLBACK=refuse` refuses memory-sourced requests.
 *    The memory counters are not copied back on recovery; the next window
 *    starts from Redis's own count.
 * 3. Memory cannot enforce either (its key cap is full of live counters, or
 *    it threw): `{ source: 'unavailable' }`. The guard then refuses a
 *    protected bucket 503 and lets an `auth` request through.
 *
 * The state transition (redis -> memory -> unavailable and back) is tracked
 * and logged per POOL (the protected pool and the address pool have separate
 * memory stores, so they can legitimately be in different states at once —
 * e.g. Redis down, the protected pool full ('unavailable') while the address
 * pool still counts ('memory')). A pool logs once per real change of its own
 * state, with the bucket name only — no key, user or address — so alternating
 * requests of the two pools do not log on every request.
 *
 * `medora_rate_limit_backend` reports the WORST state across the pools
 * (unavailable > memory > redis): it is `redis` only when every pool that has
 * been exercised is counting in Redis, and it changes only when that
 * aggregate changes. A pool no request has touched yet is assumed to be in the
 * initial state.
 */
export class ResilientRateLimiter implements RateLimiter, OnModuleDestroy {
  private readonly logger = new Logger('RateLimit');
  /** Per pool state: `protected` and `address` (see the class comment). */
  private readonly poolStates: Record<Pool, RateLimitBackendState>;
  /** The aggregate (worst) state last handed to the observer. */
  private state: RateLimitBackendState;

  /**
   * `primary` is `null` when no Redis is configured: memory-only, reported
   * as `memory` from the start.
   */
  constructor(
    private readonly primary: (CounterStore & Partial<OnModuleDestroy>) | null,
    private readonly memory: CounterStore,
    private readonly observer?: RateLimitObserver,
    /**
     * A separate memory store for the `PROTECTED_BUCKETS` (default: the same
     * as `memory`). Its capacity is then never spent by address-keyed
     * traffic (`auth`, `patient_ai`), so an anonymous flood from many
     * addresses during a Redis outage cannot make per-user protected
     * buckets answer 503 for everyone.
     */
    private readonly protectedMemory: CounterStore = memory,
    /**
     * Fallback partition (#100), for the transition log only: the instances
     * the protected budget is split across, and each protected bucket's
     * resulting per-instance budget. The guard enforces it, not this class.
     */
    private readonly partition: {
      readonly maxInstances: number;
      readonly budgets: Readonly<Partial<Record<RateLimitBucket, number>>>;
    } = { maxInstances: 1, budgets: {} },
  ) {
    this.state = primary === null ? 'memory' : 'redis';
    this.poolStates = { protected: this.state, address: this.state };
    observer?.setBackend(this.state);
  }

  /** The Redis store, if any (e2e fixtures check which one a harness bound). */
  get redis(): CounterStore | null {
    return this.primary;
  }

  async hit(bucket: RateLimitBucket, subject: string, windowSeconds: number): Promise<RateLimitResult> {
    const key = `${bucket}:${subject}`;

    if (this.primary !== null) {
      const fromRedis = await this.safely(this.primary, key, windowSeconds);
      if (fromRedis !== null) {
        this.transition('redis', bucket);
        return { source: 'redis', hit: fromRedis };
      }
    }

    const memory = PROTECTED_BUCKETS.includes(bucket) ? this.protectedMemory : this.memory;
    const fromMemory = await this.safely(memory, key, windowSeconds);
    if (fromMemory !== null) {
      this.transition('memory', bucket);
      this.observer?.observeFallback(bucket);
      return { source: 'memory', hit: fromMemory };
    }

    this.transition('unavailable', bucket);
    this.observer?.observeUnavailable(bucket);
    return { source: 'unavailable' };
  }

  async onModuleDestroy(): Promise<void> {
    await this.primary?.onModuleDestroy?.();
  }

  private async safely(
    store: CounterStore,
    key: string,
    windowSeconds: number,
  ): Promise<RateLimitHit | null> {
    try {
      return await store.hit(key, windowSeconds);
    } catch {
      return null;
    }
  }

  private transition(next: RateLimitBackendState, bucket: RateLimitBucket): void {
    const pool: Pool = PROTECTED_BUCKETS.includes(bucket) ? 'protected' : 'address';
    const previous = this.poolStates[pool];
    if (next === previous) return;
    this.poolStates[pool] = next;

    const aggregate = worst(this.poolStates.protected, this.poolStates.address);
    if (aggregate !== this.state) {
      this.state = aggregate;
      this.observer?.setBackend(aggregate);
    }

    const rateLimit = {
      rateLimit: 'backend-changed',
      from: previous,
      to: next,
      bucket,
      ...(pool === 'protected'
        ? { maxInstances: this.partition.maxInstances, perInstanceBudget: this.partition.budgets[bucket] }
        : {}),
    };
    if (next === 'redis') {
      this.logger.log(rateLimit, 'Rate-limit counter recovered: counting in Redis again.');
    } else if (next === 'memory') {
      this.logger.warn(
        rateLimit,
        this.primary === null
          ? 'Rate limiting in memory only (per instance).'
          : pool === 'protected'
            ? `Redis rate-limit counter unavailable: counting in memory, per instance (RATE_LIMIT_MAX_INSTANCES=${String(this.partition.maxInstances)}, per-instance budget ${String(this.partition.budgets[bucket] ?? 'max')} per window).`
            : 'Redis rate-limit counter unavailable: counting in memory (per instance, so up to N x the limit across N instances).',
      );
    } else {
      this.logger.error(
        rateLimit,
        'No rate-limit counter can enforce: protected routes answer 503 rate_limit_unavailable.',
      );
    }
  }
}
