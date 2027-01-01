import {
  type CanActivate,
  type ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { AUTHENTICATED_USER, type RequestWithUser } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import { ConfigService } from '../../config';
import { RateLimitMetrics } from '../metrics';

import { RATE_LIMIT_BUCKET, RATE_LIMIT_REFUSAL_DEFERRED } from './rate-limit.decorator';
import {
  AI_BUCKETS,
  PRINCIPAL_KEYED_BUCKETS,
  PROTECTED_BUCKETS,
  RATE_LIMITER,
  type RateLimitBucket,
  type RateLimiter,
  TWO_FACTOR_REENROLL_LIMIT,
} from './rate-limit.types';

/** The limit one bucket enforces: `RATE_LIMIT_<BUCKET>_*`, `auth` numbers for the older buckets. */
function limitFor(
  config: ConfigService,
  bucket: RateLimitBucket,
): { readonly enabled: boolean; readonly max: number; readonly windowSeconds: number } {
  const { env } = config;
  switch (bucket) {
    case 'patient_booking_create':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS,
      };
    case 'patient_booking_cancel':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_WINDOW_SECONDS,
      };
    case 'patient_reschedule_request':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_WINDOW_SECONDS,
      };
    case 'patient_reschedule_withdraw':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_WINDOW_SECONDS,
      };
    case 'account_link':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_ACCOUNT_LINK_MAX,
        windowSeconds: env.RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS,
      };
    case 'patient_ai_thread':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_AI_THREAD_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS,
      };
    case 'patient_ai':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_AI_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_AI_WINDOW_SECONDS,
      };
    case 'ai_doctor_thread':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_AI_DOCTOR_THREAD_MAX,
        windowSeconds: env.RATE_LIMIT_AI_DOCTOR_THREAD_WINDOW_SECONDS,
      };
    case 'ai_doctor':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_AI_DOCTOR_MAX,
        windowSeconds: env.RATE_LIMIT_AI_DOCTOR_WINDOW_SECONDS,
      };
    case 'patient_directory_search':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_WINDOW_SECONDS,
      };
    case 'patient_message':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_MESSAGE_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_MESSAGE_WINDOW_SECONDS,
      };
    case 'two_factor_reenroll':
      return { enabled: env.RATE_LIMIT_ENABLED, ...TWO_FACTOR_REENROLL_LIMIT };
    default:
      return config.rateLimit;
  }
}

/**
 * Whether a bucket is counted at all. `RATE_LIMIT_ENABLED` switches every
 * bucket on; **in production the protected buckets are counted regardless**
 * (owner decision D2), so a deployment that never turned the flag on is not
 * left with unthrottled booking and account-link routes. The assistants'
 * buckets are counted regardless in staging too (#269): a real provider may
 * be tried there. In development and test the flag keeps its meaning, so the
 * e2e suites are not throttled.
 */
function isEnforced(config: ConfigService, bucket: RateLimitBucket, flag: boolean): boolean {
  if (flag) return true;
  if (config.env.APP_ENV === 'production') return PROTECTED_BUCKETS.includes(bucket);
  return config.env.APP_ENV === 'staging' && (AI_BUCKETS as readonly RateLimitBucket[]).includes(bucket);
}

/**
 * Whether this request is one the bucket counts. `GET /patients` and its
 * export serve both a doctor's own list and the masked directory; only a
 * search of the directory is counted.
 */
function isCounted(bucket: RateLimitBucket, request: Request & RequestWithUser): boolean {
  if (bucket !== 'patient_directory_search') return true;
  return request[AUTHENTICATED_USER]?.role !== 'doctor' && request.query['q'] !== undefined;
}

/**
 * The per-instance admission ceiling while counting in memory (#100, option
 * C): `floor(max / n)`, never below 1. With `n` bounding the processes that
 * can serve one user in one window, the sum across instances is at most `max`.
 * The env schema guarantees `n <= max`, so the floor of 1 only matters to a
 * caller that bypasses it.
 */
export function fallbackMax(max: number, n: number): number {
  return Math.max(1, Math.floor(max / n));
}

/** Seconds a client is told to wait when no counter can enforce. */
export const RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 5;

/**
 * 503 `rate_limit_unavailable`: a protected bucket could not be counted
 * anywhere (Redis down and the in-memory fallback unable to enforce).
 * Refusing is the safe answer: the alternative is unlimited writes.
 */
export const rateLimitUnavailable = (): AppException =>
  new AppException(HttpStatus.SERVICE_UNAVAILABLE, {
    message: 'This action is temporarily unavailable. Try again shortly.',
    code: 'rate_limit_unavailable',
    retryAfterSeconds: RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS,
  });

/** Where a deferred refusal waits for its handler (`@DeferRateLimitRefusal`). */
const DEFERRED_REFUSAL = Symbol('deferredRateLimitRefusal');

type RequestWithRefusal = Request & RequestWithUser & { [DEFERRED_REFUSAL]?: AppException };

/** The refusal a `@DeferRateLimitRefusal` handler must raise, or `undefined` when the request is within its limit. */
export function deferredRateLimitRefusal(request: Request): AppException | undefined {
  return (request as RequestWithRefusal)[DEFERRED_REFUSAL];
}

