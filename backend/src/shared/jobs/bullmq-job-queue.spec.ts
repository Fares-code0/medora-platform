import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Queue, type Worker } from 'bullmq';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { BullmqJobQueue, QUEUE_NAME, type BullmqTuning } from './bullmq-job-queue';
import { InMemoryDeadLetterStore } from './dead-letter.store';
import { JobMetricsService } from './job-metrics.service';
import { JobRegistry } from './job-registry.service';
import { JobRunner } from './job-runner.service';
import { dailyAtUtc, everyHours, everyMinutes } from './job-schedule';
import type { JobContext, RunnableJob } from './job.types';
import { classifyQueueHealth, unreachableObservation } from './queue-health';

/**
 * The BullMQ driver, against a real broker (RM M30.1).
 *
 * ## Why this talks to Redis instead of mocking it
 *
 * The three things the driver exists to get right are all the broker's
 * behaviour, not this code's: that a repeatable schedule is *upserted*
 * rather than duplicated on restart, that a job dispatched by name
 * reaches the right handler, and that the retry policy the registry
 * declares is the one the broker applies. A mocked `Queue` would assert
 * that the right methods were called with the right arguments — which is
 * a test of this file's spelling and would pass just as happily if
 * BullMQ's semantics were not what the header assumes.
 *
 * Redis is a declared dependency of the platform (`REDIS_URL` is
 * required, and `/health` reports it), and CI runs one as a service
 * container beside Postgres for this file.
 *
 * ## The queue is obliterated around every test
 *
 * Job schedulers and failed jobs survive a process, so without this a
 * second run would inherit the first one's state and the "upsert does
 * not duplicate" assertion would pass for the wrong reason.
 */
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';

function job(overrides: Partial<RunnableJob> = {}): RunnableJob {
  return {
    name: 'test.bullmq-sweep',
    summary: 'a sweep',
    schedule: everyMinutes(5),
    // One attempt by default, so a test that wants retries asks for them
    // and no test waits on a backoff it did not choose.
    retry: { attempts: 1, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 },
    timeoutMs: 5_000,
    handler: () => Promise.resolve({ touched: 1 }),
    ...overrides,
  };
}

/** Polls a condition rather than sleeping a fixed time. */
async function until(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 20_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }

  throw new Error(`Timed out waiting for ${label}`);
}

/**
 * The minimum of `JobRegistry` the driver reads. The real registry refuses
 * an interval under a minute, which is right for production and too slow
 * for a test that has to watch many intervals go by.
 */
function registryOf(definition: RunnableJob): JobRegistry {
  return {
    runnable: () => [definition],
    findRunnable: (name: string) => (name === definition.name ? definition : null),
  } as unknown as JobRegistry;
}

/** A replica: its own registry, runner and metrics, over `url`. */
function replicaOf(
  definition: RunnableJob,
  url = REDIS_URL,
  tuning: BullmqTuning = {},
): BullmqJobQueue {
  return new BullmqJobQueue(
    registryOf(definition),
    new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()),
    url,
    tuning,
  );
}

/** A scheduler occurrence's id is `repeat:<key>:<slot millis>`. */
const slotOf = (correlationId: string): number => Number(correlationId.split(':').pop());

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let inspector: Queue;

async function clean(): Promise<void> {
  await inspector.obliterate({ force: true });
}

