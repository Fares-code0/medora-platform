import { Logger, Module, type OnModuleInit } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { ConfigService } from '../../config';
import { MetricsKernelModule, RateLimitMetrics } from '../metrics';

import { MemoryRateLimiter } from './memory-rate-limiter';
import { RateLimitGuard, fallbackMax } from './rate-limit.guard';
import { RATE_LIMITER, type RateLimiter } from './rate-limit.types';
import { RedisRateLimiter } from './redis-rate-limiter';
import { ResilientRateLimiter } from './resilient-rate-limiter';

/**
 * The per-client rate limit (M37.2). See `rate-limit.guard.ts`.
 */
@Module({
  imports: [MetricsKernelModule],
  providers: [
    {
      provide: RATE_LIMITER,
      inject: [ConfigService, RateLimitMetrics],
      // Redis is opened only when something is counted: the flag is on, or
      // this is production (where the protected buckets are always counted,
      // `rate-limit.guard.ts`). Otherwise the limiter is memory-only and is
      // never asked, so no connection is made.
      useFactory: (config: ConfigService, metrics: RateLimitMetrics): RateLimiter => {
        const counting = config.rateLimit.enabled || config.env.APP_ENV === 'production';
        const { maxInstances } = config.rateLimitFallback;
        metrics.setMaxInstances(maxInstances);
        return new ResilientRateLimiter(
          counting ? new RedisRateLimiter(config.redisUrl) : null,
          new MemoryRateLimiter(),
          metrics,
          // Own capacity for the protected (per-user) buckets: address-keyed
          // floods cannot fill it.
          new MemoryRateLimiter(),
          {
            maxInstances,
            budgets: {
              patient_booking: fallbackMax(config.env.RATE_LIMIT_PATIENT_BOOKING_MAX, maxInstances),
              account_link: fallbackMax(config.env.RATE_LIMIT_ACCOUNT_LINK_MAX, maxInstances),
            },
          },
        );
      },
    },
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
  // The guards registered by other modules (AuthModule) resolve RateLimitMetrics through this.
  exports: [RATE_LIMITER, MetricsKernelModule],
})
export class RateLimitKernelModule implements OnModuleInit {
  private readonly logger = new Logger('RateLimit');

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
    this.logFallbackPartition();
    const { enabled, max, windowSeconds } = this.config.rateLimit;

    if (!enabled) {
      this.logger.log(
        this.config.env.APP_ENV === 'production'
          ? 'RATE_LIMIT_ENABLED is off — the public credential routes are limited per account only; the per-user protected buckets (patient_booking, account_link) are still enforced in production.'
          : 'RATE_LIMIT_ENABLED is off — the public credential routes are limited per account only.',
      );
      return;
    }

    this.logger.log(
      `Credential routes limited to ${String(max)} requests per ${String(windowSeconds)} s per client address.`,
    );

    // Stated at boot rather than refused: with no proxy in front, trusting
    // none is correct. Behind one it is the misconfiguration that throttles
    // everyone together, and the operator is the one who knows which.
    if (this.config.trustProxy === false) {
      this.logger.warn(
        'TRUST_PROXY is unset: the limit keys on the TCP peer. Behind a load balancer every client shares its address — set TRUST_PROXY (docs/RATE_LIMITING.md).',
      );
    }
  }

  /** #100: what the protected buckets do while Redis is down, stated at boot. */
  private logFallbackPartition(): void {
    const { maxInstances, explicit, mode } = this.config.rateLimitFallback;
    const { env } = this.config;
    if (mode === 'refuse') {
      this.logger.log(
        'RATE_LIMIT_PROTECTED_FALLBACK=refuse: while Redis is down the protected buckets (patient_booking, account_link) answer 503 rate_limit_unavailable.',
      );
    } else {
      this.logger.log(
        `Protected-bucket fallback while Redis is down: RATE_LIMIT_MAX_INSTANCES=${String(maxInstances)}, mode=partition, per-instance budget patient_booking=${String(fallbackMax(env.RATE_LIMIT_PATIENT_BOOKING_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_BOOKING_WINDOW_SECONDS)}s, account_link=${String(fallbackMax(env.RATE_LIMIT_ACCOUNT_LINK_MAX, maxInstances))}/${String(env.RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS)}s.`,
      );
    }
    if (env.APP_ENV === 'production' && maxInstances === 1 && !explicit && mode === 'partition') {
      this.logger.warn(
        'RATE_LIMIT_MAX_INSTANCES is not set: the Redis-outage fallback limits for patient_booking and account_link are per instance, so N running instances allow up to N x the limit. The global bound holds only if RATE_LIMIT_MAX_INSTANCES is an upper bound on the processes that can serve one user within a window, including rolling-deploy surge and restarts.',
      );
    }
  }
}