/**
 * Enforces `@RateLimited(bucket)` (M37.2). A global guard that is a no-op
 * on every route without the decorator, and on every bucket that is not
 * enforced: `RATE_LIMIT_ENABLED` off, except the protected buckets in
 * production and the assistants' buckets in staging (see `isEnforced`).
 *
 * ## Keyed on `req.ip`, which is only as true as `TRUST_PROXY`
 *
 * Express derives `req.ip` from `X-Forwarded-For` only for the hops
 * `TRUST_PROXY` names (`config/trust-proxy.ts`); by default it is the TCP
 * peer, so a client cannot choose its own key by sending a header. Behind
 * a proxy that is not trusted, every client *is* the proxy — which is why
 * the limit ships disabled until the deployment's proxy is verified
 * (`docs/RATE_LIMITING.md`).
 *
 * ## An unavailable Redis no longer means no limit (D2)
 *
 * The limiter counts in Redis and, when Redis cannot answer, in this
 * instance's memory with the same max and window (`ResilientRateLimiter`).
 * Memory counters are per instance: unpartitioned, N instances would allow
 * up to N x the limit while Redis is down. `RATE_LIMIT_MAX_INSTANCES` (#100)
 * splits a protected bucket's budget to `floor(max / N)` per instance, and
 * `RATE_LIMIT_PROTECTED_FALLBACK=refuse` fails closed instead. Nothing in this repository sits in front of the API
 * (the compose file is a development stack; `frontend/vercel.json` proxies
 * nothing), so there is no gateway-level limit behind this one.
 *
 * Only when neither store can count (`source: 'unavailable'`) does the
 * bucket's policy apply:
 * - `PROTECTED_BUCKETS` answer 503 `rate_limit_unavailable` + `Retry-After`.
 *   Never unlimited.
 * - the address-keyed bucket (`auth`) lets the request through
 *   — the single remaining fail-open, kept so a total counter failure cannot
 *   become a sign-in outage. The controls that protect one account (login
 *   lockout, OTP attempt cap, mail cooldowns) live in PostgreSQL and do not
 *   depend on this counter.
 */
abstract class BucketRateLimitGuard implements CanActivate {
  protected abstract readonly principalKeyed: boolean;

  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly limiter: RateLimiter,
    private readonly metrics?: RateLimitMetrics,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const declared = this.reflector.getAllAndOverride<RateLimitBucket | RateLimitBucket[] | undefined>(
      RATE_LIMIT_BUCKET,
      [context.getHandler(), context.getClass()],
    );
    if (declared === undefined) return true;

    const buckets = (Array.isArray(declared) ? declared : [declared]).filter(
      (bucket) => PRINCIPAL_KEYED_BUCKETS.includes(bucket) === this.principalKeyed,
    );
    if (buckets.length === 0) return true;

    const request = context.switchToHttp().getRequest<RequestWithRefusal>();
    const refusal = await this.refusalFor(request, buckets);
    if (refusal === undefined) return true;

    const deferred = this.reflector.getAllAndOverride<boolean | undefined>(RATE_LIMIT_REFUSAL_DEFERRED, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (deferred !== true) throw refusal;
    request[DEFERRED_REFUSAL] = refusal;
    return true;
  }

  /** Counts the request against each bucket; the first one that refuses it decides. */
  private async refusalFor(
    request: RequestWithRefusal,
    buckets: readonly RateLimitBucket[],
  ): Promise<AppException | undefined> {
    const client = request.ip ?? 'unknown';
    // A principal-keyed bucket falls back to the address on a route that
    // somehow has no principal, so callers never share one key.
    const principal = this.principalKeyed ? request[AUTHENTICATED_USER]?.id : undefined;
    const subject = principal === undefined ? client : `u:${principal}`;

    for (const bucket of buckets) {
      if (!isCounted(bucket, request)) continue;
      const { enabled, max, windowSeconds } = limitFor(this.config, bucket);
      if (!isEnforced(this.config, bucket, enabled)) continue;

      const result = await this.limiter.hit(bucket, subject, windowSeconds);
      if (result.source === 'unavailable') {
        if (PROTECTED_BUCKETS.includes(bucket)) return rateLimitUnavailable();
        continue;
      }
      let ceiling = max;
      if (result.source === 'memory' && PROTECTED_BUCKETS.includes(bucket)) {
        // Redis is not counting: this instance's memory is. Either fail
        // closed, or admit only this instance's share of the budget (#100).
        const { maxInstances, mode } = this.config.rateLimitFallback;
        if (mode === 'refuse') return rateLimitUnavailable();
        ceiling = fallbackMax(max, maxInstances);
      }
      if (result.hit.count > ceiling) {
        this.metrics?.observeRefused(bucket, result.source);
        return AppException.rateLimited(result.hit.resetSeconds, 'Too many requests. Try again shortly.');
      }
    }
    return undefined;
  }
}

/**
 * The per-address buckets. Global, registered in the shared kernel, so it
 * runs *before* the access-token guard: no principal exists yet, which is
 * why the per-user buckets are not counted here.
 */
@Injectable()
export class RateLimitGuard extends BucketRateLimitGuard {
  protected readonly principalKeyed = false;

  constructor(
    reflector: Reflector,
    config: ConfigService,
    @Inject(RATE_LIMITER) limiter: RateLimiter,
    @Optional() metrics?: RateLimitMetrics,
  ) {
    super(reflector, config, limiter, metrics);
  }
}

/**
 * The per-user buckets (#78). Registered in `AuthModule` after the access
 * token and authorization guards, so the principal exists and a request
 * refused on authentication or authorization is not charged to the user's
 * allowance. Every per-user bucket is protected (no counter means 503).
 */
@Injectable()
export class PrincipalRateLimitGuard extends BucketRateLimitGuard {
  protected readonly principalKeyed = true;

  constructor(
    reflector: Reflector,
    config: ConfigService,
    @Inject(RATE_LIMITER) limiter: RateLimiter,
    @Optional() metrics?: RateLimitMetrics,
  ) {
    super(reflector, config, limiter, metrics);
  }
}
