import type { Request, Response } from 'express';
import { describe, expect, it } from 'vitest';

import { AppException } from '../../common/errors/app.exception';
import type { ConfigService } from '../../config';
import type { CacheService } from '../../shared/cache';
import type { JobMetricsService } from '../../shared/jobs';
import { MetricsRegistry, RateLimitMetrics, renderRateLimitMetrics } from '../../shared/metrics';

import type { PrismaService } from '../../shared/database';
import { renderPoolMetrics } from '../../shared/metrics';
import { MetricsController } from './metrics.controller';

/**
 * The scrape endpoint's gate (M38.1). The token-set path runs over HTTP in
 * `test/metrics.e2e-spec.ts`; the unset path is here because one e2e
 * application boots with one environment.
 */
describe('MetricsController', () => {
  it('answers 404 — the route does not exist — while METRICS_TOKEN is unset', () => {
    const controller = new MetricsController(
      { metricsToken: undefined } as ConfigService,
      new MetricsRegistry(),
      { all: () => [] } as unknown as JobMetricsService,
      { metrics: () => [] } as unknown as CacheService,
      new RateLimitMetrics(),
      { poolStats: () => ({ max: 10, total: 0, idle: 0, waiting: 0 }) } as unknown as PrismaService,
    );

    let thrown: unknown;
    try {
      controller.metrics({ headers: {} } as Request, {} as Response);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(AppException);
    expect((thrown as AppException).getStatus()).toBe(404);
  });

  it('renders the rate-limit counters and the backend gauge', () => {
    const metrics = new RateLimitMetrics();
    metrics.observeFallback('patient_booking');
    metrics.observeUnavailable('account_link');
    metrics.setBackend('memory');

    const text = renderRateLimitMetrics(metrics.snapshot());

    expect(text).toContain('# TYPE medora_rate_limit_fallback_total counter');
    expect(text).toContain('medora_rate_limit_fallback_total{bucket="patient_booking"} 1');
    expect(text).toContain('medora_rate_limit_unavailable_total{bucket="account_link"} 1');
    expect(text).toContain('# TYPE medora_rate_limit_backend gauge');
    expect(text).toContain('medora_rate_limit_backend{state="memory"} 1');
    expect(text).toContain('medora_rate_limit_backend{state="redis"} 0');
  });

  it('renders the refused counter by bucket and source, and the max-instances gauge (#100)', () => {
    const metrics = new RateLimitMetrics();

    const initial = renderRateLimitMetrics(metrics.snapshot());
    expect(initial).toContain('# TYPE medora_rate_limit_refused_total counter');
    expect(initial).toContain('# TYPE medora_rate_limit_max_instances gauge');
    expect(initial).toContain('medora_rate_limit_max_instances 1\n');
    expect(initial).not.toContain('medora_rate_limit_refused_total{');

    metrics.observeRefused('patient_booking', 'memory');
    metrics.observeRefused('patient_booking', 'memory');
    metrics.observeRefused('patient_booking', 'redis');
    metrics.observeRefused('account_link', 'redis');
    metrics.setMaxInstances(4);

    const text = renderRateLimitMetrics(metrics.snapshot());
    expect(text).toContain('medora_rate_limit_refused_total{bucket="patient_booking",source="memory"} 2');
    expect(text).toContain('medora_rate_limit_refused_total{bucket="patient_booking",source="redis"} 1');
    expect(text).toContain('medora_rate_limit_refused_total{bucket="account_link",source="redis"} 1');
    expect(text).toContain('medora_rate_limit_max_instances 4\n');
  });

  it('renders the pool gauges with active = total - idle (ADR-057)', () => {
    const text = renderPoolMetrics({ max: 10, total: 6, idle: 2, waiting: 3 });
    expect(text).toContain('# TYPE medora_db_pool_waiting_requests gauge');
    expect(text).toContain('medora_db_pool_max 10\n');
    expect(text).toContain('medora_db_pool_connections 6\n');
    expect(text).toContain('medora_db_pool_idle_connections 2\n');
    expect(text).toContain('medora_db_pool_active_connections 4\n');
    expect(text).toContain('medora_db_pool_waiting_requests 3\n');
  });
});