describe('BullmqJobQueue', () => {
  beforeAll(async () => {
    inspector = new Queue(QUEUE_NAME, { connection: { url: REDIS_URL } });
    await clean();
  });

  afterAll(async () => {
    await inspector.close();
  });

  afterEach(async () => {
    await clean();
  });

  it('runs an enqueued job through a worker', async () => {
    const registry = new JobRegistry();
    const metrics = new JobMetricsService();
    const queue = new BullmqJobQueue(registry, new JobRunner(metrics, new InMemoryDeadLetterStore()), REDIS_URL);
    let ran = 0;

    registry.register(
      job({
        handler: () => {
          ran += 1;

          return Promise.resolve({ touched: 1 });
        },
      }),
    );

    await queue.start();
    await queue.enqueue('test.bullmq-sweep', 'manual');
    await until(() => ran === 1, 'the worker to run the job');

    expect(metrics.snapshot('test.bullmq-sweep').succeeded).toBe(1);
    expect(queue.driver).toBe('bullmq');

    await queue.stop();
  });

  it('rejects an enqueue while the queue is not started, rather than dropping it (#138)', async () => {
    const queue = replicaOf(job());

    await expect(queue.enqueue('test.bullmq-sweep', 'replay')).rejects.toMatchObject({
      status: 503,
      code: 'service_unavailable',
    });
  });

  it('refuses an enqueue when the queue is closed while its health is checked', async () => {
    const queue = replicaOf(job());
    await queue.start();
    const health = queue.health.bind(queue);
    vi.spyOn(queue, 'health').mockImplementationOnce(async () => {
      const answer = await health();
      await queue.stop();
      return answer;
    });

    await expect(queue.enqueue('test.bullmq-sweep', 'manual')).rejects.toMatchObject({
      status: 503,
      code: 'service_unavailable',
    });
  });

  it('registers one scheduler per runnable job, and upserting does not duplicate it', async () => {
    // The restart case: `upsertJobScheduler` is keyed by the job's own
    // name, so a redeploy updates the entry rather than adding a second
    // one. Without that, every deploy would double the schedule.
    const registry = new JobRegistry();
    const queue = new BullmqJobQueue(registry, new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()), REDIS_URL);

    registry.register(job({ schedule: everyMinutes(15) }));
    registry.register(job({ name: 'test.bullmq-daily', schedule: dailyAtUtc(3, 10) }));
    registry.register({
      name: 'test.bullmq-blocked',
      summary: 'nothing behind it',
      schedule: everyMinutes(5),
      blocked: { reason: 'no artefact pipeline', unblockedBy: 'M99' },
    });

    await queue.start();
    await queue.stop();

    // A second process over the same Redis — the redeploy.
    const second = new BullmqJobQueue(registry, new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()), REDIS_URL);
    await second.start();
    await second.stop();

    const schedulers = await inspector.getJobSchedulers();
    const names = schedulers.map((entry) => entry.key).sort();

    // The blocked job is registered in the registry and deliberately
    // absent from the broker: it is never enqueued, so a repeatable
    // entry for it would be a schedule that fires into nothing.
    expect(names).toEqual(['test.bullmq-daily', 'test.bullmq-sweep']);

    const interval = schedulers.find((entry) => entry.key === 'test.bullmq-sweep');
    const daily = schedulers.find((entry) => entry.key === 'test.bullmq-daily');
    expect(Number(interval?.every)).toBe(15 * 60_000);
    // Generated from `dailyAtUtc`, not parsed — see `cronPatternFor`.
    expect(daily?.pattern).toBe('10 3 * * *');
    expect(daily?.tz).toBe('UTC');
  });

  it('two replicas started together share one repeatable schedule and one pending occurrence (#138)', async () => {
    // Two independent processes' worth of kernel (separate registry, runner
    // and metrics) over the same Redis, started concurrently — a rolling
    // deploy's overlap. The broker keys the scheduler by job name, so the
    // second `upsertJobScheduler` updates the first rather than adding to it,
    // and the single next occurrence is one delayed job, not two.
    const replica = () => {
      const registry = new JobRegistry();
      registry.register(job({ schedule: everyMinutes(15) }));

      return new BullmqJobQueue(
        registry,
        new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()),
        REDIS_URL,
      );
    };
    const a = replica();
    const b = replica();

    await Promise.all([a.start(), b.start()]);

    try {
      const schedulers = await inspector.getJobSchedulers();
      expect(schedulers.map((entry) => entry.key)).toEqual(['test.bullmq-sweep']);

      const pending = await inspector.getJobs(['delayed', 'waiting', 'active']);
      expect(pending.filter((entry) => entry.name === 'test.bullmq-sweep')).toHaveLength(1);
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }
  });

  it('applies the registry’s retry policy and dead-letters the final failure once', async () => {
    // Both halves matter. The broker owns the retry loop here, so the
    // count proves the policy crossed the boundary; and only the *last*
    // failure is a dead letter, because the intermediate ones are
    // retries the broker is about to make.
    const registry = new JobRegistry();
    const deadLetters = new InMemoryDeadLetterStore();
    const metrics = new JobMetricsService();
    const queue = new BullmqJobQueue(registry, new JobRunner(metrics, deadLetters), REDIS_URL);
    let attempts = 0;

    registry.register(
      job({
        retry: { attempts: 3, backoff: 'fixed', delayMs: 10, maxDelayMs: 10 },
        handler: () => {
          attempts += 1;

          return Promise.reject(new Error('still broken'));
        },
      }),
    );

    await queue.start();
    await queue.enqueue('test.bullmq-sweep', 'manual');
    await until(() => deadLetters.size === 1, 'the job to be dead-lettered');
    // Settle: a fourth attempt would arrive after the assertion below.
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(attempts).toBe(3);
    // Classification only: no message text is persisted (ADR-051).
    expect((await deadLetters.list())[0]?.error).toBe('Error');
    expect((await deadLetters.list())[0]?.trigger).toBe('manual');
    // One entry, for the third attempt: the two failures with retries left are not dead letters.
    expect((await deadLetters.list()).map((entry) => entry.attempts)).toEqual([3]);
    expect(metrics.snapshot('test.bullmq-sweep').deadLettered).toBe(1);
    expect(metrics.snapshot('test.bullmq-sweep').failedAttempts).toBe(3);

    await queue.stop();
  });

  it('discards a queued job this build no longer declares', async () => {
    // Left in Redis by a previous deployment. Dropping it is right;
    // failing it would retry something with no handler for ever.
    const registry = new JobRegistry();
    const deadLetters = new InMemoryDeadLetterStore();
    const queue = new BullmqJobQueue(registry, new JobRunner(new JobMetricsService(), deadLetters), REDIS_URL);

    registry.register(job());
    await queue.start();
    await inspector.add('test.bullmq-removed', { trigger: 'schedule' }, { attempts: 1 });

    await until(async () => (await inspector.getCompleted()).length > 0, 'the worker to drop it');

    expect(deadLetters.size).toBe(0);
    expect((await inspector.getFailed()).length).toBe(0);

    await queue.stop();
  });
  it('two replicas over many short intervals execute each occurrence exactly once (#138)', async () => {
    // 400 ms leaves the broker headroom on a loaded machine: an occurrence
    // processed later than the next slot makes BullMQ skip that slot (see
    // the outage case), which would read as a missed interval here.
    const EVERY = 400;
    const runs: { replica: string; slot: number }[] = [];
    const definition = (replica: string): RunnableJob =>
      job({
        schedule: { kind: 'every', ms: EVERY },
        handler: (context: JobContext) => {
          runs.push({ replica, slot: slotOf(context.correlationId) });

          return Promise.resolve({ ok: true });
        },
      });
    const a = replicaOf(definition('A'));
    const b = replicaOf(definition('B'));

    await Promise.all([a.start(), b.start()]);

    try {
      await until(() => runs.length >= 15, '15 occurrences');
    } finally {
      await Promise.all([a.stop(), b.stop()]);
    }

    const slots = runs.map((run) => run.slot);
    const sorted = [...new Set(slots)].sort((x, y) => x - y);
    const duplicates = slots.filter((slot, index) => slots.indexOf(slot) !== index);
    const missing: number[] = [];
    for (let slot = sorted[0]!; slot <= sorted.at(-1)!; slot += EVERY)
      if (!sorted.includes(slot)) missing.push(slot);
    // No occurrence ran twice, on either replica; every one is on the grid;
    // none between the first and the last was skipped.
    expect({ duplicates, offGrid: sorted.filter((slot) => slot % EVERY !== 0), missing }).toEqual({
      duplicates: [],
      offGrid: [],
      missing: [],
    });
    console.log(
      `[lease138] bullmq: ${String(runs.length)} consecutive intervals, A ran ${String(runs.filter((r) => r.replica === 'A').length)}, B ran ${String(runs.filter((r) => r.replica === 'B').length)}`,
    );
  }, 30_000);

  it('after every worker was down for several intervals, one overdue occurrence runs, the rest are skipped (#138)', async () => {
    const EVERY = 200;
    const runs: { slot: number; at: number }[] = [];
    const definition = job({
      schedule: { kind: 'every', ms: EVERY },
      handler: (context: JobContext) => {
        runs.push({ slot: slotOf(context.correlationId), at: Date.now() });

        return Promise.resolve({ ok: true });
      },
    });

    // The scheduler is registered, then every replica goes away. The first
    // slot may fall due (and run) before the stop completes; what is measured
    // is what happens to the slots after it.
    const before = replicaOf(definition);
    await before.start();
    await before.stop();
    const outageFrom = Date.now();
    const ranBefore = runs.length;

    // Five intervals with nobody running: this is the outage being measured.
    await pause(5 * EVERY + 50);

    const restartedAt = Date.now();
    const after = replicaOf(definition);
    await after.start();

    try {
      await until(() => runs.length >= ranBefore + 4, 'the occurrences after the restart');
    } finally {
      await after.stop();
    }

    const afterRestart = runs.slice(ranBefore);
    const overdue = afterRestart.filter((run) => run.slot < restartedAt);
    // Exactly one occurrence whose slot fell inside the outage ran, first.
    expect(overdue).toHaveLength(1);
    expect(afterRestart[0]).toBe(overdue[0]);
    expect(overdue[0]!.slot).toBeGreaterThan(outageFrom - EVERY);
    // Then the schedule resumes on the grid after the restart; the other
    // missed slots never ran.
    expect(
      afterRestart.slice(1).every((run) => run.slot > restartedAt && run.slot % EVERY === 0),
    ).toBe(true);
    expect(new Set(runs.map((run) => run.slot)).size).toBe(runs.length);
  }, 30_000);

  it('re-delivers a job whose worker died mid-run once its lock expires, so it executes twice (#138)', async () => {
    // A small lock and stall check, so the expiry takes half a second
    // rather than BullMQ's default 30 s.
    const tuning: BullmqTuning = { worker: { lockDuration: 500, stalledInterval: 250 } };
    const runs: { replica: string; id: string; attempt: number }[] = [];
    let releaseA = (): void => {};
    const definition = (replica: string, hold: boolean): RunnableJob =>
      job({
        handler: async (context: JobContext) => {
          runs.push({ replica, id: context.correlationId, attempt: context.attempt });
          if (hold) {
            await new Promise<void>((resolve) => {
              releaseA = resolve;
            });
          }

          return { ok: true };
        },
      });
    const a = replicaOf(definition('A', true), REDIS_URL, tuning);

    await a.start();
    await a.enqueue('test.bullmq-sweep', 'manual');
    await until(() => runs.length === 1, 'replica A to take the job');

    // Replica A dies: its worker stops without finishing the job or
    // renewing its lock.
    const aWorker = (a as unknown as { worker: Worker }).worker;
    const closing = aWorker.close(true);
    const b = replicaOf(definition('B', false), REDIS_URL, tuning);
    await b.start();

    try {
      await until(() => runs.length === 2, 'replica B to receive the stalled job');
      await until(async () => (await inspector.getCompletedCount()) === 1, 'the job to complete');
    } finally {
      releaseA();
      await closing;
      await a.stop();
      await b.stop();
    }

    expect(runs.map((run) => run.replica)).toEqual(['A', 'B']);
    // The same job, not a new one: at-least-once, and the handler ran twice.
    expect(runs[1]!.id).toBe(runs[0]!.id);
    expect(await inspector.getFailedCount()).toBe(0);
  }, 30_000);

  /**
   * Every worker that takes the job dies mid-run. Starts replicas one after
   * another until one does not get to run it, or `replicas` have.
   */
  async function killEveryWorker(definition: RunnableJob, replicas: number, trigger: 'manual' | 'schedule') {
    let runs = 0;
    const hanging: RunnableJob = {
      ...definition,
      handler: () => {
        runs += 1;

        return new Promise<never>(() => undefined);
      },
    };
    const seen = [];

    for (let index = 0; index < replicas; index += 1) {
      const deadLetters = new InMemoryDeadLetterStore();
      const metrics = new JobMetricsService();
      const replica = new BullmqJobQueue(registryOf(hanging), new JobRunner(metrics, deadLetters), REDIS_URL, {
        // BullMQ's default `maxStalledCount` (1) is what production runs with.
        worker: { lockDuration: 500, stalledInterval: 250 },
      });

      await replica.start();
      if (index === 0 && trigger === 'manual') await replica.enqueue(definition.name, 'manual');
      // The scheduler's own pending occurrence, brought forward, so no second
      // one falls due while the test runs.
      if (index === 0 && trigger === 'schedule') await (await inspector.getDelayed())[0]!.promote();
      await until(
        async () => runs === index + 1 || (await inspector.getFailedCount()) === 1,
        'the job to run again or to fail',
      );
      // Lets the `failed` event reach the driver.
      await pause(100);
      seen.push({ deadLetters, metrics });
      await (replica as unknown as { worker: Worker }).worker.close(true);
      await replica.stop();
    }

    return { runs, last: seen.at(-1)! };
  }

  it('fails a manual job on its second stall, without a third run, and dead-letters it (#138)', async () => {
    const { runs, last } = await killEveryWorker(job(), 3, 'manual');

    expect(runs).toBe(2);
    const [failed] = await inspector.getFailed();
    expect(failed?.failedReason).toBe('job stalled more than allowable limit');
    expect((await last.deadLetters.list()).map((entry) => [entry.error, entry.attempts, entry.trigger])).toEqual([
      ['UnrecoverableError', 1, 'manual'],
    ]);
    // Counted as dead-lettered only: the stalled runs never reported a failure.
    expect(last.metrics.snapshot('test.bullmq-sweep')).toMatchObject({
      started: 0,
      failedAttempts: 0,
      deadLettered: 1,
    });
  }, 30_000);

  it('dead-letters a job failed for stalling once, even with retries left (#138)', async () => {
    // BullMQ fails it for good with one attempt made out of three.
    const { runs, last } = await killEveryWorker(
      job({ retry: { attempts: 3, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 } }),
      3,
      'manual',
    );

    expect(runs).toBe(2);
    expect(await inspector.getFailedCount()).toBe(1);
    expect((await last.deadLetters.list()).map((entry) => [entry.error, entry.attempts])).toEqual([
      ['UnrecoverableError', 1],
    ]);
    expect(last.metrics.snapshot('test.bullmq-sweep').deadLettered).toBe(1);
  }, 30_000);

  it('never fails a scheduled occurrence for stalling: it is re-delivered every time (#138)', async () => {
    const { runs, last } = await killEveryWorker(job({ schedule: everyHours(24) }), 4, 'schedule');

    expect(runs).toBe(4);
    expect(await inspector.getFailedCount()).toBe(0);
    expect(last.deadLetters.size).toBe(0);
    const [occurrence] = await inspector.getJobs(['active']);
    expect(occurrence?.stalledCounter).toBe(3);
  }, 30_000);
});

