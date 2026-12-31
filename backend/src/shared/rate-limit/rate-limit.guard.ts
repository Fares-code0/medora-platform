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

import { RATE_LIMIT_BUCKET } from './rate-limit.decorator';
import {
  PRINCIPAL_KEYED_BUCKETS,
  PROTECTED_BUCKETS,
  RATE_LIMITER,
  type RateLimitBucket,
  type RateLimiter,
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
    default:
      return config.rateLimit;
  }
}

/**
 * Whether a bucket is counted at all. `RATE_LIMIT_ENABLED` switches every
 * bucket on; **in production the protected buckets are counted regardless**
 * (owner decision D2), so a deployment that never turned the flag on is not
 * left with unthrottled booking and account-link routes. Outside production
 * the flag keeps its meaning, so the e2e suites are not throttled.
 */
function isEnforced(config: ConfigService, bucket: RateLimitBucket, flag: boolean): boolean {
  if (flag) return true;
  return config.env.APP_ENV === 'production' && PROTECTED_BUCKETS.includes(bucket);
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

/**
 * Enforces `@RateLimited(bucket)` (M37.2). A global guard that is a no-op
 * on every route without the decorator, and on every bucket that is not
 * enforced: `RATE_LIMIT_ENABLED` off, except the protected buckets in
 * production (see `isEnforced`).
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
 * - `PROTECTED_BUCKETS` (the four patient booking buckets, `account_link`, `patient_ai_thread`, `patient_directory_search`, `patient_message`) answer 503
 *   `rate_limit_unavailable` + `Retry-After`. Never unlimited.
 * - the address-keyed buckets (`auth`, `patient_ai`) let the request through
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

    const request = context.switchToHttp().getRequest<Request & RequestWithUser>();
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
        if (PROTECTED_BUCKETS.includes(bucket)) throw rateLimitUnavailable();
        continue;
      }
      let ceiling = max;
      if (result.source === 'memory' && PROTECTED_BUCKETS.includes(bucket)) {
        // Redis is not counting: this instance's memory is. Either fail
        // closed, or admit only this instance's share of the budget (#100).
        const { maxInstances, mode } = this.config.rateLimitFallback;
        if (mode === 'refuse') throw rateLimitUnavailable();
        ceiling = fallbackMax(max, maxInstances);
      }
      if (result.hit.count > ceiling) {
        this.metrics?.observeRefused(bucket, result.source);
        throw AppException.rateLimited(result.hit.resetSeconds, 'Too many requests. Try again shortly.');
      }
    }
    return true;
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
 * allowance. The four patient booking buckets, `account_link` and `patient_ai_thread` are protected (no counter
 * means 503); `ai_doctor` is not (no counter lets the request through).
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
