/**
 * The arithmetic of the baseline comparison: pure functions, no I/O.
 *
 * Each pair runs the baseline and the current version back to back, so their
 * p95 ratio (current / baseline) cancels most of the machine's speed. The
 * result per metric is the median of the ratios over all pairs.
 *
 * A pair that cannot be used is never dropped: a slower version may be what
 * spoiled it. It is judged both ways, see `judge`.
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

/** A usable pair this many times away from the median is listed, and still counted. */
export const DISTURBED = 1.5;

export interface Run {
  readonly pair: number;
  readonly side: Side;
  readonly p95: Readonly<Record<Metric, number>>;
  readonly requests: number;
  readonly failedRate: number;
  readonly dropped: number;
  /** Set when k6 gave no result at all. */
  readonly error?: string;
}

export type Level = 'no slowdown' | 'warning' | 'slowdown';

export interface MetricResult {
  readonly metric: Metric;
  /**
   * The median if the current version was infinitely fast, or infinitely slow,
   * in every unusable pair. Equal when all pairs are usable.
   */
  readonly fast: number;
  readonly slow: number;
  /**
   * Second smallest and second largest ratio, with the unusable pairs at the
   * far end. With 8 pairs that is a 93% confidence interval of the median,
   * whatever the distribution of the noise.
   */
  readonly low: number;
  readonly high: number;
}

export interface PairNote {
  readonly pair: number;
  readonly reasons: readonly string[];
}

export interface Verdict {
  /** `null`: no conclusion, for the reason in `inconclusive`. */
  readonly level: Level | null;
  readonly inconclusive: string | null;
  readonly metrics: readonly MetricResult[];
  readonly unusable: readonly PairNote[];
  readonly disturbed: readonly PairNote[];
}

/** Which version goes first alternates, so neither always meets the machine first. */
export function order(pair: number): readonly [Side, Side] {
  return pair % 2 === 1 ? ['baseline', 'current'] : ['current', 'baseline'];
}

export function levelOf(ratio: number): Level {
  if (ratio >= SLOWDOWN) return 'slowdown';
  return ratio >= WARNING ? 'warning' : 'no slowdown';
}

const ascending = (values: readonly number[]) => [...values].sort((a, b) => a - b);

/**
 * The median, so that a pair in which the runner stalled during one run
 * cannot decide the result. The mean did not have that property: one such pair
 * moved a commit compared with itself by 22% (#463).
 */
export function median(values: readonly number[]): number {
  const sorted = ascending(values);
  const middle = (sorted.length - 1) / 2;
  const a = sorted[Math.floor(middle)] ?? Number.NaN;
  const b = sorted[Math.ceil(middle)] ?? Number.NaN;
  // Of an even number, the geometric midpoint of the middle two: swapping the
  // versions then gives exactly the inverse. Equal ends first: 0 and infinity.
  return a === b ? a : Math.sqrt(a * b);
}

/**
 * Whether the pairs agree on `level`: a warning or slowdown needs a metric that
 * reaches it with its whole interval above 1. Otherwise some of the evidence
 * says "faster", as on a busy runner that made identical code look 25% slower.
 */
const supported = (level: Level, metrics: readonly MetricResult[]): boolean => {
  if (level === 'no slowdown') return true;
  const threshold = level === 'slowdown' ? SLOWDOWN : WARNING;
  return metrics.some((metric) => metric.fast >= threshold && metric.low > 1);
};

/** `ratios` of the usable pairs, and how many pairs are missing from them. */
export function summarise(
  metric: Metric,
  ratios: readonly number[],
  unusable: number,
): MetricResult {
  const fast = [...ratios, ...Array<number>(unusable).fill(0)];
  const slow = [...ratios, ...Array<number>(unusable).fill(Infinity)];
  return {
    metric,
    fast: median(fast),
    slow: median(slow),
    low: ascending(fast)[1] ?? Number.NaN,
    high: ascending(slow)[slow.length - 2] ?? Number.NaN,
  };
}

/** Why one run may not be used; empty when it may. */
export function problemsOf(run: Run): string[] {
  if (run.error !== undefined) return [`${run.side}: ${run.error}`];
  const problems: string[] = [];
  // The runs come back from a JSON file, where NaN has become null, and
  // `null < 0.01` is true: every number is checked for being one.
  if (!Number.isFinite(run.dropped)) problems.push('the number of unsent requests is unknown');
  else if (run.dropped > 0) problems.push(`${String(run.dropped)} requests were never sent`);
  if (!Number.isFinite(run.failedRate)) problems.push('the failure rate is unknown');
  else if (run.failedRate >= MAX_ERROR_RATE)
    problems.push(`${(run.failedRate * 100).toFixed(2)}% of requests failed`);
  if (!Number.isFinite(run.requests)) problems.push('the number of requests is unknown');
  else if (Math.abs(run.requests - EXPECTED_REQUESTS) > EXPECTED_REQUESTS * REQUEST_TOLERANCE)
    problems.push(
      `${String(run.requests)} measured requests, expected ${String(EXPECTED_REQUESTS)}`,
    );
  for (const metric of METRICS)
    if (!Number.isFinite(run.p95[metric]) || run.p95[metric] <= 0)
      problems.push(`no ${metric} p95`);
  return problems.map((problem) => `${run.side}: ${problem}`);
}

/**
 * Every pair counts. An unusable one is taken once as if the current version
 * had been infinitely fast in it and once as if infinitely slow; there is a
 * conclusion only if both give the same one. With half of the pairs unusable
 * they never do.
 */
export function judge(runs: readonly Run[]): Verdict {
  const unusable: PairNote[] = [];
  const usable: { readonly pair: number; readonly ratio: Record<Metric, number> }[] = [];
  for (let pair = 1; pair <= PAIRS; pair += 1) {
    const both = runs.filter((run) => run.pair === pair);
    const reasons = both.flatMap(problemsOf);
    const before = both.find((run) => run.side === 'baseline');
    const after = both.find((run) => run.side === 'current');
    if (!before || !after || both.length !== 2) reasons.push('not exactly one run of each version');
    if (!before || !after || reasons.length > 0) {
      unusable.push({ pair, reasons });
      continue;
    }
    usable.push({
      pair,
      ratio: {
        read: after.p95.read / before.p95.read,
        badge: after.p95.badge / before.p95.badge,
      },
    });
  }

  const ratios = (metric: Metric) => usable.map(({ ratio }) => ratio[metric]);
  const metrics = METRICS.map((metric) => summarise(metric, ratios(metric), unusable.length));
  const ifFast = levelOf(Math.max(...metrics.map((metric) => metric.fast)));
  const ifSlow = levelOf(Math.max(...metrics.map((metric) => metric.slow)));

  const disturbed = usable.flatMap(({ pair, ratio }) => {
    const reasons = METRICS.filter((metric) => {
      const off = ratio[metric] / median(ratios(metric));
      return off >= DISTURBED || off <= 1 / DISTURBED;
    }).map(
      (metric) =>
        `${metric} ×${ratio[metric].toFixed(2)}, median ×${median(ratios(metric)).toFixed(2)}`,
    );
    return reasons.length > 0 ? [{ pair, reasons }] : [];
  });
  const inconclusive =
    ifFast !== ifSlow
      ? 'the unusable pairs could change the result'
      : supported(ifFast, metrics)
        ? null
        : `it looks like a ${ifFast}, but the interval is not entirely above ×1`;
  return {
    level: inconclusive === null ? ifFast : null,
    ...{ inconclusive, metrics, unusable, disturbed },
  };
}
