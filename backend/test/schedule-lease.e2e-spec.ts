import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  InlineJobQueue,
  JOB_QUEUE,
  JobRegistry,
  JobRunner,
  REAL_HOOKS,
  ScheduleLeaseStore,
  type RunnableJob,
} from '../src/shared/jobs';
import { ScheduleLeaseJobs } from '../src/shared/jobs/schedule-lease.jobs';
import { type AuthHarness, createAuthHarness } from './support/auth-app';
import { RUNTIME_URL_ENV, runtimeRoleRequired } from './support/runtime-role';

/**
 * Execution leases for inline schedules, against PostgreSQL (#138, ADR-052).
 *
 * Two Nest applications are booted over one database: two API replicas,
 * each with its own connection pool (and, under
 * `npm run test:e2e:runtime-role`, each connected as the restricted runtime
 * role). Each replica's `ScheduleLeaseStore` drives `InlineJobQueue`
 * instances built here, so a test chooses the job, the TTL and, for most
 * cases, the slots: `fireScheduled(name, slot)` is exactly what a timer does
 * when slot `slot` falls due, and driving it directly lets a test cover a
 * hundred intervals in a second without depending on timer precision. One
 * case runs the real timers on a short interval.
 *
 * An execution is counted by the handler itself, per replica, so "exactly
 * one execution per slot" is observed, not inferred from the lease rows.
 */
let a: AuthHarness;
let b: AuthHarness;

const PREFIX = 'test.lease138';
let sequence = 0;

/** A job name nobody else uses, so rules 2 and 3 never see another test's rows. */
function uniqueJob(label: string): string {
  sequence += 1;

  return `${PREFIX}.${label}.${String(Date.now())}.${String(sequence)}`;
}

/** The slot grid of a test: one minute apart, anchored at a fixed instant. */
const BASE = Date.UTC(2030, 0, 1);
const slotAt = (index: number) => new Date(BASE + index * 60_000);

interface Replica {
  readonly queue: InlineJobQueue;
  readonly owner: string;
  /** Slots this replica's handler actually executed, in order. */
  readonly executed: number[];
  /** Holds the handler until released, when `holdNext` is set. */
  holdNext: boolean;
  release: () => void;
  started: number;
  /** The signal the last run was given; aborted when the run was ended. */
  signal?: AbortSignal | undefined;
}

/**
 * The minimum of `JobRegistry` the driver reads. The real registry refuses
 * an interval under a minute, which is right for production and too slow
 * for a test of the timer path.
 */
function registryOf(job: RunnableJob): JobRegistry {
  return {
    runnable: () => [job],
    findRunnable: (name: string) => (name === job.name ? job : null),
  } as unknown as JobRegistry;
}

function replica(
  harness: AuthHarness,
  name: string,
  options: {
    owner: string;
    ttlMs?: number;
    renewEveryMs?: number;
    store?: ScheduleLeaseStore;
    everyMs?: number;
  },
): Replica {
  const state: Replica = {
    queue: undefined as unknown as InlineJobQueue,
    owner: options.owner,
    executed: [],
    holdNext: false,
    release: () => {},
    started: 0,
  };
  let currentSlot = -1;
  const job: RunnableJob = {
    name,
    summary: 'lease test',
    schedule: { kind: 'every', ms: options.everyMs ?? 60_000 },
    retry: { attempts: 1, backoff: 'fixed', delayMs: 0, maxDelayMs: 0 },
    timeoutMs: 60_000,
    handler: async ({ signal }) => {
      state.started += 1;
      state.signal = signal;
      state.executed.push(currentSlot);
      if (state.holdNext) {
        state.holdNext = false;
        await new Promise<void>((resolve) => {
          state.release = resolve;
        });
      }

      return { ok: true };
    },
  };
  const store: ScheduleLeaseStore =
    options.store ?? harness.app.get<ScheduleLeaseStore>(ScheduleLeaseStore);
  // Records which slot a winning claim was for, so the handler that follows
  // it can say which slot it executed (the per-process guard means at most
  // one run of the job per replica at a time).
  const recording: ScheduleLeaseStore = {
    claim: async (job_, slot, owner, ttl) => {
      const won = await store.claim(job_, slot, owner, ttl);
      if (won) currentSlot = slot.getTime();

      return won;
    },
    renew: (...args) => store.renew(...args),
    finish: (...args) => store.finish(...args),
    purgeOlderThan: (...args) => store.purgeOlderThan(...args),
  };

  (state as { queue: InlineJobQueue }).queue = new InlineJobQueue(
    registryOf(job),
    harness.app.get(JobRunner),
    REAL_HOOKS,
    {
      store: recording,
      instanceId: options.owner,
      ttlMs: options.ttlMs ?? 30_000,
      renewEveryMs: options.renewEveryMs ?? 10_000,
    },
  );

  return state;
}

