/**
 * Public API — in-process metrics (M38.1).
 *
 * Modules import from `shared/metrics`, never from a file inside it.
 */
export {
  AiGatewayMetrics,
  renderAiGatewayMetrics,
  type AiCircuitState,
  type AiGatewayOutcome,
  type AiGatewaySnapshot,
} from './ai-gateway-metrics';
export { applyHttpMetrics } from './http-metrics';
export { MetricsKernelModule } from './metrics.module';
export {
  LATENCY_BUCKETS,
  MetricsRegistry,
  UNMATCHED_ROUTE,
  renderCacheMetrics,
  renderJobMetrics,
  renderPoolMetrics,
  type CacheCounterRow,
  type JobCounters,
  type PoolGauges,
} from './metrics.registry';
export {
  RateLimitMetrics,
  renderRateLimitMetrics,
  type RateLimitBackendState,
  type RateLimitRefusalSource,
  type RateLimitSnapshot,
} from './rate-limit-metrics';