/**
 * The broker itself unreachable. These start a private `redis-server` on a
 * free port, so the shared Redis is never stopped; skipped where the binary
 * is not installed.
 */
const REDIS_SERVER = spawnSync('redis-server', ['--version']).status === 0;

describe.runIf(REDIS_SERVER)('BullmqJobQueue when the broker is unreachable (#138)', () => {
  const port = 21_000 + Math.floor(Math.random() * 20_000);
  const url = `redis://127.0.0.1:${String(port)}/0`;
  let server: ChildProcess | null = null;
  let dir = '';

  async function startServer(): Promise<void> {
    server = spawn(
      'redis-server',
      [
        '--port',
        String(port),
        '--bind',
        '127.0.0.1',
        '--save',
        '',
        '--appendonly',
        'yes',
        '--dir',
        dir,
      ],
      { stdio: 'ignore' },
    );
    const probe = new Queue('probe', { connection: { url } });
    try {
      await until(async () => {
        try {
          await probe.getJobCounts();

          return true;
        } catch {
          return false;
        }
      }, 'the private redis-server');
    } finally {
      await probe.close();
    }
  }

  async function stopServer(): Promise<void> {
    const running = server;
    server = null;
    if (running === null) return;
    await new Promise<void>((resolve) => {
      running.once('exit', () => {
        resolve();
      });
      running.kill('SIGKILL');
    });
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'lease138-redis-'));
  });

  afterAll(async () => {
    await stopServer();
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not hang boot when Redis is down at start, and registers the schedule once Redis comes up', async () => {
    const queue = replicaOf(job({ schedule: everyMinutes(15) }), url, { startWaitMs: 300 });
    const startedAt = Date.now();

    // Before the bound, `start()` awaited `upsertJobScheduler`, which with no
    // broker neither resolved nor rejected (measured: still pending after 20 s).
    await queue.start();
    expect(Date.now() - startedAt).toBeLessThan(5_000);

    await startServer();
    const check = new Queue(QUEUE_NAME, { connection: { url } });
    try {
      await until(
        async () => (await check.getJobSchedulers()).length === 1,
        'the late registration',
        20_000,
      );
      expect((await check.getJobSchedulers()).map((entry) => entry.key)).toEqual([
        'test.bullmq-sweep',
      ]);
    } finally {
      await check.obliterate({ force: true });
      await check.close();
      await queue.stop();
      await stopServer();
    }
  }, 40_000);

  it('stop() returns when Redis never came up', async () => {
    const queue = replicaOf(job(), url, { startWaitMs: 300, stopWaitMs: 300 });
    await queue.start();

    const stopping = Date.now();
    await queue.stop();
    expect(Date.now() - stopping).toBeLessThan(5_000);
  }, 15_000);

  it('stop() returns when Redis died under a running job, and the close completes once Redis is back', async () => {
    await startServer();
    let runs = 0;
    let release = (): void => {};
    const queue = replicaOf(
      job({
        handler: async () => {
          runs += 1;
          await new Promise<void>((resolve) => {
            release = resolve;
          });

          return { ok: true };
        },
      }),
      url,
      { stopWaitMs: 300 },
    );
    await queue.start();
    await queue.enqueue('test.bullmq-sweep', 'manual');
    await until(() => runs === 1, 'the job to start');
    const { worker } = queue as unknown as { worker: Worker };
    await stopServer();

    const stopping = Date.now();
    await queue.stop();
    expect(Date.now() - stopping).toBeLessThan(5_000);

    // This process lives on, so the job can still end and be recorded. One
    // that exits instead has its job re-delivered (the lock-expiry test above).
    release();
    await startServer();
    const check = new Queue(QUEUE_NAME, { connection: { url } });
    try {
      await until(async () => (await check.getCompletedCount()) === 1, 'the job to be recorded');
      await until(() => !worker.isRunning(), 'the abandoned close to finish');
      expect(runs).toBe(1);
    } finally {
      await check.close();
      await stopServer();
    }
  }, 60_000);

  it('refuses an enqueue promptly while Redis is down', async () => {
    const queue = replicaOf(job(), url, { startWaitMs: 300, stopWaitMs: 300 });
    await queue.start();

    try {
      await expect(queue.enqueue('test.bullmq-sweep', 'manual')).rejects.toMatchObject({
        status: 503,
        code: 'service_unavailable',
      });
    } finally {
      await queue.stop();
    }
  }, 10_000);

  it('stop() still waits for a running job, past its bound, after one probe that got no answer', async () => {
    await startServer();
    let started = false;
    let finished = false;
    const queue = replicaOf(
      job({
        handler: async () => {
          started = true;
          await pause(1_000);
          finished = true;

          return { ok: true };
        },
      }),
      url,
      { stopWaitMs: 100 },
    );
    try {
      await queue.start();
      await queue.enqueue('test.bullmq-sweep', 'manual');
      await until(() => started, 'the job to start');
      const health = vi
        .spyOn(queue, 'health')
        .mockResolvedValueOnce(classifyQueueHealth(unreachableObservation('bullmq')));
      await queue.stop();
      expect(finished).toBe(true);
      expect(health.mock.calls.length).toBeGreaterThan(1);
    } finally {
      await stopServer();
    }
  }, 30_000);

  it('a broker outage mid-run: nothing runs during it, one overdue occurrence runs on reconnect, then the grid resumes', async () => {
    const EVERY = 250;
    const runs: number[] = [];
    await startServer();
    const queue = replicaOf(
      job({
        schedule: { kind: 'every', ms: EVERY },
        handler: (context: JobContext) => {
          runs.push(slotOf(context.correlationId));

          return Promise.resolve({ ok: true });
        },
      }),
      url,
    );

    try {
      await queue.start();
      await until(() => runs.length >= 2, 'two occurrences before the outage');

      // The broker dies (SIGKILL; the append-only file keeps its state).
      await stopServer();
      const outageFrom = Date.now();
      const ranBefore = runs.length;
      await pause(4 * EVERY);
      expect(runs.length).toBe(ranBefore);

      const restoredAt = Date.now();
      await startServer();
      await until(() => runs.length >= ranBefore + 3, 'occurrences after the outage', 20_000);

      const after = runs.slice(ranBefore);
      // At most one occurrence whose slot fell inside the outage, then only new slots.
      expect(
        after.filter((slot) => slot > outageFrom && slot < restoredAt).length,
      ).toBeLessThanOrEqual(1);
      expect(new Set(runs).size).toBe(runs.length);
      console.log(
        `[lease138] bullmq broker outage: ${String(after.filter((slot) => slot < restoredAt).length)} overdue occurrence(s) ran on reconnect; ` +
          `outage covered ${String(Math.floor((restoredAt - outageFrom) / EVERY))} intervals`,
      );
    } finally {
      await queue.stop();
      await stopServer();
    }
  }, 60_000);
});
