import { describe, expect, it } from 'vitest';

import {
  type AuditRetentionApplication,
  EXIT_NO_WINDOW,
  parseRetentionArgs,
  runAuditRetentionCommand,
} from './audit-retention.command';

function fakeApplication(retentionDays: () => Promise<number>) {
  const calls = { sweep: [] as number[], options: [] as unknown[], closed: 0 };
  const app: AuditRetentionApplication = {
    retentionEntitled: () => Promise.resolve(true),
    retentionDays,
    sweep: (_now, days, options) => {
      calls.sweep.push(days);
      calls.options.push(options);
      return Promise.resolve({ created: [], dropped: [], deferred: [], retentionDays: days } as never);
    },
    close: () => {
      calls.closed += 1;
      return Promise.resolve();
    },
  };
  return { app, calls };
}

function output() {
  const lines = { log: [] as string[], error: [] as string[] };
  return { lines, out: { log: (l: string) => lines.log.push(l), error: (l: string) => lines.error.push(l) } };
}

describe('runAuditRetentionCommand — the retention window', () => {
  it('refuses, without sweeping, when the administrator window cannot be read', async () => {
    const { app, calls } = fakeApplication(() => Promise.reject(new Error('settings unreachable')));
    const { lines, out } = output();
    expect(await runAuditRetentionCommand('postgresql://maintenance', () => Promise.resolve(app), out)).toBe(
      EXIT_NO_WINDOW,
    );
    expect(calls.sweep).toEqual([]);
    expect(calls.closed).toBe(1);
    expect(lines.error.join('\n')).toContain('settings unreachable');
  });

  it('sweeps with exactly the window it read', async () => {
    const { app, calls } = fakeApplication(() => Promise.resolve(400));
    const { out } = output();
    expect(await runAuditRetentionCommand('postgresql://maintenance', () => Promise.resolve(app), out)).toBe(0);
    expect(calls.sweep).toEqual([400]);
    expect(calls.closed).toBe(1);
  });
});

describe('audit:retention --dry-run (#118)', () => {
  it('parses --dry-run, and no argument as a real run', () => {
    expect(parseRetentionArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(parseRetentionArgs([])).toEqual({ dryRun: false });
  });

  it('refuses an unknown argument rather than ignore it (a typo must not become a real run)', () => {
    expect(() => parseRetentionArgs(['--dryrun'])).toThrow(/Unknown argument/);
    expect(() => parseRetentionArgs(['--dry-run', '--force'])).toThrow(/--force/);
  });

  it('passes the dry run through to the sweep, after the same checks as a real run', async () => {
    const { app, calls } = fakeApplication(() => Promise.resolve(365));
    const { out } = output();
    expect(
      await runAuditRetentionCommand('postgresql://maintenance', () => Promise.resolve(app), out, new Date(), {
        dryRun: true,
      }),
    ).toBe(0);
    expect(calls.sweep).toEqual([365]);
    expect(calls.options).toEqual([{ dryRun: true }]);
    expect(calls.closed).toBe(1);
  });
});