/** Every replica fires `slot` at once, as their timers would; then all settle. */
async function fireAll(replicas: readonly Replica[], name: string, slot: Date): Promise<void> {
  await Promise.all(replicas.map((r) => r.queue.fireScheduled(name, slot)));
  await Promise.all(replicas.map((r) => r.queue.settle()));
}

async function until(
  predicate: () => boolean | Promise<boolean>,
  label: string,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

async function rows(name: string) {
  return a.prisma.jobScheduleLease.findMany({
    where: { jobName: name },
    orderBy: { slotStart: 'asc' },
  });
}

/** Whether the lease of one slot has run out, by the database's clock. */
async function expired(name: string, slot: Date): Promise<boolean> {
  const found = await a.prisma.$queryRaw<{ expired: boolean }[]>`
    SELECT expires_at <= now() AS expired FROM job_schedule_leases
    WHERE job_name = ${name} AND slot_start = ${slot}`;

  return found[0]?.expired === true;
}

/** The real store behind a connection that a test can cut. */
function cuttable(harness: AuthHarness) {
  const real = harness.app.get(ScheduleLeaseStore);
  const link: { store: ScheduleLeaseStore; cut: boolean } = {
    cut: false,
    store: {
      claim: (...args) => through(() => real.claim(...args)),
      renew: (...args) => through(() => real.renew(...args)),
      finish: (...args) => through(() => real.finish(...args)),
      purgeOlderThan: (...args) => real.purgeOlderThan(...args),
    },
  };
  function through<T>(call: () => Promise<T>): Promise<T> {
    return link.cut ? Promise.reject(new Error('connection refused')) : call();
  }

  return link;
}

async function deadLetters(name: string) {
  return a.prisma.jobDeadLetter.findMany({
    where: { job: name },
    select: { attempts: true, error: true },
  });
}

/** Per-slot execution counts across replicas. */
function executionsBySlot(replicas: readonly Replica[]): Map<number, number> {
  const counts = new Map<number, number>();
  for (const r of replicas)
    for (const slot of r.executed) counts.set(slot, (counts.get(slot) ?? 0) + 1);

  return counts;
}

beforeAll(async () => {
  a = await createAuthHarness('lease-138-a');
  b = await createAuthHarness('lease-138-b');
}, 120_000);

afterAll(async () => {
  await a.prisma.jobScheduleLease.deleteMany({ where: { jobName: { startsWith: PREFIX } } });
  await a.prisma.jobDeadLetter.deleteMany({ where: { job: { startsWith: PREFIX } } });
  await b.close();
  await a.close();
});

describe('wiring', () => {
  it('binds the inline driver with a lease owner, and the two replicas have their own pools', () => {
    const queue = a.app.get<InlineJobQueue>(JOB_QUEUE);

    expect(queue.driver).toBe('inline');
    expect(queue.leaseOwner).toMatch(/^.+:\d+:[0-9a-f]{8}$/);
    expect(b.app.get<InlineJobQueue>(JOB_QUEUE).leaseOwner).not.toBe(queue.leaseOwner);
    expect(a.app.get(ScheduleLeaseStore)).not.toBe(b.app.get(ScheduleLeaseStore));
  });
});

describe('several schedulers, one execution per slot', () => {
  it('three schedulers on two connection pools firing together over 100 slots run each slot exactly once', async () => {
    const name = uniqueJob('many');
    const replicas = [
      replica(a, name, { owner: 'A' }),
      replica(b, name, { owner: 'B' }),
      replica(b, name, { owner: 'C' }),
    ];
    const SLOTS = 100;

    for (let index = 0; index < SLOTS; index += 1) await fireAll(replicas, name, slotAt(index));

    const counts = executionsBySlot(replicas);
    expect(counts.size).toBe(SLOTS);
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
    expect([...counts.keys()].sort((x, y) => x - y)).toEqual(
      Array.from({ length: SLOTS }, (_, index) => slotAt(index).getTime()),
    );
    expect(replicas.reduce((sum, r) => sum + r.started, 0)).toBe(SLOTS);

    const leases = await rows(name);
    expect(leases).toHaveLength(SLOTS);
    expect(leases.every((row) => row.finishedAt !== null)).toBe(true);
    // Each row names the replica whose handler ran that slot.
    for (const row of leases) {
      const runner = replicas.find((r) => r.executed.includes(row.slotStart.getTime()));
      expect(runner?.owner, row.slotStart.toISOString()).toBe(row.ownerInstance);
    }
  });

  it('two schedulers on real timers, 150 ms apart on the grid: no slot runs twice', async () => {
    const name = uniqueJob('timers');
    const everyMs = 150;
    const one = replica(a, name, { owner: 'T1', everyMs });
    const two = replica(b, name, { owner: 'T2', everyMs });

    await Promise.all([one.queue.start(), two.queue.start()]);
    const startedAt = Date.now();
    await until(async () => (await rows(name)).length >= 12, '12 slots', 15_000);
    await Promise.all([one.queue.stop(), two.queue.stop()]);
    const elapsedSlots = Math.floor((Date.now() - startedAt) / everyMs);

    const counts = executionsBySlot([one, two]);
    const leases = await rows(name);
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
    expect(counts.size).toBe(leases.length);
    expect(leases.length).toBeGreaterThanOrEqual(12);
    // Every claimed slot is on the 150 ms grid.
    expect(leases.every((row) => row.slotStart.getTime() % everyMs === 0)).toBe(true);
    console.log(
      `[lease138] real timers: ${String(leases.length)} slots claimed over ~${String(elapsedSlots)} elapsed intervals; ` +
        `T1 ran ${String(one.executed.length)}, T2 ran ${String(two.executed.length)}`,
    );
  }, 30_000);
});

describe('a crash, a long run, and a rolling deploy', () => {
  it('a replica that dies mid-slot: the slot is not re-run, and the next slot runs once its lease expires', async () => {
    const name = uniqueJob('crash');
    const real = a.app.get(ScheduleLeaseStore);
    let dead = false;
    // After the "crash" the process is gone: it renews and finishes nothing.
    const crashable: ScheduleLeaseStore = {
      claim: (...args) => real.claim(...args),
      renew: (...args) => (dead ? Promise.reject(new Error('process gone')) : real.renew(...args)),
      finish: (...args) =>
        dead ? Promise.reject(new Error('process gone')) : real.finish(...args),
      purgeOlderThan: (...args) => real.purgeOlderThan(...args),
    };
    const ttlMs = 400;
    const doomed = replica(a, name, {
      owner: 'DOOMED',
      ttlMs,
      renewEveryMs: 100,
      store: crashable,
    });
    const survivor = replica(b, name, { owner: 'SURVIVOR', ttlMs, renewEveryMs: 100 });

    doomed.holdNext = true;
    await doomed.queue.fireScheduled(name, slotAt(1));
    await until(() => doomed.started === 1, 'the doomed run to start');

    // The survivor's timer for the same slot: refused, the slot is taken.
    await survivor.queue.fireScheduled(name, slotAt(1));
    await survivor.queue.settle();
    expect(survivor.executed).toEqual([]);

    dead = true;
    await until(() => expired(name, slotAt(1)), 'the dead lease to expire');

    // A late timer for the crashed slot is still refused: no re-run.
    await survivor.queue.fireScheduled(name, slotAt(1));
    await survivor.queue.settle();
    expect(survivor.executed).toEqual([]);

    // The next slot runs, once.
    await fireAll([survivor], name, slotAt(2));
    expect(survivor.executed).toEqual([slotAt(2).getTime()]);

    const leases = await rows(name);
    expect(
      leases.map((row) => [row.slotStart.getTime(), row.ownerInstance, row.finishedAt === null]),
    ).toEqual([
      [slotAt(1).getTime(), 'DOOMED', true],
      [slotAt(2).getTime(), 'SURVIVOR', false],
    ]);
    expect(doomed.executed).toEqual([slotAt(1).getTime()]);

    doomed.release();
    await doomed.queue.settle();
  });

  it('a run that outlasts its interval and its TTL keeps its lease, so the next slot is skipped, not overlapped', async () => {
    const name = uniqueJob('long');
    const ttlMs = 300;
    const slow = replica(a, name, { owner: 'SLOW', ttlMs, renewEveryMs: 75 });
    const other = replica(b, name, { owner: 'OTHER', ttlMs, renewEveryMs: 75 });

    slow.holdNext = true;
    await slow.queue.fireScheduled(name, slotAt(1));
    await until(() => slow.started === 1, 'the slow run to start');

    // Three TTLs pass while it runs: only renewal keeps the lease live.
    const firstExpiry = (await rows(name))[0]?.expiresAt.getTime() ?? 0;
    await until(
      async () => ((await rows(name))[0]?.expiresAt.getTime() ?? 0) > firstExpiry + 2 * ttlMs,
      'the lease to be renewed past three TTLs',
    );

    // Slot 2 falls due on both while slot 1 still runs.
    await Promise.all([
      slow.queue.fireScheduled(name, slotAt(2)),
      other.queue.fireScheduled(name, slotAt(2)),
    ]);
    await other.queue.settle();
    expect(other.executed).toEqual([]);
    expect((await rows(name)).map((row) => row.slotStart.getTime())).toEqual([slotAt(1).getTime()]);

    slow.release();
    await slow.queue.settle();
    expect((await rows(name))[0]?.finishedAt).not.toBeNull();

    // Slot 3 runs once, on whichever replica wins.
    await fireAll([slow, other], name, slotAt(3));
    const counts = executionsBySlot([slow, other]);
    expect([...counts.entries()].sort()).toEqual([
      [slotAt(1).getTime(), 1],
      [slotAt(3).getTime(), 1],
    ]);
  });

  it('an outage longer than the TTL does not end the run when nobody else took the lease', async () => {
    const name = uniqueJob('outage');
    const link = cuttable(a);
    const only = replica(a, name, {
      owner: 'ONLY',
      ttlMs: 300,
      renewEveryMs: 75,
      store: link.store,
    });
    const other = replica(b, name, { owner: 'OTHER', ttlMs: 300, renewEveryMs: 75 });

    only.holdNext = true;
    await only.queue.fireScheduled(name, slotAt(1));
    await until(() => only.started === 1, 'the run to start');
    link.cut = true;
    await until(() => expired(name, slotAt(1)), 'the lease to expire');
    link.cut = false;
    await until(async () => !(await expired(name, slotAt(1))), 'the lease to be taken again');

    // It protects the run again: the next slot is skipped elsewhere.
    await other.queue.fireScheduled(name, slotAt(2));
    await other.queue.settle();
    expect(other.executed).toEqual([]);

    expect(only.signal?.aborted).toBe(false);
    only.release();
    await only.queue.settle();
    expect(only.executed).toEqual([slotAt(1).getTime()]);
    expect((await rows(name))[0]?.finishedAt).not.toBeNull();
    expect(await deadLetters(name)).toEqual([]);
  });

  it('a run whose lease another replica took during an outage ends once it can ask again', async () => {
    const name = uniqueJob('lost');
    const link = cuttable(a);
    const cutOff = replica(a, name, {
      owner: 'CUT_OFF',
      ttlMs: 300,
      renewEveryMs: 75,
      store: link.store,
    });
    const other = replica(b, name, { owner: 'OTHER', ttlMs: 300, renewEveryMs: 75 });

    cutOff.holdNext = true;
    await cutOff.queue.fireScheduled(name, slotAt(1));
    await until(() => cutOff.started === 1, 'the run to start');
    link.cut = true;
    await until(async () => {
      await other.queue.fireScheduled(name, slotAt(2));
      await other.queue.settle();

      return other.started === 1;
    }, 'the next slot to run elsewhere');
    // It cannot know yet: this is the overlap PRODUCTION_SETUP §3.4 describes.
    expect(cutOff.signal?.aborted).toBe(false);

    link.cut = false;
    await until(() => cutOff.signal?.aborted === true, 'the older run to end');
    // Its handler never returned, and the run is over all the same.
    await cutOff.queue.settle();

    expect(cutOff.executed).toEqual([slotAt(1).getTime()]);
    expect(other.executed).toEqual([slotAt(2).getTime()]);
    expect(await deadLetters(name)).toEqual([
      { attempts: 1, error: 'JobLeaseLostError job_lease_lost' },
    ]);
  });

  it('an expired lease can be renewed by its owner only, and only until a newer slot is claimed', async () => {
    const name = uniqueJob('expired');
    const store = a.app.get(ScheduleLeaseStore);
    const other = b.app.get(ScheduleLeaseStore);
    const expire = async () => {
      expect(await store.renew(name, slotAt(1), 'OWNER', 1)).toBe(true);
      await until(() => expired(name, slotAt(1)), 'the lease to expire');
    };

    expect(await store.claim(name, slotAt(1), 'OWNER', 30_000)).toBe(true);
    await expire();
    expect(await other.renew(name, slotAt(1), 'OTHER', 30_000)).toBe(false);
    expect(await store.renew(name, slotAt(1), 'OWNER', 30_000)).toBe(true);
    expect(await other.claim(name, slotAt(2), 'OTHER', 30_000)).toBe(false);

    await expire();
    expect(await other.claim(name, slotAt(2), 'OTHER', 30_000)).toBe(true);
    expect(await store.renew(name, slotAt(1), 'OWNER', 30_000)).toBe(false);
    // Also after the newer run has finished: its slot is the newer one for good.
    await other.finish(name, slotAt(2), 'OTHER');
    expect(await store.renew(name, slotAt(1), 'OWNER', 30_000)).toBe(false);
  });

  it('a renewal waits for a claim in progress and then sees its slot', async () => {
    const name = uniqueJob('waits');
    const store = a.app.get(ScheduleLeaseStore);
    expect(await store.claim(name, slotAt(1), 'OWNER', 1)).toBe(true);
    await until(() => expired(name, slotAt(1)), 'the lease to expire');

    let renewal: Promise<boolean> | undefined;
    let answered = false;
    // What a claim does, held open before its commit.
    await b.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`
        SELECT pg_advisory_xact_lock(hashtextextended('medora:job-schedule-lease:' || ${name}::text, 0))::text AS locked`;
      await tx.$executeRaw`
        INSERT INTO job_schedule_leases (job_name, slot_start, owner_instance, acquired_at, expires_at)
        VALUES (${name}, ${slotAt(2)}, 'OTHER', now(), now() + interval '30 seconds')`;
      renewal = store.renew(name, slotAt(1), 'OWNER', 30_000).finally(() => {
        answered = true;
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(answered).toBe(false);
    });

    expect(await renewal).toBe(false);
  });

  it('a renewal and a claim that race for an expired lease: exactly one wins, 60 times', async () => {
    const one = a.app.get(ScheduleLeaseStore);
    const two = b.app.get(ScheduleLeaseStore);
    const winners = { renewal: 0, claim: 0 };

    for (let round = 0; round < 60; round += 1) {
      const name = uniqueJob('race');
      expect(await one.claim(name, slotAt(1), 'ONE', 1)).toBe(true);
      await until(() => expired(name, slotAt(1)), 'the lease to expire');
      const renew = () => one.renew(name, slotAt(1), 'ONE', 30_000);
      const claim = () => two.claim(name, slotAt(2), 'TWO', 30_000);
      const [renewed, claimed] =
        round % 2 === 0
          ? await Promise.all([renew(), claim()])
          : (await Promise.all([claim(), renew()])).reverse();

      expect([renewed, claimed].filter(Boolean), `round ${String(round)}`).toHaveLength(1);
      winners[renewed === true ? 'renewal' : 'claim'] += 1;
    }
    console.log(
      `[lease138] race: renewal won ${String(winners.renewal)}, claim won ${String(winners.claim)}`,
    );
  });

  it('a rolling deploy: old and new overlap, the old stops, then a gap — no slot twice, none lost while either is up, missed slots skipped', async () => {
    const name = uniqueJob('rolling');
    const old = replica(a, name, { owner: 'OLD' });
    const next = replica(b, name, { owner: 'NEW' });

    // 0–9: only the old scheduler. 10–19: both (the overlap). It stops after 19.
    for (let index = 0; index < 10; index += 1) await fireAll([old], name, slotAt(index));
    for (let index = 10; index < 20; index += 1) await fireAll([old, next], name, slotAt(index));
    await old.queue.stop();
    // 20–29: only the new one.
    for (let index = 20; index < 30; index += 1) await fireAll([next], name, slotAt(index));

    const counts = executionsBySlot([old, next]);
    expect(counts.size).toBe(30);
    expect([...counts.values()].every((count) => count === 1)).toBe(true);
    expect(old.executed.every((slot) => slot < slotAt(20).getTime())).toBe(true);

    // 30–32: nobody is up (a deploy with a gap). The new one fires 33.
    await fireAll([next], name, slotAt(33));
    // A late timer for a missed slot is refused: missed slots are skipped, not caught up.
    await fireAll([next], name, slotAt(31));

    const after = executionsBySlot([old, next]);
    expect(after.size).toBe(31);
    for (const missed of [30, 31, 32]) expect(after.has(slotAt(missed).getTime())).toBe(false);
    expect(after.get(slotAt(33).getTime())).toBe(1);
    expect(await rows(name)).toHaveLength(31);
  });

  it('a claim that cannot reach the database runs nothing (fail closed)', async () => {
    const name = uniqueJob('unreachable');
    const broken: ScheduleLeaseStore = {
      claim: () => Promise.reject(new Error('connection refused')),
      renew: () => Promise.resolve(false),
      finish: () => Promise.resolve(),
      purgeOlderThan: () => Promise.resolve(0),
    };
    const lonely = replica(a, name, { owner: 'LONELY', store: broken });

    await fireAll([lonely], name, slotAt(1));

    expect(lonely.started).toBe(0);
  });

  it('a manual run takes no lease and is not refused by one', async () => {
    const name = uniqueJob('manual');
    const r = replica(a, name, { owner: 'MANUAL' });

    await r.queue.enqueue(name, 'manual');
    await r.queue.settle();

    expect(r.started).toBe(1);
    expect(await rows(name)).toHaveLength(0);
  });
});

describe('retention', () => {
  it('deletes finished or expired leases older than seven days, and never a live one', async () => {
    const name = uniqueJob('retention');
    const now = new Date();
    const old = new Date(now.getTime() - 8 * 86_400_000);
    const recent = new Date(now.getTime() - 86_400_000);

    await a.prisma.$executeRaw`
      INSERT INTO job_schedule_leases (job_name, slot_start, owner_instance, acquired_at, expires_at, finished_at) VALUES
        (${name}, ${old}, 'x', now(), now(), now()),
        (${name}, ${new Date(old.getTime() + 60_000)}, 'x', now(), now(), NULL),
        (${name}, ${new Date(old.getTime() + 120_000)}, 'x', now(), now() + interval '1 hour', NULL),
        (${name}, ${recent}, 'x', now(), now(), now())`;

    const deleted = await a.app.get(ScheduleLeaseJobs).sweep(now);

    expect(deleted).toBeGreaterThanOrEqual(2);
    expect((await rows(name)).map((row) => row.slotStart.getTime())).toEqual([
      old.getTime() + 120_000,
      recent.getTime(),
    ]);
  });
});

describe.runIf(runtimeRoleRequired())('the restricted runtime role', () => {
  it('holds exactly SELECT, INSERT, UPDATE and DELETE on job_schedule_leases', async () => {
    const role = decodeURIComponent(
      new URL(process.env[RUNTIME_URL_ENV] ?? 'postgresql://unset').username,
    );
    const privileges = await a.prisma.$queryRaw<{ p: string; held: boolean }[]>`
      SELECT p, has_table_privilege(${role}, 'public.job_schedule_leases', p) AS held
      FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS p`;

    expect(Object.fromEntries(privileges.map((row) => [row.p, row.held]))).toEqual({
      SELECT: true,
      INSERT: true,
      UPDATE: true,
      DELETE: true,
      TRUNCATE: false,
      REFERENCES: false,
      TRIGGER: false,
    });
    const rls = await a.prisma.$queryRaw<{ enabled: boolean }[]>`
      SELECT relrowsecurity AS enabled FROM pg_class WHERE oid = 'public.job_schedule_leases'::regclass`;
    // Owner decision D9 (ADR-053, migration 20261206101000_remaining_rls): the
    // table is under Row-Level Security, reachable only in the signed `system`
    // scope the store runs in (the privileges above are unchanged). FORCE is
    // not used: the owner role bypasses RLS by design (RLS_DESIGN.md).
    expect(rls[0]?.enabled).toBe(true);
    const policies = await a.prisma.$queryRaw<
      { policyname: string; permissive: string; qual: string | null }[]
    >`
      SELECT policyname, permissive, qual FROM pg_policies
       WHERE schemaname = 'public' AND tablename = 'job_schedule_leases' ORDER BY policyname`;
    expect(policies.map((p) => `${p.policyname}:${p.permissive}`)).toEqual([
      'job_schedule_leases_system:PERMISSIVE',
      'signed_tenant_context:RESTRICTIVE',
    ]);
    expect(policies[0]?.qual).toContain("'system'");
  });
});
