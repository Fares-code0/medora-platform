/**
 * Public API — the per-client rate limit (M37.2).
 *
 * Modules import from `shared/rate-limit`, never from a file inside it.
 */
export { DeferRateLimitRefusal, RATE_LIMIT_BUCKET, RateLimited } from './rate-limit.decorator';
export {
  PrincipalRateLimitGuard,
  RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
  RateLimitGuard,
  deferredRateLimitRefusal,
  fallbackMax,
} from './rate-limit.guard';
export { RateLimitKernelModule } from './rate-limit.module';
export {
  AI_BUCKETS,
  PRINCIPAL_KEYED_BUCKETS,
  PROTECTED_BUCKETS,
  RATE_LIMITER,
  TWO_FACTOR_REENROLL_LIMIT,
  type CounterStore,
  type RateLimitBucket,
  type RateLimitHit,
  type RateLimiter,
  type RateLimitResult,
} from './rate-limit.types';
export { MEMORY_RATE_LIMIT_MAX_KEYS, MemoryRateLimiter } from './memory-rate-limiter';
export { RATE_LIMIT_KEY_PREFIX, RedisRateLimiter } from './redis-rate-limiter';
export { ResilientRateLimiter, type RateLimitObserver } from './resilient-rate-limiter';
