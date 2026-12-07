import { describe, expect, it } from 'vitest';

import { EXIT_BAD_ARGS, parseArgs, runRetentionDryRunCommand } from './retention-dry-run.command';
import { describeEligibility } from './retention-dry-run.service';

describe('retention:dry-run command', () => {
  it('parses --category and --run-key and rejects anything else (there is no execute flag)', () => {
    expect(parseArgs([])).toEqual({ category: null, runKey: undefined, preview: false });
    expect(parseArgs(['--category', 'files', '--run-key', 'k1'])).toEqual({ category: 'files', runKey: 'k1', preview: false });
    expect(parseArgs(['--preview'])).toEqual({ category: null, runKey: undefined, preview: true });
    expect(parseArgs(['--execute'])).toBeNull();
    expect(parseArgs(['--confirm'])).toBeNull();
  });

  it('evaluates one category per run, prints a non-destructive report and closes', async () => {
    const calls: string[] = [];
    let closed = 0;
    const lines: string[] = [];
    const code = await runRetentionDryRunCommand(
      [],
      () =>
        Promise.resolve({
          service: {
            categories: () => Promise.resolve(['a', 'b']),
            dryRun: (category: string) => {
              calls.push(category);
              return Promise.resolve(`id-${category}`);
            },
            report: (id: string) => Promise.resolve([{ evaluationId: id }] as never),
            preview: () => Promise.resolve([]),
          },
          close: () => {
            closed += 1;
            return Promise.resolve();
          },
        }),
      { log: (l) => lines.push(l), error: () => undefined },
    );
    expect(code).toBe(0);
    expect(calls).toEqual(['a', 'b']);
    expect(closed).toBe(1);
    expect(JSON.parse(lines.join('\n'))).toMatchObject({ mode: 'dry_run', destructive: false });
  });

  it('--preview evaluates through the read-only path and records nothing', async () => {
    const calls = { dryRun: 0, preview: [] as string[] };
    const lines: string[] = [];
    const code = await runRetentionDryRunCommand(
      ['--preview', '--category', 'files'],
      () =>
        Promise.resolve({
          service: {
            categories: () => Promise.resolve([]),
            dryRun: () => {
              calls.dryRun += 1;
              return Promise.resolve('x');
            },
            report: () => Promise.resolve([]),
            preview: (category: string) => {
              calls.preview.push(category);
              return Promise.resolve([]);
            },
          },
          close: () => Promise.resolve(),
        }),
      { log: (l) => lines.push(l), error: () => undefined },
    );
    expect(code).toBe(0);
    expect(calls).toEqual({ dryRun: 0, preview: ['files'] });
    expect(JSON.parse(lines.join('\n'))).toMatchObject({ recorded: false, destructive: false });
  });

  it('describes eligibility: proposed action, hold status and a reason', () => {
    const base = { policyAction: null, categoryLegalHold: false, held: 0, candidates: null };
    expect(describeEligibility({ ...base, policyState: 'unset' })).toMatchObject({
      proposedAction: 'none', holdStatus: 'none', reason: expect.stringContaining('ineligible') as unknown });
    expect(describeEligibility({ ...base, policyState: 'external' }).reason).toContain('outside the application');
    expect(describeEligibility({ ...base, policyState: 'retain' }).reason).toContain('retain');
    expect(describeEligibility({ policyState: 'approved', policyAction: 'delete', categoryLegalHold: false, held: 2, candidates: 5 })).toEqual({
      proposedAction: 'delete', holdStatus: 'rows', reason: 'eligible: 5 record(s) older than the approved period; 2 held record(s) excluded by legal hold' });
    expect(describeEligibility({ policyState: 'approved', policyAction: 'delete', categoryLegalHold: true, held: 0, candidates: 0 })).toMatchObject({
      holdStatus: 'category', reason: expect.stringContaining('legal hold') as unknown });
  });

  it('refuses unknown arguments without opening the application', async () => {
    const errors: string[] = [];
    const code = await runRetentionDryRunCommand(['--execute'], () => Promise.reject(new Error('opened')), {
      log: () => undefined,
      error: (l) => errors.push(l),
    });
    expect(code).toBe(EXIT_BAD_ARGS);
    expect(errors[0]).toContain('usage');
  });
});
