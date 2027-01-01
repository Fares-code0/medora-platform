import { describe, expect, it } from 'vitest';

import { inRequestScope, runInRequestScope } from '../authz/request-scope';

import { DEAD_LETTER_CAPACITY, InMemoryDeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import { JobRunner, messageOf, type RunHooks } from './job-runner.service';
import { everyMinutes } from './job-schedule';
import { DEFAULT_RETRY } from './retry-policy';
import type { JobOutcome, RunnableJob } from './job.types';

/**
 * The run loop (RM M30.1).
 *
 * > ✅ Verify: poisoned job lands in DLQ after N retries.
 *
 * Every backoff here is instant. The delays themselves are asserted in
 * `retry-policy.spec.ts`, so sleeping through them would be testing
 * `setTimeout` — what this file asserts is what *happens* around each
 * attempt, and the delays it asked for are recorded and checked.
 */
function harness() {
  const metrics = new JobMetricsService();
  const deadLetters = new InMemoryDeadLetterStore();
  const slept: number[] = [];
  const hooks: RunHooks = {
    sleep: (ms) => {
      slept.push(ms);

      return Promise.resolve();
    },
    clock: () => new Date('2026-09-21T09:00:00.000Z'),
  };

  return { runner: new JobRunner(metrics, deadLetters), metrics, deadLetters, slept, hooks };
}

function job(handler: RunnableJob['handler'], overrides: Partial<RunnableJob> = {}): RunnableJob {
  return {
    name: 'test.sweep',
    summary: 'a sweep',
    schedule: everyMinutes(5),
    retry: DEFAULT_RETRY,
    timeoutMs: 5_000,
    handler,
    ...overrides,
  };
}

describe('JobRunner', () => {
  it('records the outcome of a run that works first time', async () => {
    const { runner, metrics, hooks } = harness();
    const outcome: JobOutcome = { expired: 3, refillDueWindowDays: null };

    const report = await runner.runToCompletion(job(() => Promise.resolve(outcome)), 'schedule', hooks);

    expect(report.attempts).toBe(1);
    expect(report.outcome).toEqual(outcome);
    expect(report.deadLetter).toBeNull();

    const snapshot = metrics.snapshot('test.sweep');
    expect(snapshot.started).toBe(1);
    expect(snapshot.succeeded).toBe(1);
    expect(snapshot.lastOutcome).toEqual(outcome);
    expect(snapshot.lastRunAt?.toISOString()).toBe('2026-09-21T09:00:00.000Z');
  });

  it('retries and recovers, counting the failed attempt without dead-lettering', async () => {
    const { runner, metrics, deadLetters, slept, hooks } = harness();
    let calls = 0;

    const report = await runner.runToCompletion(
      job(() => {
        calls += 1;

        return calls === 1 ? Promise.reject(new Error('lock timeout')) : Promise.resolve({ ok: true });
      }),
      'schedule',
      hooks,
    );

    expect(report.attempts).toBe(2);
    expect(report.deadLetter).toBeNull();
    // The delay before the first retry, from the shared policy.
    expect(slept).toEqual([30_000]);
    expect(deadLetters.size).toBe(0);

    const snapshot = metrics.snapshot('test.sweep');
    expect(snapshot.failedAttempts).toBe(1);
    expect(snapshot.succeeded).toBe(1);
    // Cleared on success: a stale error beside a green run is the single
    // most misread thing on an operations screen.
    expect(snapshot.lastError).toBeNull();
  });

  it('dead-letters a poisoned job after exactly N attempts', async () => {
    const { runner, metrics, deadLetters, slept, hooks } = harness();
    let calls = 0;

    const report = await runner.runToCompletion(
      job(() => {
        calls += 1;

        return Promise.reject(new Error('still broken'));
      }),
      'schedule',
      hooks,
    );

    expect(calls).toBe(DEFAULT_RETRY.attempts);
    expect(report.outcome).toBeNull();
    expect(slept).toEqual([30_000, 60_000]);

    const [entry] = await deadLetters.list();
    expect(entry?.job).toBe('test.sweep');
    expect(entry?.attempts).toBe(DEFAULT_RETRY.attempts);
    // Classification only, never the message (ADR-051).
    expect(entry?.error).toBe('Error');
    expect(entry?.trigger).toBe('schedule');
    expect(metrics.snapshot('test.sweep').deadLettered).toBe(1);
  });

  it('resolves rather than throwing when the job dies', async () => {
    // A driver that propagated would turn a failed sweep into an
    // unhandled rejection inside a timer callback, which takes the
    // process down.
    const { runner, hooks } = harness();

    await expect(
      runner.runToCompletion(job(() => Promise.reject(new Error('x'))), 'schedule', hooks),
    ).resolves.toBeDefined();
  });

  it('abandons an attempt that outruns its timeout', async () => {
    const { runner, deadLetters, hooks } = harness();

    const report = await runner.runToCompletion(
      job(
        () =>
          new Promise<JobOutcome>((resolve) => {
            // Longer than the timeout below and never awaited to
            // completion; `unref` keeps it from holding the suite open.
            setTimeout(() => {
              resolve({});
            }, 5_000).unref();
          }),
        { timeoutMs: 1_000, retry: { ...DEFAULT_RETRY, attempts: 1 } },
      ),
      'schedule',
      hooks,
    );

    expect(report.deadLetter?.error).toBe('JobTimeoutError job_timeout');
    expect(deadLetters.size).toBe(1);
  });

  it('revokes the database access of a handler it abandoned (F-14)', async () => {
    const { runner, hooks } = harness();
    let signal: AbortSignal | undefined;
    let later: () => void = () => undefined;
    const resumed = new Promise<void>((resolve) => {
      later = resolve;
    });

    const report = await runner.runToCompletion(
      job(
        (context) => {
          signal = context.signal;
          return new Promise<JobOutcome>(() => {
            // Still "running" after the timeout: what it would do next.
            setTimeout(() => {
              later();
            }, 50).unref();
          });
        },
        { timeoutMs: 20, retry: { ...DEFAULT_RETRY, attempts: 1 } },
      ),
      'schedule',
      hooks,
    );

    expect(report.deadLetter?.error).toBe('JobTimeoutError job_timeout');
    await resumed;
    expect(signal?.aborted).toBe(true);
    // The adapter checks this store before every statement (tenant-context.spec.ts).
  });

  it('ends the attempt and the retries of a run that lost its lease (#138)', async () => {
    const { runner, hooks } = harness();
    const lost = new AbortController();
    let signal: AbortSignal | undefined;
    let runs = 0;

    const report = await runner.runToCompletion(
      job(
        (context) => {
          runs += 1;
          signal = context.signal;
          setTimeout(() => {
            lost.abort();
          }, 10);
          return new Promise<JobOutcome>(() => undefined);
        },
        { timeoutMs: 5_000, retry: { ...DEFAULT_RETRY, attempts: 3 } },
      ),
      'schedule',
      hooks,
      'corr',
      lost.signal,
    );

    expect(runs).toBe(1);
    expect(signal?.aborted).toBe(true);
    expect(report.attempts).toBe(1);
    expect(report.deadLetter?.error).toBe('JobLeaseLostError job_lease_lost');
  });

  it('does not start another attempt when the lease was lost during the backoff (#138)', async () => {
    const { runner, hooks } = harness();
    const lost = new AbortController();
    let runs = 0;

    const report = await runner.runToCompletion(
      job(
        () => {
          runs += 1;
          return Promise.reject(new Error('x'));
        },
        { retry: { ...DEFAULT_RETRY, attempts: 3 } },
      ),
      'schedule',
      {
        ...hooks,
        sleep: () => {
          lost.abort();
          return Promise.resolve();
        },
      },
      'corr',
      lost.signal,
    );

    expect(runs).toBe(1);
    expect(report.attempts).toBe(1);
    expect(report.deadLetter?.error).toBe('JobLeaseLostError job_lease_lost');
  });

  it('normalises a non-Error throw into a bounded message', async () => {
    // A handler that rejects with something other than an `Error` is
    // exactly what the normalisation exists for, so the rule against
    // writing one is disabled here rather than worked around — a wrapped
    // `Error` would test nothing.
    const { runner, deadLetters, hooks } = harness();

    await runner.runToCompletion(
      job(
        // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
        () => Promise.reject('a bare string'),
        { retry: { ...DEFAULT_RETRY, attempts: 1 } },
      ),
      'manual',
      hooks,
    );

    expect((await deadLetters.list())[0]?.error).toBe('Error');
  });
});

describe('a dead letter that cannot be stored (ADR-051)', () => {
  it('does not crash the run, counts the failure and logs no message', async () => {
    const metrics = new JobMetricsService();
    const failing = new InMemoryDeadLetterStore();
    failing.record = () => Promise.reject(new Error('connection to postgresql://u:pw@db refused'));
    const runner = new JobRunner(metrics, failing);
    const hooks: RunHooks = { sleep: () => Promise.resolve(), clock: () => new Date() };

    const report = await runner.runToCompletion(
      job(() => Promise.reject(new Error('still broken')), { retry: { ...DEFAULT_RETRY, attempts: 1 } }),
      'schedule',
      hooks,
    );

    expect(report.outcome).toBeNull();
    expect(report.deadLetter).toBeNull();
    expect(metrics.snapshot('test.sweep').deadLettered).toBe(1);
    expect(metrics.snapshot('test.sweep').deadLetterWriteFailures).toBe(1);
  });
});

describe('messageOf', () => {
  it('redacts before it caps, so a cut cannot leave the head of a secret', () => {
    const raw = `${'x '.repeat(147)}password=${'S'.repeat(40)}`;

    expect(messageOf(new Error(raw))).not.toContain('SSSS');
  });

  it('never reads a database error\'s message', () => {
    const error = Object.assign(new Error('Invalid `prisma.patient.create()` invocation: firstName: "Maria"'), {
      code: 'P2002',
      meta: { target: ['national_id'] },
    });

    expect(messageOf(error)).not.toContain('Maria');
    expect(messageOf(error)).toContain('P2002');
  });

  it('caps a long provider message', () => {
    // A Prisma error's message can run to hundreds of characters of
    // query text — unreadable on an operations screen, and the one place
    // a column value could reach a log line.
    // Words, not one unbroken run: a 32+ character run is now redacted as a
    // probable key before it is capped (ADR-051).
    expect(messageOf(new Error('word '.repeat(100)))).toHaveLength(301);
    expect(messageOf(new Error('word '.repeat(100)))).toMatch(/…$/);
  });

  it('collapses whitespace so a stacked message stays one line', () => {
    expect(messageOf(new Error('two\n  lines'))).toBe('two lines');
  });

  it('never returns an empty string', () => {
    expect(messageOf(new Error(''))).toBe('The job failed without a message.');
  });
});

describe('InMemoryDeadLetterStore', () => {
  const base = {
    failedAt: new Date(),
    attempts: 1,
    error: 'e',
    correlationId: 'c',
    trigger: 'schedule',
  } as const;

  it('keeps the newest and drops the oldest at capacity', async () => {
    const store = new InMemoryDeadLetterStore();

    for (let index = 0; index < DEAD_LETTER_CAPACITY + 5; index += 1) {
      await store.record({ ...base, job: 'test.sweep', attempts: 3, correlationId: `failure ${String(index)}` });
    }

    expect(store.size).toBe(DEAD_LETTER_CAPACITY);
    // Newest first, and the newest is the one being diagnosed.
    expect((await store.list())[0]?.correlationId).toBe(`failure ${String(DEAD_LETTER_CAPACITY + 4)}`);
  });

  it('claims an entry once, so a replay cannot happen twice, and keeps the history', async () => {
    const store = new InMemoryDeadLetterStore();
    const entry = await store.record({ ...base, job: 'test.sweep', error: 'boom' });
    const claim = { userId: 'u-1', correlationId: 'r-1' };

    expect((await store.claimReplay(entry.id, claim))?.id).toBe(entry.id);
    expect(await store.claimReplay(entry.id, { userId: 'u-2', correlationId: 'r-2' })).toBeNull();
    expect(store.size).toBe(0);
    expect(await store.list()).toHaveLength(0);

    const [kept] = await store.list(undefined, true);
    expect(kept?.replayedBy).toBe('u-1');
    expect(kept?.replayCorrelationId).toBe('r-1');
  });

  it('releases only the claim it is asked to', async () => {
    const store = new InMemoryDeadLetterStore();
    const entry = await store.record({ ...base, job: 'test.sweep' });

    await store.claimReplay(entry.id, { userId: 'u-1', correlationId: 'r-1' });
    await store.releaseReplay(entry.id, { userId: 'u-2', correlationId: 'other' });
    expect(store.size).toBe(0);

    await store.releaseReplay(entry.id, { userId: 'u-1', correlationId: 'r-1' });
    expect(store.size).toBe(1);
  });

  it('filters by job', async () => {
    const store = new InMemoryDeadLetterStore();
    await store.record({ ...base, job: 'a.one' });
    await store.record({ ...base, job: 'b.two' });

    expect(await store.list('a.one')).toHaveLength(1);
    expect(await store.list()).toHaveLength(2);
  });
});

// Audit F5 (#24): `attempt` is the BullMQ worker's entry point and
// `runToCompletion` the in-process loop. Called from inside a request
// store, neither may hand it to the job.
describe('JobRunner request-scope isolation (F5)', () => {
  it('runs a single attempt (the broker path) outside the caller request store', async () => {
    const { runner } = harness();
    let scoped: boolean | undefined;

    await runInRequestScope(() =>
      runner.attempt(
        job(() => {
          scoped = inRequestScope();
          return Promise.resolve({});
        }),
        { attempt: 1, trigger: 'manual', correlationId: 'c-1', now: new Date() },
      ),
    );

    expect(scoped).toBe(false);
  });

  it('runs every attempt of a run, and the backoff between them, outside it', async () => {
    const { runner } = harness();
    const scopes: boolean[] = [];
    const hooks: RunHooks = {
      sleep: () => {
        scopes.push(inRequestScope());
        return Promise.resolve();
      },
      clock: () => new Date(),
    };
    let calls = 0;

    await runInRequestScope(() =>
      runner.runToCompletion(
        job(() => {
          calls += 1;
          scopes.push(inRequestScope());
          return calls < 3 ? Promise.reject(new Error('transient')) : Promise.resolve({});
        }),
        'manual',
        hooks,
      ),
    );

    expect(scopes.length).toBeGreaterThanOrEqual(3);
    expect(scopes.every((scoped) => !scoped)).toBe(true);
  });
});
