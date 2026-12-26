/**
 * The arithmetic of the baseline comparison: pure functions, no I/O.
 *
 * Each pair runs the baseline and the current version back to back, so their
 * p95 ratio (current / baseline) cancels most of the machine's speed. The
 * result per metric is the median of the ratios over all pairs.
 */

export type Side = 'baseline' | 'current';
export type Metric = 'read' | 'badge';

export const METRICS: readonly Metric[] = ['read', 'badge'];
export const PAIRS = 8;

/** Measured requests per run: 65/s for 60 s (`compare` in `perf/k6/medora.js`). */
export const EXPECTED_REQUESTS = 3_900;
/** k6 may start one request more or fewer per scenario at a phase boundary. */
const REQUEST_TOLERANCE = 0.01;
const MAX_ERROR_RATE = 0.01;

/** Report-only thresholds. Nothing fails a run on them; see perf/README.md. */
export const SLOWDOWN = 1.2;
export const WARNING = 1.1;

export interface Run {
  readonly pair: number;
  readonly side: Side;
  readonly p95: Readonly<Record<Metric, number>>;
  readonly requests: number;
  readonly failedRate: number;
  readonly dropped: number;
}

export interface MetricResult {
  readonly metric: Metric;
  readonly ratios: readonly number[];
  readonly ratio: number;
  /**
   * Second smallest and second largest ratio. With 8 pairs that is a 93%
   * confidence interval of the median, whatever the distribution of the noise.
   */
  readonly low: number;
  readonly high: number;
  readonly level: Level;
}

export type Level = 'no slowdown' | 'warning' | 'slowdown';

export type Verdict =
  | { readonly valid: false; readonly problems: readonly string[] }
  | { readonly valid: true; readonly level: Level; readonly metrics: readonly MetricResult[] };

/** Which version goes first alternates, so neither always meets the machine first. */
export function order(pair: number): readonly [Side, Side] {
  return pair % 2 === 1 ? ['baseline', 'current'] : ['current', 'baseline'];
}

export function levelOf(ratio: number): Level {
  if (ratio >= SLOWDOWN) return 'slowdown';
  return ratio >= WARNING ? 'warning' : 'no slowdown';
}

/**
 * The median, so that a pair in which the runner stalled during one run
 * cannot decide the result. The mean did not have that property: one such pair
 * moved a commit compared with itself by 22% (#463).
 */
export function summarise(metric: Metric, ratios: readonly number[]): MetricResult {
  const sorted = [...ratios].sort((a, b) => a - b);
  const at = (index: number) => sorted[index] ?? Number.NaN;
  const middle = (sorted.length - 1) / 2;
  // Of an even number, the geometric midpoint of the middle two: swapping the
  // versions then gives exactly the inverse.
  const ratio = Math.sqrt(at(Math.floor(middle)) * at(Math.ceil(middle)));
  return {
    metric,
    ratios,
    ratio,
    low: at(1),
    high: at(sorted.length - 2),
    level: levelOf(ratio),
  };
}

/** Why one run may not be used; empty when it may. */
export function problemsOf(run: Run): string[] {
  const where = `pair ${String(run.pair)}, ${run.side}`;
  const problems: string[] = [];
  if (run.dropped > 0) problems.push(`${where}: ${String(run.dropped)} requests were never sent`);
  // `!(x < y)` also refuses NaN.
  if (!(run.failedRate < MAX_ERROR_RATE))
    problems.push(`${where}: ${(run.failedRate * 100).toFixed(2)}% of requests failed`);
  if (!(Math.abs(run.requests - EXPECTED_REQUESTS) <= EXPECTED_REQUESTS * REQUEST_TOLERANCE))
    problems.push(
      `${where}: ${String(run.requests)} measured requests, expected ${String(EXPECTED_REQUESTS)}`,
    );
  for (const metric of METRICS)
    if (!(run.p95[metric] > 0)) problems.push(`${where}: no ${metric} p95`);
  return problems;
}

export function judge(runs: readonly Run[], pairs: number = PAIRS): Verdict {
  const problems = runs.flatMap(problemsOf);
  if (runs.length !== pairs * 2)
    problems.push(`the comparison has ${String(runs.length)} runs, expected ${String(pairs * 2)}`);
  const ratios: Record<Metric, number[]> = { read: [], badge: [] };
  for (let pair = 1; pair <= pairs; pair += 1) {
    const baseline = runs.filter((run) => run.pair === pair && run.side === 'baseline');
    const current = runs.filter((run) => run.pair === pair && run.side === 'current');
    const [before] = baseline;
    const [after] = current;
    if (!before || !after || baseline.length !== 1 || current.length !== 1) {
      problems.push(`pair ${String(pair)} is not exactly one run of each version`);
      continue;
    }
    for (const metric of METRICS) ratios[metric].push(after.p95[metric] / before.p95[metric]);
  }
  if (problems.length > 0) return { valid: false, problems };

  const metrics = METRICS.map((metric) => summarise(metric, ratios[metric]));
  const worst = Math.max(...metrics.map((metric) => metric.ratio));
  return { valid: true, level: levelOf(worst), metrics };
}
