import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  EXPECTED_REQUESTS,
  judge,
  median,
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

/** One ratio per pair for each metric. */
const byRatio = (read: readonly number[], badge: readonly number[]): Run[] =>
  runs(1).map((item) =>
    item.side === 'baseline'
      ? item
      : {
          ...item,
          p95: {
            read: 100 * (read[item.pair - 1] ?? Number.NaN),
            badge: 40 * (badge[item.pair - 1] ?? Number.NaN),
          },
        },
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
    expect(judge(runs(factor))).toMatchObject({ unusable: [], level });
  });

  it('is not moved by a machine that changes speed between pairs', () => {
    const verdict = judge(runs(1, (pair) => pair));
    expect(verdict).toMatchObject({ unusable: [], level: 'no slowdown' });
  });

  it('takes the worse of the two metrics', () => {
    const badgeOnly = runs(1).map((item) =>
      item.side === 'current' ? { ...item, p95: { ...item.p95, badge: 60 } } : item,
    );
    expect(judge(badgeOnly)).toMatchObject({
      level: 'slowdown',
      metrics: [{ slow: 1 }, { slow: 1.5 }],
    });
  });

  it('takes the median of the pairs, with the second smallest and largest as interval', () => {
    const result = summarise('read', [1.6, 0.5, 1.1, 1, 0.9, 1.21, 1.3, 9], 0);
    // Sorted: 0.5 0.9 1 1.1 | 1.21 1.3 1.6 9.
    expect(result.fast).toBeCloseTo(Math.sqrt(1.1 * 1.21));
    expect(result.slow).toBe(result.fast);
    expect([result.low, result.high]).toEqual([0.9, 1.6]);
  });

  it('gives the inverse when the versions are swapped', () => {
    const ratios = [0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 5];
    const swapped = ratios.map((ratio) => 1 / ratio);
    expect(median(swapped)).toBeCloseTo(1 / median(ratios));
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
    expect(compare(stalled, steady).level).toBe('no slowdown');
    expect(['no slowdown', 'warning']).toContain(compare(steady, stalled).level);
  });

  it('lists the stalled pair and still counts it', () => {
    const verdict = compare(stalled, steady);
    expect(verdict.unusable).toEqual([]);
    expect(verdict.disturbed.map(({ pair }) => pair)).toEqual([5]);
  });

  it('still finds a real slowdown when a run stalled', () => {
    const slower = steady.map((ms) => ms * 1.4);
    expect(compare(stalled, slower)).toMatchObject({ unusable: [], level: 'slowdown' });
  });

  /** As `run.ts report` reads them: NaN has become null. */
  const saved = (given: readonly Run[]) => JSON.parse(JSON.stringify(given)) as Run[];
  /** The current version's run is spoiled in these pairs. */
  const spoiled = (factor: number, pairs: readonly number[]) =>
    runs(factor).map((item) =>
      item.side === 'current' && pairs.includes(item.pair) ? { ...item, dropped: 1 } : item,
    );

  it.each<[string, readonly Run[], RegExp]>([
    ['a run is missing', runs(1).slice(0, -1), /not exactly one run/],
    ['a run is repeated', [...runs(1), run(1, 'current')], /not exactly one run/],
    ['one version ran twice', replace(1, { side: 'baseline' }), /not exactly one run/],
    ['requests were never sent', replace(3, { dropped: 21 }), /21 requests were never sent/],
    ['1% of requests failed', replace(3, { failedRate: 0.01 }), /1\.00% of requests failed/],
    ['the failure rate is unknown', replace(3, { failedRate: Number.NaN }), /rate is unknown/],
    ['the unsent requests are unknown', replace(3, { dropped: Number.NaN }), /unsent .* unknown/],
    ['the request count is unknown', replace(3, { requests: Number.NaN }), /requests is unknown/],
    ['one version got less work', replace(3, { requests: EXPECTED_REQUESTS * 0.95 }), /expected/],
    ['a p95 is missing', replace(3, { p95: { read: 100, badge: Number.NaN } }), /no badge p95/],
    ['k6 gave no result', replace(3, { error: 'k6 exited with 137' }), /k6 exited with 137/],
  ])('lists the pair as unusable when %s', (_, given, reason) => {
    for (const verdict of [judge(given), judge(saved(given))]) {
      expect(verdict.unusable).toHaveLength(1);
      expect(verdict.unusable[0]?.reasons.join()).toMatch(reason);
      // Seven equal pairs settle it, whatever happened in the eighth.
      expect(verdict.level).toBe('no slowdown');
    }
  });

  it('gives no conclusion when an unusable pair could change it', () => {
    // Four pairs at ×1.0 and three at ×1.3: the eighth decides.
    const split = runs(1).map((item) =>
      item.side === 'current' && item.pair > 5 ? { ...item, p95: { read: 130, badge: 52 } } : item,
    );
    expect(judge(split).level).toBe('no slowdown');
    const verdict = judge(split.map((x) => (x.pair === 1 ? { ...x, dropped: 1 } : x)));
    expect(verdict.level).toBeNull();
    expect(verdict.unusable).toHaveLength(1);
  });

  // Run 52128128426 compared one commit with itself beside two busy loops.
  it.each<[string, readonly number[], string | null]>([
    ['a slowdown', [0.69, 0.777, 1.1, 1.22, 1.289, 1.4, 1.474, 3.39], 'slowdown'],
    ['a warning', [0.7, 0.8, 1, 1.12, 1.15, 1.2, 1.3, 1.5], 'warning'],
  ])('gives no conclusion when the pairs disagree about %s', (_, ratios, level) => {
    const verdict = judge(byRatio(ratios, ratios));
    expect(verdict).toMatchObject({ level: null, unusable: [] });
    expect(verdict.inconclusive).toBe(
      `it looks like a ${String(level)}, but the interval is not entirely above ×1`,
    );
  });

  it('reports a slowdown on one metric although the other is noisy', () => {
    const noisy = [0.48, 0.63, 1.3, 1.5, 1.54, 2, 2.44, 2.66];
    const clear = [1.1, 1.12, 1.3, 1.35, 1.37, 1.4, 1.5, 1.6];
    expect(judge(byRatio(noisy, clear))).toMatchObject({ level: 'slowdown', inconclusive: null });
  });

  it('does not let a clear warning stand in for an unclear slowdown', () => {
    const unclear = [0.7, 0.8, 1.2, 1.25, 1.3, 1.4, 1.5, 1.6];
    const warning = [1.01, 1.05, 1.1, 1.12, 1.14, 1.16, 1.18, 1.19];
    expect(judge(byRatio(unclear, warning)).level).toBeNull();
  });

  it('does not hide a slowdown that spoils its own runs', () => {
    expect(judge(spoiled(1.4, [4])).level).toBe('slowdown');
    // From two on, the interval is open: suspected and named, never a pass.
    expect(judge(spoiled(1.4, [1, 4, 6]))).toMatchObject({
      level: null,
      inconclusive: 'it looks like a slowdown, but the interval is not entirely above ×1',
    });
    expect(judge(spoiled(1.4, [1, 4, 6, 7])).level).toBeNull();
  });

  it.each([1, 1.4])('never concludes with half of the pairs unusable (×%f)', (factor) => {
    for (const pairs of [
      [1, 2, 3, 4],
      [2, 4, 5, 6, 8],
      [1, 2, 3, 4, 5, 6, 7, 8],
    ])
      expect(judge(spoiled(factor, pairs))).toMatchObject({
        level: null,
        unusable: pairs.map((pair) => ({ pair })),
      });
  });

  it('never concludes when nothing ran', () => {
    const verdict = judge([]);
    expect(verdict.level).toBeNull();
    expect(verdict.unusable).toHaveLength(PAIRS);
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
