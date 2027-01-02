import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AttemptOutcome } from '../src/modules/notifications/repositories/domain-event.repository';
import {
  type DrainResult,
  NotificationDispatchService,
} from '../src/modules/notifications/services/notification-dispatch.service';
import { OUTBOX, type OutboxPort } from '../src/shared/outbox';

import { asJob, type AuthHarness, createAuthHarness, testEmail } from './support/auth-app';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { seedDoctor } from './support/lab-fixture';

/**
 * #270: a fan-out whose COMMIT reached the database but whose acknowledgement
 * the client never saw. The event is delivered (once); the failure record is
 * `superseded`; and the job outcome must not report it as a failed fan-out.
 *
 * The lost acknowledgement is simulated by letting the real transaction
 * commit and then throwing from `$transaction`, for this suite's event only.
 * The drain is process-wide and other suites leave events behind, so the
 * outcome is checked against the failures that run actually recorded rather
 * than by absolute counts.
 */
let harness: AuthHarness;
let dispatch: NotificationDispatchService;
let raw: NotificationDispatchService;
let outbox: OutboxPort;
let pipelineLock: DeliveryWorkerLock | undefined;

const PREFIX = 'outbox-270-ack:';
let doctorUserId = '';
let doctorRowId = '';

type WriteArgs = [unknown, unknown, { id: string }, unknown];
type Write = (...args: WriteArgs) => Promise<boolean>;
type Transaction = (work: unknown, options?: unknown) => Promise<unknown>;

beforeAll(async () => {
  pipelineLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

afterAll(async () => {
  await pipelineLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('outbox-270-ack');
  raw = harness.app.get(NotificationDispatchService);
  dispatch = asJob(raw);
  outbox = harness.app.get<OutboxPort>(OUTBOX);

  await seedDoctor(harness, 'outbox270ack-doctor');
  doctorUserId = (
    await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('outbox270ack-doctor') },
      select: { id: true },
    })
  ).id;
  doctorRowId = (
    await harness.prisma.doctor.findFirstOrThrow({ where: { userId: doctorUserId }, select: { id: true } })
  ).id;
  // Other files' backlog first (#257), so that the case below only has its own 5 s of work.
  while ((await dispatch.drain()).claimed > 0);
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;

  await harness.prisma.notification.deleteMany({ where: { recipientId: doctorUserId } });
  await harness.prisma.domainEvent.deleteMany({ where: { dedupeKey: { startsWith: PREFIX } } });
  await harness.reset();
  await harness.close();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('a fan-out whose COMMIT acknowledgement is lost (#270)', () => {
  it('delivers once, records the failure as superseded, and does not count it as failed', async () => {
    const dedupeKey = `${PREFIX}lost-ack`;
    await harness.prisma.$transaction((tx) =>
      outbox.publishWithin(tx, {
        topic: 'doctor.license_expiring',
        payload: { doctorId: doctorRowId, expiresOn: '2031-01-01' },
        dedupeKey,
      }),
    );
    const { id: eventId } = await harness.prisma.domainEvent.findUniqueOrThrow({
      where: { dedupeKey },
      select: { id: true },
    });

    const before = await harness.prisma.notification.count({ where: { recipientId: doctorUserId } });

    // Which event the transaction in flight belongs to: `write` runs inside it.
    let current: string | null = null;
    const writer = raw as unknown as { write: Write };
    const write = writer.write.bind(raw);
    vi.spyOn(writer, 'write').mockImplementation(async (...args: WriteArgs) => {
      current = args[2].id;
      return write(...args);
    });

    const prisma = (raw as unknown as { prisma: { $transaction: Transaction } }).prisma;
    const transaction = prisma.$transaction.bind(prisma);
    let lost = false;
    vi.spyOn(prisma, '$transaction').mockImplementation(async (work: unknown, options?: unknown) => {
      current = null;
      const result = await transaction(work, options);
      if (current === eventId && !lost) {
        lost = true;
        throw new Error('Connection terminated unexpectedly (simulated lost COMMIT acknowledgement)');
      }
      return result;
    });

    const events = raw as unknown as {
      events: { recordAttemptFailure: (id: string, ...rest: unknown[]) => Promise<AttemptOutcome> };
    };
    const record = events.events.recordAttemptFailure.bind(events.events);
    const outcomes = new Map<string, AttemptOutcome>();
    vi.spyOn(events.events, 'recordAttemptFailure').mockImplementation(async (id: string, ...rest: unknown[]) => {
      const outcome = await record(id, ...rest);
      outcomes.set(id, outcome);
      return outcome;
    });

    let run: DrainResult | undefined;
    for (let round = 0; round < 60 && !lost; round += 1) {
      outcomes.clear();
      run = await dispatch.drain();
    }
    expect(lost).toBe(true);

    expect(outcomes.get(eventId)).toBe('superseded');
    expect(run).toBeDefined();
    // Every failure recorded in that run, other suites' events included, is
    // counted unless it was superseded.
    const recorded = [...outcomes.values()];
    expect(run!.failed).toBe(recorded.filter((outcome) => outcome !== 'superseded').length);
    expect(run!.retried).toBe(recorded.filter((outcome) => outcome === 'retry').length);

    const row = await harness.prisma.domainEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: { status: true, attempts: true },
    });
    expect(row).toEqual({ status: 'delivered', attempts: 1 });
    expect(await harness.prisma.notification.count({ where: { recipientId: doctorUserId } })).toBe(before + 1);

    // A later run does not fan it out again.
    vi.restoreAllMocks();
    await dispatch.drain();
    expect(await harness.prisma.notification.count({ where: { recipientId: doctorUserId } })).toBe(before + 1);
  });
});
