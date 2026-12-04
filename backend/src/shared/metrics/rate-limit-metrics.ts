import { Injectable } from '@nestjs/common';

/** Where counting currently happens. */
export type RateLimitBackendState = 'redis' | 'memory' | 'unavailable';

const BACKEND_STATES: readonly RateLimitBackendState[] = ['redis', 'memory', 'unavailable'];

export interface RateLimitSnapshot {
  readonly fallback: ReadonlyMap<string, number>;
  readonly unavailable: ReadonlyMap<string, number>;
  readonly backend: RateLimitBackendState;
  readonly refused: ReadonlyMap<string, number>;
  readonly maxInstances: number;
}

/** Which store's count produced a 429. */
export type RateLimitRefusalSource = 'redis' | 'memory';

/**
 * The rate limiter's counters (owner decision D2), per instance like every
 * other number in `metrics.registry.ts`. Labels are bucket names and backend
 * states only: never a user, an address or a key.
 */
@Injectable()
export class RateLimitMetrics {
  private readonly fallback = new Map<string, number>();
  private readonly unavailable = new Map<string, number>();
  private readonly refused = new Map<string, number>();
  private backend: RateLimitBackendState = 'redis';
  private maxInstances = 1;

  /** A request counted by the in-memory fallback because Redis could not. */
  observeFallback(bucket: string): void {
    this.fallback.set(bucket, (this.fallback.get(bucket) ?? 0) + 1);
  }

  /** A request no store could count. */
  observeUnavailable(bucket: string): void {
    this.unavailable.set(bucket, (this.unavailable.get(bucket) ?? 0) + 1);
  }

  /** A request refused 429, by bucket and the store that counted it. Never a user or address. */
  observeRefused(bucket: string, source: RateLimitRefusalSource): void {
    const key = `${bucket}|${source}`;
    this.refused.set(key, (this.refused.get(key) ?? 0) + 1);
  }

  /** `RATE_LIMIT_MAX_INSTANCES` (#100), set once at boot. */
  setMaxInstances(value: number): void {
    this.maxInstances = value;
  }

  setBackend(state: RateLimitBackendState): void {
    this.backend = state;
  }

  snapshot(): RateLimitSnapshot {
    return {
      fallback: this.fallback,
      unavailable: this.unavailable,
      backend: this.backend,
      refused: this.refused,
      maxInstances: this.maxInstances,
    };
  }
}

/** Rate-limit metrics in the Prometheus text format, appended by the endpoint. */
export function renderRateLimitMetrics(snapshot: RateLimitSnapshot): string {
  const lines = [
    '# HELP medora_rate_limit_fallback_total Requests counted in memory because Redis was unavailable, by bucket.',
    '# TYPE medora_rate_limit_fallback_total counter',
    ...[...snapshot.fallback].map(([bucket, n]) => `medora_rate_limit_fallback_total{bucket="${bucket}"} ${String(n)}`),
    '# HELP medora_rate_limit_unavailable_total Requests no rate-limit store could count, by bucket.',
    '# TYPE medora_rate_limit_unavailable_total counter',
    ...[...snapshot.unavailable].map(
      ([bucket, n]) => `medora_rate_limit_unavailable_total{bucket="${bucket}"} ${String(n)}`,
    ),
    '# HELP medora_rate_limit_backend 1 for the store counting requests now (redis, memory or unavailable).',
    '# TYPE medora_rate_limit_backend gauge',
    ...BACKEND_STATES.map(
      (state) => `medora_rate_limit_backend{state="${state}"} ${snapshot.backend === state ? '1' : '0'}`,
    ),
    '# HELP medora_rate_limit_refused_total Requests refused 429 over the limit, by bucket and the store (redis or memory) that counted them. Refuse-mode 503s are not included (see medora_rate_limit_fallback_total).',
    '# TYPE medora_rate_limit_refused_total counter',
    ...[...snapshot.refused].map(([key, n]) => {
      const [bucket = '', source = ''] = key.split('|');
      return `medora_rate_limit_refused_total{bucket="${bucket}",source="${source}"} ${String(n)}`;
    }),
    '# HELP medora_rate_limit_max_instances RATE_LIMIT_MAX_INSTANCES: instances the protected fallback budget is split across.',
    '# TYPE medora_rate_limit_max_instances gauge',
    `medora_rate_limit_max_instances ${String(snapshot.maxInstances)}`,
  ];
  return `${lines.join('\n')}\n`;
}
