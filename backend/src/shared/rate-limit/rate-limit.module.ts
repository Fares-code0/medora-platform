import { Logger, Module, type OnModuleInit } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { ConfigService } from '../../config';
import { MetricsKernelModule, RateLimitMetrics } from '../metrics';

import { MemoryRateLimiter } from './memory-rate-limiter';
import { RateLimitGuard } from './rate-limit.guard';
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
        return new ResilientRateLimiter(
          counting ? new RedisRateLimiter(config.redisUrl) : null,
          new MemoryRateLimiter(),
          metrics,
          // Own capacity for the protected (per-user) buckets: address-keyed
          // floods cannot fill it.
          new MemoryRateLimiter(),
        );
      },
    },
    { provide: APP_GUARD, useClass: RateLimitGuard },
  ],
  exports: [RATE_LIMITER],
})
export class RateLimitKernelModule implements OnModuleInit {
  private readonly logger = new Logger('RateLimit');

  constructor(private readonly config: ConfigService) {}

  onModuleInit(): void {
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
}
