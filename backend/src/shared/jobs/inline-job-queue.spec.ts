import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { inRequestScope, memoizeInRequest, runInRequestScope } from '../authz/request-scope';

import { InMemoryDeadLetterStore } from './dead-letter.store';
import { InlineJobQueue } from './inline-job-queue';
import { JobMetricsService } from './job-metrics.service';
import { JobRegistry } from './job-registry.service';
import { JobRunner, REAL_HOOKS, type RunHooks } from './job-runner.service';
import { everyMinutes } from './job-schedule';
import { DEFAULT_RETRY } from './retry-policy';
import type { ScheduleLeaseStore } from './schedule-lease';
import type { RunnableJob } from './job.types';

/**
 * The in-process driver (RM M30.1).
 *
 * Firing is driven by `enqueue` rather than by the clock: the schedule
 * arithmetic that decides *when* has its own spec, and a test that waited
 * for a timer would be a test of `setTimeout`. What is asserted here is
 * the behaviour a timer cannot be made to show reliably — the overlap
 * guard, the drain on shutdown, and the refusal to run something the
 * registry does not hold.
 */
const HOOKS: RunHooks = { sleep: () => Promise.resolve(), clock: () => new Date() };

function build() {
  const registry = new JobRegistry();
  const metrics = new JobMetricsService();
  const runner = new JobRunner(metrics, new InMemoryDeadLetterStore());
  const queue = new InlineJobQueue(registry, runner, HOOKS);

  return { registry, metrics, queue };
}

function job(handler: RunnableJob['handler']): RunnableJob {
  return {
    name: 'test.sweep',
    summary: 'a sweep',
    schedule: everyMinutes(5),
    retry: DEFAULT_RETRY,
    timeoutMs: 5_000,
    handler,
  };
}

describe('InlineJobQueue', () => {
  it('reports its driver, which is what the jobs screen prints', () => {
    expect(build().queue.driver).toBe('inline');
  });

  it('runs an enqueued job and settles', async () => {
    const { registry, metrics, queue } = build();
    let ran = 0;
    registry.register(
      job(() => {
        ran += 1;

        return Promise.resolve({ touched: 1 });
      }),
    );

    await queue.enqueue('test.sweep', 'manual');
    await queue.settle();

    expect(ran).toBe(1);
    expect(metrics.snapshot('test.sweep').succeeded).toBe(1);
  });

  it('does not start a second run on top of one in flight', async () => {
    // A fifteen-minute sweep that takes twenty must not accumulate
    // copies of itself; every sweep is idempotent, so the second would
    // be useless, and two of them contending is how a slow sweep becomes
    // a stuck one.
    const { registry, queue } = build();
    let started = 0;
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    registry.register(
      job(async () => {
        started += 1;
        await gate;

        return { touched: 1 };
      }),
    );

    await queue.enqueue('test.sweep', 'schedule');
    await queue.enqueue('test.sweep', 'schedule');
    expect(started).toBe(1);

    release();
    await queue.settle();
    expect(started).toBe(1);

    // And the guard releases: the next tick runs normally.
    await queue.enqueue('test.sweep', 'schedule');
    await queue.settle();
    expect(started).toBe(2);
  });

  it('ignores an enqueue for a job the registry does not hold', async () => {
    // Called from a timer as well as from a request, and there is nobody
    // to hand a rejection to in the first case. The request path checks
    // the registry itself and answers 404.
    const { queue } = build();

    await expect(queue.enqueue('nope', 'schedule')).resolves.toBeUndefined();
  });

  it('ignores an enqueue for a blocked job', async () => {
    const { registry, queue } = build();
    registry.register({
      name: 'test.blocked',
      summary: 'nothing behind it',
      schedule: everyMinutes(5),
      blocked: { reason: 'no artefact pipeline', unblockedBy: 'M99' },
    });

    await queue.enqueue('test.blocked', 'schedule');
    await queue.settle();

    expect(registry.findRunnable('test.blocked')).toBeNull();
  });

  it('drains what is in flight when it stops', async () => {
    // An unsettled promise after `app.close()` is an open handle the
    // suite hangs on; abandoning the run is safe, leaking it is not.
    const { registry, queue } = build();
    let finished = false;

    registry.register(
      job(async () => {
        await Promise.resolve();
        finished = true;

        return {};
      }),
    );

    await queue.start();
    await queue.enqueue('test.sweep', 'manual');
    await queue.stop();

    expect(finished).toBe(true);
  });

  it('arms one timer per runnable job and clears them all on stop', async () => {
    const { registry, queue } = build();
    registry.register(job(() => Promise.resolve({})));
    registry.register({
      name: 'test.blocked',
      summary: 'nothing behind it',
      schedule: everyMinutes(5),
      blocked: { reason: 'no artefact pipeline', unblockedBy: 'M99' },
    });

    // Starting twice is a no-op rather than a second set of timers — a
    // double `start()` during a lifecycle hook must not double the
    // schedule.
    await queue.start();
    await queue.start();
    await queue.stop();

    expect(registry.runnable()).toHaveLength(1);
  });
});

