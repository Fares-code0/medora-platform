import { Logger, Module, type OnModuleInit } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';

import { ConfigService } from '../../config';
import { MetricsKernelModule, RateLimitMetrics } from '../metrics';

import { MemoryRateLimiter } from './memory-rate-limiter';
import { rateLimitBootNotices } from './rate-limit-boot';
import { RateLimitGuard, fallbackMax } from './rate-limit.guard';
import { RATE_LIMITER, TWO_FACTOR_REENROLL_LIMIT, type RateLimiter } from './rate-limit.types';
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
      // this is production or staging (where the protected buckets, or the
      // assistants', are always counted, `rate-limit.guard.ts`). Otherwise the limiter is memory-only and is
      // never asked, so no connection is made.
      useFactory: (config: ConfigService, metrics: RateLimitMetrics): RateLimiter => {
        const counting = config.rateLimit.enabled || config.env.APP_ENV === 'production' || config.isStaging;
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
              patient_booking_create: fallbackMax(config.env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX, maxInstances),
              patient_booking_cancel: fallbackMax(config.env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX, maxInstances),
              patient_reschedule_request: fallbackMax(
                config.env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX,
                maxInstances,
              ),
              patient_reschedule_withdraw: fallbackMax(
                config.env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX,
                maxInstances,
              ),
              account_link: fallbackMax(config.env.RATE_LIMIT_ACCOUNT_LINK_MAX, maxInstances),
              patient_ai: fallbackMax(config.env.RATE_LIMIT_PATIENT_AI_MAX, maxInstances),
              patient_ai_thread: fallbackMax(config.env.RATE_LIMIT_PATIENT_AI_THREAD_MAX, maxInstances),
              ai_doctor: fallbackMax(config.env.RATE_LIMIT_AI_DOCTOR_MAX, maxInstances),
              ai_doctor_thread: fallbackMax(config.env.RATE_LIMIT_AI_DOCTOR_THREAD_MAX, maxInstances),
              patient_directory_search: fallbackMax(
                config.env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX,
                maxInstances,
              ),
              patient_message: fallbackMax(config.env.RATE_LIMIT_PATIENT_MESSAGE_MAX, maxInstances),
              two_factor_reenroll: fallbackMax(TWO_FACTOR_REENROLL_LIMIT.max, maxInstances),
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
    for (const { level, message } of rateLimitBootNotices(this.config)) {
      if (level === 'warn') this.logger.warn(message);
      else this.logger.log(message);
    }
  }

  /** #100: what the protected buckets do while Redis is down, stated at boot. */
  private logFallbackPartition(): void {
    const { maxInstances, explicit, mode } = this.config.rateLimitFallback;
    const { env } = this.config;
    if (mode === 'refuse') {
      this.logger.log(
        'RATE_LIMIT_PROTECTED_FALLBACK=refuse: while Redis is down the protected buckets (patient_booking_create, patient_booking_cancel, patient_reschedule_request, patient_reschedule_withdraw, account_link, patient_ai, patient_ai_thread, ai_doctor, ai_doctor_thread, patient_directory_search, patient_message, two_factor_reenroll) answer 503 rate_limit_unavailable.',
      );
    } else {
      this.logger.log(
        `Protected-bucket fallback while Redis is down: RATE_LIMIT_MAX_INSTANCES=${String(maxInstances)}, mode=partition, per-instance budget patient_booking_create=${String(fallbackMax(env.RATE_LIMIT_PATIENT_BOOKING_CREATE_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_BOOKING_CREATE_WINDOW_SECONDS)}s, patient_booking_cancel=${String(fallbackMax(env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_BOOKING_CANCEL_WINDOW_SECONDS)}s, patient_reschedule_request=${String(fallbackMax(env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_RESCHEDULE_REQUEST_WINDOW_SECONDS)}s, patient_reschedule_withdraw=${String(fallbackMax(env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_RESCHEDULE_WITHDRAW_WINDOW_SECONDS)}s, account_link=${String(fallbackMax(env.RATE_LIMIT_ACCOUNT_LINK_MAX, maxInstances))}/${String(env.RATE_LIMIT_ACCOUNT_LINK_WINDOW_SECONDS)}s, patient_ai=${String(fallbackMax(env.RATE_LIMIT_PATIENT_AI_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_AI_WINDOW_SECONDS)}s, ai_doctor=${String(fallbackMax(env.RATE_LIMIT_AI_DOCTOR_MAX, maxInstances))}/${String(env.RATE_LIMIT_AI_DOCTOR_WINDOW_SECONDS)}s, ai_doctor_thread=${String(fallbackMax(env.RATE_LIMIT_AI_DOCTOR_THREAD_MAX, maxInstances))}/${String(env.RATE_LIMIT_AI_DOCTOR_THREAD_WINDOW_SECONDS)}s, patient_ai_thread=${String(fallbackMax(env.RATE_LIMIT_PATIENT_AI_THREAD_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_AI_THREAD_WINDOW_SECONDS)}s, patient_directory_search=${String(fallbackMax(env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_DIRECTORY_SEARCH_WINDOW_SECONDS)}s, patient_message=${String(fallbackMax(env.RATE_LIMIT_PATIENT_MESSAGE_MAX, maxInstances))}/${String(env.RATE_LIMIT_PATIENT_MESSAGE_WINDOW_SECONDS)}s, two_factor_reenroll=${String(fallbackMax(TWO_FACTOR_REENROLL_LIMIT.max, maxInstances))}/${String(TWO_FACTOR_REENROLL_LIMIT.windowSeconds)}s.`,
      );
    }
    if (env.APP_ENV === 'production' && maxInstances === 1 && !explicit && mode === 'partition') {
      this.logger.warn(
        'RATE_LIMIT_MAX_INSTANCES is not set: the Redis-outage fallback limits for the four patient booking buckets, account_link, the four assistant buckets, patient_directory_search, patient_message and two_factor_reenroll are per instance, so N running instances allow up to N x the limit. The global bound holds only if RATE_LIMIT_MAX_INSTANCES is an upper bound on the processes that can serve one user within a window, including rolling-deploy surge and restarts.',
      );
    }
  }
}
