import { randomUUID } from 'node:crypto';

import { Queue } from 'bullmq';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  DEFAULT_RETRY,
  DeadLetterStore,
  everyMinutes,
  InMemoryDeadLetterStore,
  JOB_QUEUE,
  JobMetricsService,
  JobRegistry,
  JobRunner,
} from '../src/shared/jobs';
import { BullmqJobQueue } from '../src/shared/jobs/bullmq-job-queue';
import { cleanupAdmins, makeHospital, seedAdminToken } from './support/hospital-admin-fixture';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * Queue and broker health on the jobs view (#137, criterion 5).
 *
 * Two applications over the same database, each with the BullMQ driver
 * bound: one pointed at a port nothing listens on (the broker is down), one
 * at the suite's real Redis under a queue name of its own. `JOBS_ENABLED`
 * stays off in both, so neither starts a worker: the probe must work on a
 * request-serving replica that never called `start()`.
 */
const JOBS = '/api/v1/administration/jobs';
const REDIS_URL = process.env['REDIS_URL'] ?? 'redis://localhost:6379';
const QUEUE = `medora-jobs-e2e-health-${randomUUID().slice(0, 8)}`;

/** The driver knows one job of the application's, so a run of it gets as far as the queue. */
const registry = new JobRegistry();
registry.register({
  name: 'files.orphan-sweep',
  summary: 'a sweep',
  schedule: everyMinutes(5),
  retry: DEFAULT_RETRY,
  timeoutMs: 5_000,
  handler: () => Promise.resolve({}),
});

const bullmq = (redisUrl: string) =>
  new BullmqJobQueue(
    registry,
    new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore()),
    redisUrl,
    { startWaitMs: 300, stopWaitMs: 300 },
    QUEUE,
  );

let down: AuthHarness;
let up: AuthHarness;
let inspector: Queue;
let adminToken = '';
let doctorToken = '';

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

interface QueueSection {
  driver: string;
  status: string;
  reasons: string[];
  broker: { reachable: boolean; latencyMs: number | null } | null;
  counts: Record<string, number> | null;
  workers: number | null;
  oldestWaitingAgeMs: number | null;
  checkedAt: string;
}

interface View {
  driver: string;
  processLocal: boolean;
  deadLettersDurable: boolean;
  queue: QueueSection;
  jobs: unknown[];
}