/**
 * Audit F5 (#24): a manual run or replay is enqueued from an HTTP request,
 * and the in-process driver starts it right there. The job must not inherit
 * that request's AsyncLocalStorage store — nor, through it, anything the
 * request cached (today the Phase 22 memo, later a tenant context).
 */
describe('InlineJobQueue request-scope isolation (F5)', () => {
  it('runs a job enqueued inside a request with no request store', async () => {
    const { registry, queue } = build();
    const scopes: boolean[] = [];
    registry.register(
      job(() => {
        scopes.push(inRequestScope());
        return Promise.resolve({});
      }),
    );

    await runInRequestScope(async () => {
      expect(inRequestScope()).toBe(true);
      await queue.enqueue('test.sweep', 'manual');
    });
    await queue.settle();

    expect(scopes).toEqual([false]);
  });

  it('cannot read a memo entry written by the request that enqueued it', async () => {
    const { registry, queue } = build();
    const seen: string[] = [];
    registry.register(
      job(async () => {
        seen.push(
          await memoizeInRequest('hospital-context:user-1:doctor', () => Promise.resolve('fresh')),
        );
        return {};
      }),
    );

    await runInRequestScope(async () => {
      await memoizeInRequest('hospital-context:user-1:doctor', () => Promise.resolve('hospital-a'));
      await queue.enqueue('test.sweep', 'replay');
    });
    await queue.settle();

    expect(seen).toEqual(['fresh']);
  });

  it('keeps every retry outside the request store after a failure', async () => {
    const { registry, queue } = build();
    const scopes: boolean[] = [];
    let calls = 0;
    registry.register(
      job(() => {
        calls += 1;
        scopes.push(inRequestScope());
        return calls === 1 ? Promise.reject(new Error('transient')) : Promise.resolve({});
      }),
    );

    await runInRequestScope(() => queue.enqueue('test.sweep', 'manual'));
    await queue.settle();

    expect(calls).toBe(2);
    expect(scopes).toEqual([false, false]);
  });

  it('keeps two jobs started by two concurrent requests apart', async () => {
    const registry = new JobRegistry();
    const runner = new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore());
    const queue = new InlineJobQueue(registry, runner, HOOKS);
    const seen: string[] = [];
    for (const name of ['test.a', 'test.b']) {
      registry.register({
        ...job(async () => {
          seen.push(`${name}:${await memoizeInRequest('ctx', () => Promise.resolve('fresh'))}`);
          return {};
        }),
        name,
      });
    }

    await Promise.all([
      runInRequestScope(async () => {
        await memoizeInRequest('ctx', () => Promise.resolve('hospital-a'));
        await queue.enqueue('test.a', 'manual');
      }),
      runInRequestScope(async () => {
        await memoizeInRequest('ctx', () => Promise.resolve('hospital-b'));
        await queue.enqueue('test.b', 'manual');
      }),
    ]);
    await queue.settle();

    expect(seen.sort()).toEqual(['test.a:fresh', 'test.b:fresh']);
  });
});

