import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  EXPECTED_REQUESTS,
  judge,
  order,
  PAIRS,
  summarise,
  type Run,
  type Side,
} from '../perf/compare/verdict';

/** The arithmetic of the nightly's baseline comparison (perf/README.md). No database, no load. */

const read = (path: string) => readFileSync(resolve(__dirname, '..', path), 'utf8');

const run = (pair: number, side: Side, factor = 1): Run => ({
  pair,
  side,
  p95: { read: 100 * factor, badge: 40 * factor },
  requests: EXPECTED_REQUESTS,
  failedRate: 0,
  dropped: 0,
});

/** Eight pairs in which the current version is `factor` times the baseline. */
const runs = (factor: number, machine: (pair: number) => number = () => 1): Run[] =>
  Array.from({ length: PAIRS }, (_, i) => i + 1).flatMap((pair) =>
    order(pair).map((side) => run(pair, side, machine(pair) * (side === 'current' ? factor : 1))),
  );

const replace = (index: number, change: Partial<Run>): Run[] =>
  runs(1).map((item, i) => (i === index ? { ...item, ...change } : item));

describe('the baseline comparison', () => {
  it('alternates which version goes first', () => {
    expect(order(1)).toEqual(['baseline', 'current']);
    expect(order(2)).toEqual(['current', 'baseline']);
    const first = Array.from({ length: PAIRS }, (_, i) => order(i + 1)[0]);
    expect(first.filter((side) => side === 'baseline')).toHaveLength(PAIRS / 2);
  });

  it.each([
    [0.8, 'no slowdown'],
    [1, 'no slowdown'],
    [1.09, 'no slowdown'],
    [1.11, 'warning'],
    [1.19, 'warning'],
    [1.21, 'slowdown'],
    [2, 'slowdown'],
  ])('calls a ratio of %f "%s"', (factor, level) => {
    expect(judge(runs(factor))).toMatchObject({ valid: true, level });
  });

  it('is not moved by a machine that changes speed between pairs', () => {
    const verdict = judge(runs(1, (pair) => pair));
    expect(verdict).toMatchObject({ valid: true, level: 'no slowdown' });
  });

  it('takes the worse of the two metrics', () => {
    const badgeOnly = runs(1).map((item) =>
      item.side === 'current' ? { ...item, p95: { ...item.p95, badge: 60 } } : item,
    );
    const verdict = judge(badgeOnly);
    expect(verdict).toMatchObject({ valid: true, level: 'slowdown' });
    if (verdict.valid)
      expect(verdict.metrics.map((metric) => metric.level)).toEqual(['no slowdown', 'slowdown']);
  });

  it('takes the median of the pairs, with the second smallest and largest as interval', () => {
    const result = summarise('read', [1.6, 0.5, 1.1, 1, 0.9, 1.21, 1.3, 9]);
    // Sorted: 0.5 0.9 1 1.1 | 1.21 1.3 1.6 9.
    expect(result.ratio).toBeCloseTo(Math.sqrt(1.1 * 1.21));
    expect([result.low, result.high]).toEqual([0.9, 1.6]);
  });

  it('gives the inverse when the versions are swapped', () => {
    const ratios = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 5];
    const swapped = summarise(
      'read',
      ratios.map((ratio) => 1 / ratio),
    );
    expect(swapped.ratio).toBeCloseTo(1 / summarise('read', ratios).ratio);
  });

  // Run 51946564490 compared one commit with itself; the runner stalled during
  // a single run (the 329). Read p95 in ms, by pair.
  const stalled = [46, 62, 57, 59, 329, 72, 63, 64];
  const steady = [42, 54, 58, 57, 76, 60, 65, 58];
  const compare = (baseline: readonly number[], current: readonly number[]) =>
    judge(
      runs(1).map((item) => {
        const read = (item.side === 'baseline' ? baseline : current)[item.pair - 1] ?? Number.NaN;
        return { ...item, p95: { read, badge: read } };
      }),
    );

  it('does not let one stalled run decide, on either side', () => {
    expect(compare(stalled, steady)).toMatchObject({ valid: true, level: 'no slowdown' });
    const verdict = compare(steady, stalled);
    expect(verdict.valid && verdict.level).not.toBe('slowdown');
  });

  it('still finds a real slowdown when a run stalled', () => {
    const slower = steady.map((ms) => ms * 1.4);
    expect(compare(stalled, slower)).toMatchObject({ valid: true, level: 'slowdown' });
  });

  it.each<[string, readonly Run[]]>([
    ['nothing ran', []],
    ['a run is missing', runs(1).slice(0, -1)],
    ['a run is repeated', [...runs(1), run(1, 'current')]],
    ['one version ran twice in a pair', replace(1, { side: 'baseline' })],
    ['requests were never sent', replace(3, { dropped: 1 })],
    ['1% of requests failed', replace(3, { failedRate: 0.01 })],
    ['the failure rate is unknown', replace(3, { failedRate: Number.NaN })],
    ['one version got less work', replace(3, { requests: EXPECTED_REQUESTS * 0.95 })],
    ['a percentile is missing', replace(3, { p95: { read: 100, badge: Number.NaN } })],
  ])('is not valid when %s', (_, given) => {
    const verdict = judge(given);
    expect(verdict.valid).toBe(false);
    if (!verdict.valid) expect(verdict.problems.length).toBeGreaterThan(0);
  });

  it('pins the baseline to one full commit', () => {
    const baseline = JSON.parse(read('perf/compare/baseline.json')) as { commit: string };
    expect(baseline.commit).toMatch(/^[0-9a-f]{40}$/);
  });

  it('leaves the budgets the full-load run enforces as they are', () => {
    const suite = read('perf/k6/medora.js');
    expect(suite).toContain('Number(__ENV.READ_P95 || 200)');
    expect(suite).toContain('Number(__ENV.BADGE_P95 || 50)');
    expect(suite).toContain('Number(__ENV.WRITE_P95 || 500)');
    expect(read('../.github/workflows/perf-nightly.yml')).not.toMatch(/_P95/);
  });
});