beforeAll(async () => {
  down = await createAuthHarness('jobs-queue-down-137', {
    overrides: [{ token: JOB_QUEUE, value: bullmq('redis://127.0.0.1:6390') }],
  });
  up = await createAuthHarness('jobs-queue-up-137', {
    overrides: [{ token: JOB_QUEUE, value: bullmq(REDIS_URL) }],
  });
  inspector = new Queue(QUEUE, { connection: { url: REDIS_URL } });

  adminToken = (await seedAdminToken(down, 'queue-admin', { platform: true })).token;

  const email = testEmail('queue-doctor');
  await request(down.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(down.prisma, email);
  doctorToken = dataOf<{ accessToken: string }>(
    await request(down.server)
      .post('/api/v1/auth/login')
      .send({ email, password: 'Medora123!', rememberMe: false }),
  ).accessToken;
}, 120_000);

afterAll(async () => {
  await inspector?.obliterate({ force: true }).catch(() => undefined);
  await inspector?.close();
  if (down !== undefined) {
    await cleanupAdmins(down);
    await down.reset();
  }
  await up?.close();
  await down?.close();
});

describe('GET /administration/jobs — queue health (#137)', () => {
  it('answers 200 with an infrastructure `unavailable` when the broker is down, and the rest of the view intact', async () => {
    const started = Date.now();
    const response = await request(down.server).get(JOBS).set(as(adminToken));

    expect(response.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(5_000);

    const view = dataOf<View>(response);
    expect(view.queue).toMatchObject({
      driver: 'bullmq',
      status: 'unavailable',
      reasons: ['broker_unreachable'],
      broker: { reachable: false, latencyMs: null },
      counts: null,
      workers: null,
    });
    expect(Number.isNaN(Date.parse(view.queue.checkedAt))).toBe(false);
    // Additive: the existing fields are still there and still true.
    expect(view.driver).toBe('bullmq');
    expect(view.processLocal).toBe(true);
    expect(view.deadLettersDurable).toBe(true);
    expect(view.jobs.length).toBeGreaterThan(0);

    // The dead letters are PostgreSQL's, not the broker's: still served.
    expect(
      (await request(down.server).get(`${JOBS}/dead-letters`).set(as(adminToken))).status,
    ).toBe(200);
  });

  it('reports real BullMQ counts when the broker answers', async () => {
    await inspector.add('test.waiting', {});
    await inspector.add('test.delayed', {}, { delay: 3_600_000 });

    const view = dataOf<View>(await request(up.server).get(JOBS).set(as(adminToken)));

    expect(view.queue.broker?.reachable).toBe(true);
    expect(view.queue.counts).toEqual({
      waiting: 1,
      active: 0,
      delayed: 1,
      failed: 0,
      completed: 0,
    });
    expect(view.queue.workers).toBe(0);
    expect(view.queue.oldestWaitingAgeMs).toBeGreaterThanOrEqual(0);
    // Reachable, but no worker consumes this queue.
    expect(view.queue.status).toBe('degraded');
    expect(view.queue.reasons).toEqual(['no_workers']);
  });

  it('keeps the view admin-only: a doctor and a Hospital Admin get 403, anonymous 401', async () => {
    const hospitalId = await makeHospital(down, 'Queue Health Hospital');
    const hospitalAdmin = await seedAdminToken(down, 'queue-hospital-admin', { hospitalId });

    try {
      expect((await request(down.server).get(JOBS).set(as(doctorToken))).status).toBe(403);
      expect((await request(down.server).get(JOBS).set(as(hospitalAdmin.token))).status).toBe(403);
      expect((await request(down.server).get(JOBS)).status).toBe(401);
    } finally {
      await down.prisma.hospitalRoleAssignment.deleteMany({
        where: { userId: hospitalAdmin.userId },
      });
      await down.prisma.hospital.delete({ where: { id: hospitalId } }).catch(() => undefined);
    }
  });
});

describe('running a job the queue cannot take (#138)', () => {
  beforeAll(async () => {
    await down.app.get<BullmqJobQueue>(JOB_QUEUE).start();
  });

  // `JOBS_ENABLED=false` with the BullMQ driver, and a started queue whose Redis is down.
  const cases = [
    { state: 'was never started', harness: () => up },
    { state: 'has lost its broker', harness: () => down },
  ];

  it.each(cases)('refuses a manual run with 503 when the queue $state', async ({ harness }) => {
    const response = await request(harness().server)
      .post(`${JOBS}/files.orphan-sweep/run`)
      .set(as(adminToken));

    expect(response.status).toBe(503);
    expect(response.body).toMatchObject({ code: 'service_unavailable' });
  }, 10_000);

  it.each(cases)('refuses a replay and leaves it replayable when the queue $state', async ({ harness }) => {
    const { app, prisma, server } = harness();
    const store = app.get(DeadLetterStore);
    const { id } = await store.record({
      job: 'files.orphan-sweep',
      failedAt: new Date(),
      attempts: 3,
      error: new Error('planted'),
      correlationId: 'c-e2e-no-queue',
      trigger: 'schedule',
    });

    try {
      const response = await request(server)
        .post(`${JOBS}/dead-letters/${id}/replay`)
        .set(as(adminToken));

      expect(response.status).toBe(503);
      expect(response.body).toMatchObject({ code: 'service_unavailable' });
      expect(await store.find(id)).toMatchObject({ replayedAt: null, replayedBy: null });
    } finally {
      await prisma.jobDeadLetter.deleteMany({ where: { id } });
    }
  }, 10_000);
});
