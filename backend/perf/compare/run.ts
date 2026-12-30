/**
 * Runs and reports the baseline comparison (perf/README.md, "Comparing with
 * the baseline").
 *
 *   npx tsx perf/compare/run.ts pairs    # k6 against both APIs, in turn
 *   npx tsx perf/compare/run.ts report   # markdown on stdout
 *
 * REPORT-ONLY: neither command exits non-zero because the current version is
 * slower. Making the 20% rule fail a run needs the owner's approval.
 */

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { judge, median, order, PAIRS, problemsOf, type Run, type Side } from './verdict';

const PORTS: Readonly<Record<Side, number>> = { baseline: 3201, current: 3202 };
const RESULTS = resolve(process.env['COMPARE_DIR'] ?? 'perf/results/comparison');
const RUNS = resolve(RESULTS, 'runs.json');

interface K6Summary {
  readonly metrics: Readonly<
    Record<string, { readonly values: Readonly<Record<string, number>> } | undefined>
  >;
}

function measure(pair: number, side: Side): Run {
  const out = resolve(RESULTS, `pair-${String(pair)}-${side}`);
  mkdirSync(out, { recursive: true });
  // One script for both versions. `-e PERF_PASSWORD` is docker's flag: the
  // password travels in the environment, never in argv.
  const k6 = spawnSync(
    'docker',
    [
      ...['run', '--rm', '--network', 'host', '-u', String(process.getuid?.() ?? 0)],
      ...['-e', 'PERF_PASSWORD', '-v', `${resolve('perf/k6')}:/scripts:ro`, '-v', `${out}:/out`],
      ...[process.env['K6_IMAGE'] ?? 'grafana/k6:1.3.0', 'run', '-q'],
      ...['-e', `BASE_URL=http://localhost:${String(PORTS[side])}/api/v1`],
      ...['-e', 'PROFILE=compare', '-e', 'DOCTORS=10', '-e', 'RESULTS_DIR=/out'],
      '/scripts/medora.js',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  // 99 is a breached error-rate threshold: the summary exists and says which.
  if (k6.status !== 0 && k6.status !== 99) throw new Error(`k6 exited with ${String(k6.status)}`);
  const { metrics } = JSON.parse(
    readFileSync(resolve(out, 'summary-compare.json'), 'utf8'),
  ) as K6Summary;
  const value = (metric: string, stat: string) => metrics[metric]?.values[stat] ?? Number.NaN;
  return {
    pair,
    side,
    p95: {
      read: value('http_req_duration{kind:read,phase:measure}', 'p(95)'),
      badge: value('http_req_duration{kind:badge,phase:measure}', 'p(95)'),
    },
    requests: value('http_reqs{phase:measure}', 'count'),
    // A wrong status k6 does not call a failure still fails its check.
    failedRate: Math.max(value('http_req_failed', 'rate'), 1 - value('checks', 'rate')),
    // k6 leaves the metric out when nothing was dropped.
    dropped: metrics['dropped_iterations']?.values['count'] ?? 0,
  };
}

/** A run without a result is recorded as one, and the comparison goes on. */
function attempt(pair: number, side: Side): Run {
  try {
    return measure(pair, side);
  } catch (error) {
    const nothing = Number.NaN;
    return {
      ...{ pair, side, p95: { read: nothing, badge: nothing } },
      ...{ requests: nothing, failedRate: nothing, dropped: nothing },
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function pairs(): void {
  mkdirSync(RESULTS, { recursive: true });
  const runs: Run[] = [];
  for (let pair = 1; pair <= PAIRS; pair += 1) {
    for (const side of order(pair)) {
      const run = attempt(pair, side);
      runs.push(run);
      writeFileSync(RUNS, JSON.stringify(runs, null, 2));
      console.info(
        `pair ${String(pair)} ${side.padEnd(8)} read p95 ${run.p95.read.toFixed(1)} ms, badge p95 ${run.p95.badge.toFixed(1)} ms, ${String(run.requests)} requests`,
      );
      // An unusable run is never repeated, and does not stop the others.
      for (const problem of problemsOf(run))
        console.info(`pair ${String(pair)} is unusable: ${problem}`);
    }
  }
}

const MEANING = {
  'no slowdown': 'no large slowdown against the baseline',
  warning: '10% to 20% slower than the baseline: worth a look',
  slowdown: '20% or more slower than the baseline: Medora probably got slower',
} as const;

const factor = (ratio: number) =>
  ratio === 0 || !Number.isFinite(ratio) ? 'no limit' : `×${ratio.toFixed(3)}`;
const between = (a: number, b: number) => (a === b ? factor(a) : `${factor(a)} to ${factor(b)}`);
const ms = (value: number | null) =>
  value !== null && Number.isFinite(value) ? value.toFixed(1) : '–';
const count = (value: number | null) => (value === null ? '–' : String(value));

function report(): void {
  const runs = existsSync(RUNS) ? (JSON.parse(readFileSync(RUNS, 'utf8')) as Run[]) : [];
  const { level, inconclusive, metrics, unusable, disturbed } = judge(runs);
  const mode = process.env['COMPARE_MODE'] ?? 'baseline';
  const met = process.env['LOAD_OUTCOME'] === 'success';
  const lines = [
    '## Comparison with the baseline (report-only)',
    '',
    `Baseline \`${process.env['BASELINE_SHA'] ?? '?'}\`, current \`${process.env['CURRENT_SHA'] ?? '?'}\`.` +
      (mode === 'baseline' ? '' : ` **Validation mode: \`${mode}\`.**`),
    '',
    `- Existing limits (full load, enforced separately): **${met ? 'met' : 'NOT met'}**`,
  ];
  const reference = runs
    .filter((run) => run.side === 'baseline' && problemsOf(run).length === 0)
    .map((run) => run.p95.badge);
  if (!met && reference.length > 0)
    lines.push(
      `  - Badge p95 of the baseline on this machine: **${median(reference).toFixed(1)} ms** (median of ${String(reference.length)} runs). For information only: it excuses nothing. See perf/README.md.`,
    );
  lines.push(
    level === null
      ? `- Comparison: **NO CONCLUSION**. This is not a pass: ${inconclusive ?? ''}`
      : `- Comparison: **${level.toUpperCase()}** (${MEANING[level]})`,
    `- Usable pairs: **${String(PAIRS - unusable.length)} of ${String(PAIRS)}**`,
  );
  for (const { pair, reasons } of unusable)
    lines.push(`  - pair ${String(pair)} is unusable: ${reasons.join('; ')}`);
  for (const { pair, reasons } of disturbed)
    lines.push(`  - pair ${String(pair)} was disturbed, and is counted: ${reasons.join('; ')}`);
  lines.push(
    '',
    '| p95 | Current / baseline (median of the pairs) | 93% interval |',
    '|---|---:|---:|',
    ...metrics.map(
      (m) =>
        `| ${m.metric === 'read' ? 'General reads' : 'Badge count'} | ${between(m.fast, m.slow)} | ${between(m.low, m.high)} |`,
    ),
  );
  if (unusable.length > 0)
    lines.push('', 'The ranges allow for any result in the unusable pairs, however fast or slow.');

  const warnings = [
    ...(inconclusive === null ? [] : [`No conclusion: ${inconclusive}`]),
    ...(unusable.length === 0
      ? []
      : [`${String(unusable.length)} of ${String(PAIRS)} pairs unusable`]),
    ...(level === null || level === 'no slowdown' ? [] : [MEANING[level]]),
  ];
  if (warnings.length > 0)
    console.error(`::warning title=Performance comparison::${warnings.join('; ')}`);
  if (runs.length > 0) {
    lines.push('', '| Pair | Version | Reads p95 (ms) | Badge p95 (ms) | Requests |');
    lines.push('|---:|---|---:|---:|---:|');
    for (const run of runs)
      lines.push(
        `| ${String(run.pair)} | ${run.side} | ${ms(run.p95.read)} | ${ms(run.p95.badge)} | ${count(run.requests)} |`,
      );
  }
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(
    resolve(RESULTS, 'verdict.json'),
    JSON.stringify({ mode, level, inconclusive, metrics, unusable, disturbed }, null, 2),
  );
  console.info(lines.join('\n'));
}

const command = process.argv[2];
if (command === 'pairs') pairs();
else if (command === 'report') report();
else throw new Error('Usage: run.ts pairs|report');
