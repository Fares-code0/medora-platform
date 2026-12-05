import { Module } from '@nestjs/common';

import { AiGatewayMetrics } from './ai-gateway-metrics';
import { MetricsRegistry } from './metrics.registry';
import { RateLimitMetrics } from './rate-limit-metrics';

/** In-process metrics (M38.1). See `metrics.registry.ts`. */
@Module({
  providers: [MetricsRegistry, RateLimitMetrics, AiGatewayMetrics],
  exports: [MetricsRegistry, RateLimitMetrics, AiGatewayMetrics],
})
export class MetricsKernelModule {}
