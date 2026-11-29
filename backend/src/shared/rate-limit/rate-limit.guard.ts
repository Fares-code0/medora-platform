import { type CanActivate, type ExecutionContext, Inject, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';

import { AUTHENTICATED_USER, type RequestWithUser } from '../../common/auth/authenticated-user';
import { AppException } from '../../common/errors/app.exception';
import { ConfigService } from '../../config';

import { RATE_LIMIT_BUCKET } from './rate-limit.decorator';
import {
  PRINCIPAL_KEYED_BUCKETS,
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
    case 'patient_booking':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_PATIENT_BOOKING_MAX,
        windowSeconds: env.RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS,
      };
    case 'account_link':
      return {
        enabled: env.RATE_LIMIT_ENABLED,
        max: env.RATE_LIMIT_ACCOUNT_LINK_MAX,
        windowSeconds: env.RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS,
      };
    default:
      return config.rateLimit;
  }
}

/**
 * Enforces `@RateLimited(bucket)` (M37.2). A global guard that is a no-op
 * on every route without the decorator, and on every route while
 * `RATE_LIMIT_ENABLED` is off.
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
 * ## An unavailable counter lets the request through
 *
 * Failing closed would turn a Redis outage into a sign-in outage for
 * everyone. The controls that protect a single account — the login
 * lockout, the OTP attempt cap, the mail cooldowns — are in PostgreSQL and
 * do not depend on this counter. The outage is logged once.
 */
abstract class BucketRateLimitGuard implements CanActivate {
  protected abstract readonly principalKeyed: boolean;

  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
    private readonly limiter: RateLimiter,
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
      const { enabled, max, windowSeconds } = limitFor(this.config, bucket);
      if (!enabled) continue;

      const hit = await this.limiter.hit(`${bucket}:${subject}`, windowSeconds);
      if (hit !== null && hit.count > max) {
        throw AppException.rateLimited(hit.resetSeconds, 'Too many requests. Try again shortly.');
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

  constructor(reflector: Reflector, config: ConfigService, @Inject(RATE_LIMITER) limiter: RateLimiter) {
    super(reflector, config, limiter);
  }
}

/**
 * The per-user buckets (#78). Registered in `AuthModule` after the access
 * token and authorization guards, so the principal exists and a request
 * refused on authentication or authorization is not charged to the user's
 * allowance. Same fail-open behaviour on an unavailable counter.
 */
@Injectable()
export class PrincipalRateLimitGuard extends BucketRateLimitGuard {
  protected readonly principalKeyed = true;

  constructor(reflector: Reflector, config: ConfigService, @Inject(RATE_LIMITER) limiter: RateLimiter) {
    super(reflector, config, limiter);
  }
}
