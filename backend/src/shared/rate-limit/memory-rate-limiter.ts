import type { CounterStore, RateLimitHit } from './rate-limit.types';

/** Hard ceiling on live counters: bounds memory under a key-flooding client. */
export const MEMORY_RATE_LIMIT_MAX_KEYS = 50_000;

interface Window {
  count: number;
  expiresAt: number;
}

/**
 * A fixed-window counter in this process's memory: the fallback behind
 * Redis (owner decision D2).
 *
 * ## Per instance
 *
 * The count is **this instance's only**. With N instances behind a load
 * balancer and Redis down, one user may spend up to N x the limit per
 * window — unless `RATE_LIMIT_MAX_INSTANCES` is set: then the guard admits
 * only floor(limit / N) per instance from this counter (Issue #100), which
 * bounds the total at the limit while N really bounds the serving processes
 * (see `fallbackMax` in rate-limit.guard.ts). That is the price of staying finite while Redis is away; it is
 * bounded, unlike the previous fail-open behaviour. There is no
 * gateway-level protection in this repository (the compose file is a
 * development stack; `frontend/vercel.json` has no API proxy), so a
 * deployment that needs a hard global ceiling must add one in front.
 *
 * ## Bounded
 *
 * At most `maxKeys` live counters. When the map is full, expired windows
 * are pruned first; if it is still full the limiter answers `null`
 * (cannot enforce) rather than evicting a live counter — evicting would let
 * a flooding client reset its own count. A new key in that state is
 * refused by the guard for a protected bucket.
 */
export class MemoryRateLimiter implements CounterStore {
  private readonly windows = new Map<string, Window>();

  constructor(
    private readonly maxKeys: number = MEMORY_RATE_LIMIT_MAX_KEYS,
    private readonly now: () => number = Date.now,
  ) {}

  hit(key: string, windowSeconds: number): Promise<RateLimitHit | null> {
    try {
      return Promise.resolve(this.count(key, windowSeconds));
    } catch {
      return Promise.resolve(null);
    }
  }

  /** Live counters, for tests and diagnostics. */
  get size(): number {
    return this.windows.size;
  }

  private count(key: string, windowSeconds: number): RateLimitHit | null {
    const now = this.now();
    const existing = this.windows.get(key);

    if (existing !== undefined && existing.expiresAt > now) {
      existing.count += 1;
      return { count: existing.count, resetSeconds: Math.max(1, Math.ceil((existing.expiresAt - now) / 1_000)) };
    }

    if (existing === undefined && this.windows.size >= this.maxKeys) {
      this.prune(now);
      if (this.windows.size >= this.maxKeys) return null;
    }

    this.windows.set(key, { count: 1, expiresAt: now + windowSeconds * 1_000 });
    return { count: 1, resetSeconds: windowSeconds };
  }

  private prune(now: number): void {
    for (const [key, window] of this.windows) {
      if (window.expiresAt <= now) this.windows.delete(key);
    }
  }
}
