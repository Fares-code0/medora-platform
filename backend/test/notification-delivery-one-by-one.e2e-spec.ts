import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  DELIVERY_LEASE_SECONDS,
  DELIVERY_MAX_ATTEMPTS,
  NotificationDeliveryService,
} from '../src/modules/notifications/services/notification-delivery.service';
import { InMemoryDeadLetterStore, JobMetricsService, JobRunner, type RunnableJob } from '../src/shared/jobs';
import { MAILER, type Mailer, type MailMessage, type MailResult } from '../src/shared/mail';

import {
  type AuthHarness,
  asJob,
  createAuthHarness,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';

/**
 * An attempt is spent only on an email that was actually tried.
 *
 * The worker used to claim up to 50 emails at once, and each claim spends one
 * of five attempts. With a slow relay the job reached its time limit after a
 * few sends, and every other email lost an attempt as well: after five such
 * runs they were `failed` without one try.
 *
 * The runs go through the real `JobRunner`, with times scaled down. The relay
 * is a stand-in for `trySend`; `notification-delivery.e2e-spec.ts` covers the
 * wire. Every email carries its own subject, which is how sends are counted.
 */
const EMAILS = 8;
const SEND_MS = 250;
const JOB_TIMEOUT_MS = 1_500;
const CLAIM_WINDOW_MS = 600;
const FAIL: MailResult = { ok: false, error: 'relay-down' };

let harness: AuthHarness;
let service: NotificationDeliveryService;
let mailer: Mailer;
let workerLock: DeliveryWorkerLock | undefined;
let userId = '';
/** Subjects in the order they reached the relay. */
let sends: string[] = [];

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const triesOf = (title: string) => sends.filter((subject) => subject === title).length;

function relay(answer: (message: MailMessage) => Promise<MailResult>): void {
  vi.spyOn(mailer, 'trySend').mockImplementation((message) => {
    sends.push(message.subject);
    return answer(message);
  });
}

async function seedEmail(
  title: string,
  data: { order?: number; error?: string; priority?: 'NORMAL' | 'CRITICAL' } = {},
): Promise<void> {
  await harness.prisma.db.notification.create({
    data: {
      recipientId: userId,
      title,
      body: 'Order LAB-9',
      category: 'SYSTEM',
      kind: 'UPDATE',
      sender: 'Medora',
      priority: data.priority ?? 'NORMAL',
      deliveries: {
        create: {
          channel: 'EMAIL',
          status: 'pending',
          error: data.error ?? null,
          // Older than anything another spec queues, so these come first.
          createdAt: new Date(Date.UTC(2000, 0, 1, 0, data.order ?? 0)),
        },
      },
    },
  });
}

const titles = Array.from({ length: EMAILS }, (_, index) => `One by one ${String(index)}`);
async function seedAll(): Promise<void> {
  for (const [order, title] of titles.entries()) await seedEmail(title, { order });
}

async function rows() {
  const found = await harness.prisma.db.notificationDelivery.findMany({
    where: { notification: { recipientId: userId } },
    orderBy: { createdAt: 'asc' },
    select: { status: true, attempts: true, error: true, notification: { select: { title: true } } },
  });
  return found.map(({ notification, ...row }) => ({ ...row, title: notification.title }));
}

/** Lets every backoff and every lease run out. */
async function later(): Promise<void> {
  await harness.prisma.db.notificationDelivery.updateMany({
    where: { notification: { recipientId: userId }, status: { in: ['pending', 'sending'] }, attempts: { gt: 0 } },
    data: { lastAttemptAt: new Date(Date.now() - (DELIVERY_LEASE_SECONDS + 3_600) * 1_000) },
  });
}

/** One scheduled run, as the job kernel makes it. Resolves to `ok` or the error's code. */
function runJob(timeoutMs = JOB_TIMEOUT_MS): Promise<string> {
  const job = {
    name: 'test.delivery-run',
    timeoutMs,
    handler: async ({ signal }: { signal?: AbortSignal }) => ({
      ...(await service.run(EMAILS, signal, CLAIM_WINDOW_MS)),
    }),
  } as unknown as RunnableJob;
  return new JobRunner(new JobMetricsService(), new InMemoryDeadLetterStore())
    .attempt(job, { attempt: 1, trigger: 'schedule', correlationId: 'one-by-one', now: new Date() })
    .then(
      () => 'ok',
      (error: unknown) => String((error as { code?: unknown }).code),
    );
}

beforeAll(async () => {
  workerLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

beforeAll(async () => {
  harness = await createAuthHarness('notify-delivery-one-by-one');
  service = harness.app.get(NotificationDeliveryService);
  mailer = harness.app.get<Mailer>(MAILER);

  const email = testEmail('delivery-one-by-one');
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  userId = (await harness.prisma.db.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;
}, 60_000);

afterAll(async () => {
  try {
    if (harness === undefined) return;
    await harness.prisma.db.notification.deleteMany({ where: { recipientId: userId } });
    await harness.reset();
    await harness.close();
  } finally {
    await workerLock?.release();
  }
});

beforeEach(async () => {
  sends = [];
  await harness.prisma.db.notification.deleteMany({ where: { recipientId: userId } });
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('a relay too slow for the whole queue', () => {
  it('stops in time, and leaves the emails it did not reach untouched', async () => {
    await seedAll();
    relay(async () => {
      await pause(SEND_MS);
      return FAIL;
    });

    // All eight would take 2 s. The run ends before the limit, so it records every outcome.
    await expect(runJob()).resolves.toBe('ok');

    const after = await rows();
    const reached = after.filter((row) => row.attempts > 0);
    expect(reached.length).toBeGreaterThan(0);
    expect(reached.length).toBeLessThan(EMAILS);
    for (const row of after) {
      expect(row).toMatchObject({ status: 'pending', attempts: triesOf(row.title) });
    }
  });

  it('gives every email its five tries before it is failed', async () => {
    await seedAll();
    relay(async () => {
      await pause(SEND_MS);
      return FAIL;
    });

    for (let run = 0; run < 60; run += 1) {
      await runJob();
      if ((await rows()).every((row) => row.status === 'failed')) break;
      await later();
    }

    for (const row of await rows()) {
      expect(row).toMatchObject({ status: 'failed', attempts: DELIVERY_MAX_ATTEMPTS, error: 'relay-down' });
      expect(triesOf(row.title), row.title).toBe(DELIVERY_MAX_ATTEMPTS);
    }
  }, 60_000);

  it('says so when it gives an email up, and louder for a critical notice', async () => {
    await seedEmail('Routine', { order: 0 });
    await seedEmail('Urgent', { order: 1, priority: 'CRITICAL' });
    const { logger } = service as unknown as { logger: Record<'error' | 'warn', (...line: unknown[]) => void> };
    const error = vi.spyOn(logger, 'error');
    const warn = vi.spyOn(logger, 'warn');
    const alerts = (spy: typeof error) =>
      spy.mock.calls.map(([line]) => line as { alert?: string; deliveryId?: string }).filter((line) => line.alert !== undefined);
    relay(() => Promise.resolve(FAIL));

    for (let attempt = 1; attempt <= DELIVERY_MAX_ATTEMPTS; attempt += 1) {
      expect([...alerts(error), ...alerts(warn)], `before attempt ${String(attempt)}`).toEqual([]);
      const result = await asJob(service).run();
      expect(result).toMatchObject(attempt < DELIVERY_MAX_ATTEMPTS ? { failed: 0, retried: 2 } : { failed: 2, retried: 0 });
      await later();
    }

    const idOf = async (title: string) =>
      (await harness.prisma.db.notificationDelivery.findFirstOrThrow({
        where: { notification: { recipientId: userId, title } },
        select: { id: true },
      })).id;
    expect(alerts(error)).toEqual([
      { deliveryId: await idOf('Urgent'), critical: true, alert: 'notification-email-critical-given-up' },
    ]);
    expect(alerts(warn)).toEqual([{ deliveryId: await idOf('Routine'), critical: false, alert: 'notification-email-given-up' }]);
    // The critical one is on the audit trail as well, which outlives the log.
    for (const [title, filed] of [['Urgent', 1], ['Routine', 0]] as const) {
      const entries = await harness.prisma.db.auditEvent.findMany({
        where: { eventType: 'notification.critical_email_given_up', target: `notification_delivery:${await idOf(title)}` },
        select: { payload: true },
      });
      expect(entries.map(({ payload }) => (payload as { recipientUserId: string }).recipientUserId)).toEqual(filed === 1 ? [userId] : []);
    }
  });

  it('sends every email once, on its first attempt, over several runs', async () => {
    await seedAll();
    relay(async () => {
      await pause(SEND_MS);
      return { ok: true };
    });

    let runs = 0;
    while (runs < 20 && (await rows()).some((row) => row.status !== 'sent')) {
      await runJob();
      await later();
      runs += 1;
    }

    expect(runs).toBeGreaterThan(1);
    for (const row of await rows()) {
      expect(row).toMatchObject({ status: 'sent', attempts: 1 });
      expect(triesOf(row.title), row.title).toBe(1);
    }
  }, 60_000);
});

describe('a run that does not end by itself', () => {
  it('cut off by the job timeout, it spends an attempt on the email in hand only', async () => {
    await seedAll();
    let answer: (result: MailResult) => void = () => undefined;
    relay(() => new Promise((resolve) => (answer = resolve)));

    await expect(runJob(300)).resolves.toBe('job_timeout');
    // The abandoned handler wakes up; it must not take another email.
    answer(FAIL);
    await pause(200);

    const [first, ...rest] = await rows();
    expect(first).toMatchObject({ title: titles[0], attempts: 1 });
    expect(rest.every((row) => row.status === 'pending' && row.attempts === 0)).toBe(true);
    expect(sends).toEqual([titles[0]]);
  });

  it('killed after the claim, its email is sent again after the lease, the others at once', async () => {
    await seedAll();
    relay(() => Promise.reject(new Error('process gone')));
    await runJob();
    expect((await rows()).map((row) => [row.status, row.attempts])).toEqual([
      ['sending', 1],
      ...titles.slice(1).map(() => ['pending', 0]),
    ]);

    vi.restoreAllMocks();
    relay(() => Promise.resolve({ ok: true }));
    await runJob();
    expect((await rows()).map((row) => row.status)).toEqual(['sending', ...titles.slice(1).map(() => 'sent')]);

    await later();
    await runJob();
    expect((await rows())[0]).toMatchObject({ status: 'sent', attempts: 2 });
  });
});

describe('the order and the owner of each email', () => {
  it('two workers share the queue and never send one email twice', async () => {
    await seedAll();
    let inFlight = 0;
    let most = 0;
    relay(async () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      // The first send is held until the other worker sends too; two workers
      // that only take turns would otherwise prove nothing.
      for (let wait = 0; most < 2 && wait < 250; wait += 1) await pause(20);
      inFlight -= 1;
      return { ok: true };
    });

    const job = asJob(service);
    const [a, b] = await Promise.all([job.run(EMAILS), job.run(EMAILS)]);

    // Both were sending at the same time, so the count below means something.
    expect(most).toBe(2);
    expect(Math.min(a.claimed, b.claimed)).toBeGreaterThan(0);
    for (const title of titles) expect(triesOf(title), title).toBe(1);
    expect((await rows()).every((row) => row.status === 'sent' && row.attempts === 1)).toBe(true);
  });

  it('sends the oldest first, and a critical one raised during the run next', async () => {
    await seedAll();
    relay(async () => {
      if (sends.length === 2) await seedEmail('Raised meanwhile', { order: 60, priority: 'CRITICAL' });
      return { ok: true };
    });

    await asJob(service).run(4);

    expect(sends).toEqual([titles[0], titles[1], 'Raised meanwhile', titles[2]]);
  });

  it('tries an email once per run, although its backoff ends during the run', async () => {
    await seedAll();
    relay(async () => {
      await later();
      return FAIL;
    });

    await asJob(service).run(EMAILS);

    expect(sends).toEqual(titles);
    expect((await rows()).every((row) => row.attempts === 1)).toBe(true);
  });
});

describe('an account closed while its email waited for the end of quiet hours', () => {
  it('has it skipped without an attempt', async () => {
    await seedEmail(titles[0]!, { error: 'quiet-hours' });
    relay(() => Promise.resolve({ ok: true }));
    await harness.prisma.db.user.update({ where: { id: userId }, data: { status: 'INACTIVE' } });
    try {
      await runJob();
    } finally {
      await harness.prisma.db.user.update({ where: { id: userId }, data: { status: 'ACTIVE' } });
    }

    expect(sends).toEqual([]);
    expect(await rows()).toMatchObject([{ status: 'skipped', error: 'account-inactive', attempts: 0 }]);
  });
});

describe('an ordinary email of a closed account', () => {
  async function runWhile(data: { status?: 'INACTIVE' | 'SUSPENDED' | 'LOCKED'; deletedAt?: Date }) {
    await harness.prisma.db.user.update({ where: { id: userId }, data });
    try {
      await runJob();
    } finally {
      await harness.prisma.user.update({ where: { id: userId }, data: { status: 'ACTIVE', deletedAt: null } });
    }
  }

  it.each([
    ['deactivated', { status: 'INACTIVE' as const }],
    ['suspended', { status: 'SUSPENDED' as const }],
    ['deleted', { deletedAt: new Date() }],
  ])('is not sent when the account is %s', async (_, data) => {
    await seedEmail(titles[0]!);
    relay(() => Promise.resolve({ ok: true }));
    await runWhile(data);

    expect(sends).toEqual([]);
    expect(await rows()).toMatchObject([{ status: 'skipped', error: 'account-inactive' }]);
  });

  it('is not sent on a retry either', async () => {
    await seedEmail(titles[0]!);
    relay(() => Promise.resolve(FAIL));
    await runJob();
    expect(await rows()).toMatchObject([{ status: 'pending', attempts: 1 }]);
    await harness.prisma.db.notificationDelivery.updateMany({
      where: { notification: { recipientId: userId } },
      data: { lastAttemptAt: new Date(Date.now() - 3_600_000) },
    });
    await runWhile({ status: 'INACTIVE' });

    expect(sends).toHaveLength(1);
    expect(await rows()).toMatchObject([{ status: 'skipped', error: 'account-inactive' }]);
  });

  it('is still sent to a locked account, which belongs to its person', async () => {
    await seedEmail(titles[0]!);
    relay(() => Promise.resolve({ ok: true }));
    await runWhile({ status: 'LOCKED' });

    expect(sends).toEqual([titles[0]]);
    expect(await rows()).toMatchObject([{ status: 'sent' }]);
  });
});
