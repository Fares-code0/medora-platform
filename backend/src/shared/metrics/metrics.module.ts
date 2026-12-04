import { Module } from '@nestjs/common';

import { MetricsRegistry } from './metrics.registry';
import { RateLimitMetrics } from './rate-limit-metrics';

/** In-process metrics (M38.1). See `metrics.registry.ts`. */
@Module({
  providers: [MetricsRegistry, RateLimitMetrics],
  exports: [MetricsRegistry, RateLimitMetrics],
})
export class MetricsKernelModule {}
