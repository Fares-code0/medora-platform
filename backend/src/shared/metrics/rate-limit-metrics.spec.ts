import { describe, expect, it } from 'vitest';

import { RateLimitMetrics, renderRateLimitMetrics } from './rate-limit-metrics';

/**
 * The exposition format requires every line of a metric family — its HELP,
 * TYPE and samples — to form one contiguous group (Phase 1 review M1). A
 * strict parser (`promtool check metrics`, OpenMetrics) rejects a family
 * whose samples are separated from its TYPE by another family.
 */
describe('renderRateLimitMetrics', () => {
  it('keeps each metric family contiguous: HELP, TYPE, then only its own samples', () => {
    const metrics = new RateLimitMetrics();
    metrics.observeRefused('patient_booking_create', 'memory');
    const lines = renderRateLimitMetrics(metrics.snapshot()).trim().split('\n');

    let family: string | undefined;
    const seen = new Set<string>();
    for (const line of lines) {
      const help = /^# HELP (\S+) /.exec(line);
      if (help !== null) {
        family = help[1];
        expect(seen.has(family!), `family ${family!} appears twice`).toBe(false);
        seen.add(family!);
        continue;
      }
      if (line.startsWith('# TYPE ')) {
        expect(line.split(' ')[2]).toBe(family);
        continue;
      }
      const sampleFamily = /^([a-z_]+)[{ ]/.exec(line)?.[1];
      expect(sampleFamily, `sample "${line}" is outside its family`).toBe(family);
    }
    expect(seen).toEqual(
      new Set([
        'medora_rate_limit_fallback_total',
        'medora_rate_limit_unavailable_total',
        'medora_rate_limit_backend',
        'medora_rate_limit_refused_total',
        'medora_rate_limit_max_instances',
      ]),
    );
  });
});