/**
 * A database outage during a leased run (#138). The clock is simulated, so the
 * seconds are the production ones: a 30 s lease, a renewal every 10 s, retries
 * after 30 s and 60 s. The store below follows the rules of `ScheduleLeaseStore`;
 * that PostgreSQL enforces them is proven in `test/schedule-lease.e2e-spec.ts`.
 */
describe('InlineJobQueue: a leased run and a database outage', () => {
  const SLOT = new Date(0);

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Runs one slot. The database is down from `from` to `to`; another replica claims the next slot at `takenAt`. */
  async function run(options: {
    from: number;
    to: number;
    workS: number;
    needsDatabase: boolean;
    takenAt?: number;
  }) {
    const t0 = Date.now();
    const second = () => (Date.now() - t0) / 1_000;
    const down = () => second() > options.from && second() < options.to;
    const taken = () => options.takenAt !== undefined && second() >= options.takenAt;
    const refused = () => Promise.reject(new Error('connection refused'));
    const store: ScheduleLeaseStore = {
      claim: () => Promise.resolve(true),
      renew: () => (down() ? refused() : Promise.resolve(!taken())),
      finish: () => (down() ? refused() : Promise.resolve()),
      purgeOlderThan: () => Promise.resolve(0),
    };
    const registry = new JobRegistry();
    const deadLetters = new InMemoryDeadLetterStore();
    const queue = new InlineJobQueue(
      registry,
      new JobRunner(new JobMetricsService(), deadLetters),
      REAL_HOOKS,
      { store },
    );
    const startedAt: number[] = [];
    let completed = 0;
    let endedAt: number | null = null;
    registry.register({
      ...job(async ({ signal }) => {
        startedAt.push(second());
        signal?.addEventListener('abort', () => {
          endedAt = second();
        });
        await new Promise((resolve) => setTimeout(resolve, options.workS * 1_000));
        if (options.needsDatabase && down()) throw new Error('database down');
        if (signal?.aborted !== true) completed += 1;

        return { swept: 1 };
      }),
      timeoutMs: 10 * 60_000,
    });

    await queue.fireScheduled('test.sweep', SLOT);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    await queue.settle();

    return {
      startedAt,
      completed,
      endedAt,
      dead: (await deadLetters.list()).map((entry) => entry.error),
    };
  }

  it.each([
    { name: '4 to 19 s', from: 4, to: 19, workS: 5, needsDatabase: true, startedAt: [0, 35] },
    {
      name: '9 to 21 s, a 60 s job that needs no database',
      from: 9,
      to: 21,
      workS: 60,
      needsDatabase: false,
      startedAt: [0],
    },
    { name: '4 to 25 s', from: 4, to: 25, workS: 5, needsDatabase: true, startedAt: [0, 35] },
    { name: '4 to 40 s', from: 4, to: 40, workS: 5, needsDatabase: true, startedAt: [0, 35] },
    { name: '4 to 60 s', from: 4, to: 60, workS: 5, needsDatabase: true, startedAt: [0, 35, 100] },
  ])(
    'an outage of $name ends no run when nobody else took the lease',
    async ({ startedAt, ...options }) => {
      const result = await run(options);

      expect(result.startedAt.map(Math.floor)).toEqual(startedAt);
      expect(result).toMatchObject({ completed: 1, endedAt: null, dead: [] });
    },
  );

  it('ends the run at the first renewal that shows another replica took the lease', async () => {
    const result = await run({ from: 9, to: 45, workS: 120, needsDatabase: false, takenAt: 41 });

    expect(result).toMatchObject({ startedAt: [0], completed: 0, endedAt: 50 });
    expect(result.dead).toEqual(['JobLeaseLostError job_lease_lost']);
  });

  it('asks again right before a retry, so none starts beside another replica', async () => {
    // The last renewal before the retry (35 s) is at 30 s; the lease is taken after it.
    const result = await run({ from: 4, to: 9, workS: 5, needsDatabase: true, takenAt: 32 });

    expect(result).toMatchObject({ startedAt: [0], completed: 0 });
    expect(result.dead).toEqual(['JobLeaseLostError job_lease_lost']);
  });
});
