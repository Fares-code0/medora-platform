import { describe, expect, it } from 'vitest';

import { EXIT_BAD_ARGS, parseArgs, runRetentionDryRunCommand } from './retention-dry-run.command';

describe('retention:dry-run command', () => {
  it('parses --category and --run-key and rejects anything else (there is no execute flag)', () => {
    expect(parseArgs([])).toEqual({ category: null, runKey: undefined });
    expect(parseArgs(['--category', 'files', '--run-key', 'k1'])).toEqual({ category: 'files', runKey: 'k1' });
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
