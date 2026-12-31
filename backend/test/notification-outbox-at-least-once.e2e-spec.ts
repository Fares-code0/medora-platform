import { readFileSync } from 'node:fs';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  OUTBOX_EXHAUSTED_ERROR,
  OUTBOX_MAX_ATTEMPTS,
} from '../src/modules/notifications/repositories/domain-event.repository';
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
import { destroyLabFixtures, orderTest, post, seedDoctor, seedPatient, toProcessing } from './support/lab-fixture';

/**
 * The notification outbox is at-least-once, and one event still becomes
 * one notification per recipient (#270).
 *
 * Every case runs the real drain against the database. Failures are
 * injected by wrapping the dispatcher's per-recipient `write` — the step
 * that inserts a notification inside the event's transaction — so a
 * "crash" happens *after* some rows were written, exactly where the old
 * at-most-once claim lost the event.
 *
 * Assertions are scoped to this suite's own events and recipients: the
 * drain is process-wide and other suites leave pending events behind (see
 * `notification-fanout.e2e-spec.ts`'s header for the same reasoning).
 */
let harness: AuthHarness;
/** Called the way the job runner calls it (system scope). */
let dispatch: NotificationDispatchService;
/** The instance itself, whose private steps the failure injection wraps. */
let raw: NotificationDispatchService;
let outbox: OutboxPort;
let pipelineLock: DeliveryWorkerLock | undefined;

const charts: string[] = [];
const PREFIX = 'outbox-270:';

let doctorToken = '';
/** The ordering doctor's account, and `doctors.id` (a payload's `doctorId`). */
let doctorUserId = '';
let doctorRowId = '';
/** A second account, linked as the patient's — the event's second recipient. */
let patientUserId = '';
let patientPublicId = '';

type WriteArgs = [unknown, unknown, { id: string }, unknown];
type Write = (...args: WriteArgs) => Promise<boolean>;

/** Wraps the private per-recipient write; `inject` may throw or delay. */
function injectIntoWrite(inject: (eventId: string, call: number) => Promise<void> | void): void {
  const target = raw as unknown as { write: Write };
  const original = target.write.bind(raw);
  const calls = new Map<string, number>();
  vi.spyOn(target, 'write').mockImplementation(async (...args: WriteArgs) => {
    const eventId = args[2].id;
    const call = (calls.get(eventId) ?? 0) + 1;
    calls.set(eventId, call);
    const written = await original(...args);
    await inject(eventId, call);
    return written;
  });
}

async function publish(topic: string, payload: Record<string, string>, key: string): Promise<string> {
  const dedupeKey = `${PREFIX}${key}`;
  await harness.prisma.$transaction((tx) => outbox.publishWithin(tx, { topic, payload, dedupeKey }));
  const row = await harness.prisma.domainEvent.findUniqueOrThrow({ where: { dedupeKey }, select: { id: true } });

  return row.id;
}

function eventRow(id: string) {
  return harness.prisma.domainEvent.findUniqueOrThrow({
    where: { id },
    select: { status: true, attempts: true, lastError: true, deliveredAt: true },
  });
}

/** The stored wait before the event's next attempt (#335) is over. */
async function endWait(id: string): Promise<void> {
  await harness.prisma.domainEvent.updateMany({ where: { id }, data: { nextAttemptAt: null } });
}

/**
 * Drains until `done` holds for this suite's event. A run attempts an event
 * at most once and puts retried events behind fresh ones, so under a
 * backlog from other suites one run may not reach it. The stored wait of
 * this one event is ended before each run, as if the minute had passed.
 */
async function drainUntil(
  id: string,
  done: (row: Awaited<ReturnType<typeof eventRow>>) => boolean,
): Promise<DrainResult[]> {
  const results: DrainResult[] = [];
  for (let round = 0; round < 60; round += 1) {
    await endWait(id);
    results.push(await dispatch.drain());
    if (done(await eventRow(id))) return results;
  }
  throw new Error(`event ${id} did not reach the expected state`);
}

function countFor(userId: string, where: Record<string, unknown> = {}) {
  return harness.prisma.notification.count({ where: { recipientId: userId, ...where } });
}

/** A critical potassium on a fresh order; returns the event and the order's row id. */
async function criticalLabEvent(): Promise<{ eventId: string; labOrderId: string }> {
  const order = await orderTest(harness, doctorToken, patientPublicId);
  await toProcessing(harness, doctorToken, order.id);
  const response = await post(harness, doctorToken, `/${order.id}/results`, {
    results: [
      { analyte: 'Sodium', value: '140' },
      { analyte: 'Potassium', value: '7.2' },
      { analyte: 'Chloride', value: '102' },
      { analyte: 'Glucose', value: '88' },
      { analyte: 'Creatinine', value: '0.9' },
      { analyte: 'BUN', value: '14' },
    ],
  });
  expect(response.status).toBe(200);

  const event = await harness.prisma.domainEvent.findFirstOrThrow({
    where: { topic: 'lab_result.critical', payload: { path: ['labOrderId'], equals: order.id } },
    select: { id: true },
  });
  const row = await harness.prisma.labOrder.findUniqueOrThrow({
    where: { publicId: order.id },
    select: { id: true },
  });

  return { eventId: event.id, labOrderId: row.id };
}

beforeAll(async () => {
  pipelineLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

afterAll(async () => {
  await pipelineLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('outbox-270');
  raw = harness.app.get(NotificationDispatchService);
  dispatch = asJob(raw);
  outbox = harness.app.get<OutboxPort>(OUTBOX);

  doctorToken = await seedDoctor(harness, 'outbox270-doctor');
  await seedDoctor(harness, 'outbox270-patient-account');
  const patient = await seedPatient(harness, doctorToken);
  patientPublicId = patient.id;
  charts.push(patient.id);

  doctorUserId = (
    await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('outbox270-doctor') },
      select: { id: true },
    })
  ).id;
  doctorRowId = (
    await harness.prisma.doctor.findFirstOrThrow({ where: { userId: doctorUserId }, select: { id: true } })
  ).id;
  patientUserId = (
    await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('outbox270-patient-account') },
      select: { id: true },
    })
  ).id;
  // ADR-030's account link, so the `patient` audience resolves to a second,
  // distinct account (the fan-out spec links the same way).
  await harness.prisma.patient.update({ where: { publicId: patientPublicId }, data: { userId: patientUserId } });
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;

  await harness.prisma.notification.deleteMany({ where: { recipientId: { in: [doctorUserId, patientUserId] } } });
  await harness.prisma.domainEvent.deleteMany({ where: { dedupeKey: { startsWith: PREFIX } } });
  await harness.prisma.patient.updateMany({ where: { publicId: patientPublicId }, data: { userId: null } });
  await destroyLabFixtures(harness, charts);
  await harness.reset();
  await harness.close();
});

beforeEach(async () => {
  // Other files' backlog first, as `patient-lab-notifications` does (#257): it
  // can be hundreds of events, more than one case can process in its own 5 s.
  while ((await dispatch.drain()).claimed > 0);
  await harness.prisma.notification.deleteMany({ where: { recipientId: { in: [doctorUserId, patientUserId] } } });
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

/** `appointment.reassigned` addresses the patient's account and the doctor: two recipients. */
function twoRecipientEvent(key: string): Promise<string> {
  return publish('appointment.reassigned', { patientId: patientPublicId, doctorId: doctorRowId }, key);
}

describe('a fan-out that dies part-way is retried and delivered exactly once per recipient', () => {
  it('rolls back the rows already written, keeps the event pending, and delivers it on a later run', async () => {
    const eventId = await twoRecipientEvent('crash-mid-fan-out');

    // The first recipient's notification is inserted, then the process
    // "dies" before the second — the old claim had already marked the event
    // delivered at this point, so it was lost.
    injectIntoWrite((id, call) => {
      if (id === eventId && call === 1) {
        throw new Error(`simulated crash while notifying about ${patientPublicId} (ops@outbox270.test)`);
      }
    });
    await drainUntil(eventId, (row) => row.attempts >= 1);

    const failedOnce = await eventRow(eventId);
    expect(failedOnce.status).toBe('pending');
    expect(failedOnce.attempts).toBe(1);
    expect(failedOnce.deliveredAt).toBeNull();
    // Nothing of the half-done fan-out survived.
    expect(await countFor(doctorUserId)).toBe(0);
    expect(await countFor(patientUserId)).toBe(0);
    // #55: the stored error is masked.
    expect(failedOnce.lastError).toMatch(/^simulated crash/);
    expect(failedOnce.lastError).not.toContain(patientPublicId);
    expect(failedOnce.lastError).not.toContain('ops@outbox270.test');

    vi.restoreAllMocks();
    await drainUntil(eventId, (row) => row.status !== 'pending');

    const delivered = await eventRow(eventId);
    expect(delivered.status).toBe('delivered');
    expect(delivered.attempts).toBe(2);
    expect(delivered.deliveredAt).not.toBeNull();
    expect(await countFor(doctorUserId, { title: 'Appointment reassigned' })).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);

    // A further run does not re-deliver it.
    await dispatch.drain();
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
  });

  it('spends the attempt even when the process dies before recording the failure', async () => {
    const eventId = await twoRecipientEvent('crash-before-record');
    const events = raw as unknown as { events: { recordAttemptFailure: () => Promise<never> } };

    injectIntoWrite((id) => {
      if (id === eventId) throw new Error('simulated crash');
    });
    // A crash *after* the rollback, before the outcome is written: nothing
    // reaches the row except the attempt the claim already committed.
    vi.spyOn(events.events, 'recordAttemptFailure').mockRejectedValue(new Error('process exited'));

    let thrown: unknown;
    for (let round = 0; round < 60 && (await eventRow(eventId)).attempts < 1; round += 1) {
      await dispatch.drain().catch((error: unknown) => {
        thrown = error;
      });
    }
    expect(thrown).toBeInstanceOf(Error);

    const row = await eventRow(eventId);
    expect(row).toMatchObject({ status: 'pending', attempts: 1, lastError: null });
    expect(await countFor(doctorUserId)).toBe(0);
    expect(await countFor(patientUserId)).toBe(0);

    // The restarted process delivers it, once.
    vi.restoreAllMocks();
    await drainUntil(eventId, (current) => current.status !== 'pending');
    expect(await eventRow(eventId)).toMatchObject({ status: 'delivered', attempts: 2 });
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
  });

  it('survives the loss of the database connection inside the fan-out', async () => {
    const eventId = await twoRecipientEvent('connection-lost');
    const target = raw as unknown as { write: Write };
    const original = target.write.bind(raw);
    let lost = 0;
    // A real loss, not a thrown error: the first row is written, then the
    // server ends the session the transaction runs on.
    vi.spyOn(target, 'write').mockImplementation(async (...args: WriteArgs) => {
      const written = await original(...args);
      if (args[2].id === eventId && lost === 0) {
        lost += 1;
        await (args[0] as { $executeRaw: (sql: TemplateStringsArray) => Promise<number> })
          .$executeRaw`SELECT pg_terminate_backend(pg_backend_pid())`;
      }
      return written;
    });
    await drainUntil(eventId, (row) => row.attempts >= 1);

    expect(lost).toBe(1);
    expect(await eventRow(eventId)).toMatchObject({ status: 'pending', attempts: 1, deliveredAt: null });
    expect(await countFor(doctorUserId)).toBe(0);
    expect(await countFor(patientUserId)).toBe(0);

    await drainUntil(eventId, (row) => row.status !== 'pending');
    expect(await eventRow(eventId)).toMatchObject({ status: 'delivered', attempts: 2 });
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
  });

  it('dead-letters an event whose attempts all ended in a crash, without a further attempt', async () => {
    const eventId = await twoRecipientEvent('exhausted-by-crashes');
    // Every allowed attempt was claimed and none recorded an outcome.
    await harness.prisma.domainEvent.update({ where: { id: eventId }, data: { attempts: OUTBOX_MAX_ATTEMPTS } });
    const write = vi.spyOn(raw as unknown as { write: Write }, 'write');

    const results = await drainUntil(eventId, (row) => row.status !== 'pending');

    expect(await eventRow(eventId)).toMatchObject({
      status: 'failed',
      attempts: OUTBOX_MAX_ATTEMPTS,
      lastError: OUTBOX_EXHAUSTED_ERROR,
      deliveredAt: null,
    });
    expect(write.mock.calls.filter((call) => call[2].id === eventId)).toHaveLength(0);
    expect(results.reduce((sum, result) => sum + result.deadLettered, 0)).toBeGreaterThanOrEqual(1);
    expect(await countFor(doctorUserId)).toBe(0);
  });
});

describe('a dead letter that an operator puts back', () => {
  it('is delivered once by the statement of the runbook', async () => {
    const eventId = await twoRecipientEvent('runbook-requeue');
    await harness.prisma.domainEvent.update({ where: { id: eventId }, data: { attempts: OUTBOX_MAX_ATTEMPTS } });
    await drainUntil(eventId, (row) => row.status !== 'pending');
    expect((await eventRow(eventId)).status).toBe('failed');
    // A last attempt leaves its stored wait behind; the statement has to end it.
    await harness.prisma.domainEvent.update({
      where: { id: eventId },
      data: { nextAttemptAt: new Date(Date.now() + 3_600_000) },
    });

    // The document's own words, so the two cannot drift apart.
    const runbook = readFileSync('docs/NOTIFICATION_OUTBOX.md', 'utf8');
    const statement = /^UPDATE domain_events SET status = 'pending'[^;]*;/m.exec(runbook)?.[0] ?? '';
    expect(statement).toMatch(/'<[^>]*>'/);
    const requeue = statement.replace(/'<[^>]*>'/, `'${eventId}'`);
    expect(await harness.prisma.$executeRawUnsafe(requeue)).toBe(1);
    expect(await eventRow(eventId)).toMatchObject({ status: 'pending', attempts: 0, lastError: null });

    // `endWait` is not used: the statement itself must make the event due.
    for (let round = 0; round < 10 && (await eventRow(eventId)).status === 'pending'; round += 1) {
      await dispatch.drain();
    }
    expect(await eventRow(eventId)).toMatchObject({ status: 'delivered', attempts: 1 });
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
    // Used twice by mistake, it changes nothing: the row is no longer `failed`.
    expect(await harness.prisma.$executeRawUnsafe(requeue)).toBe(0);
  });
});

describe('a critical lab result (lab_result.critical)', () => {
  it('is retried after a transient failure and then delivered once, pinned and critical', async () => {
    const { eventId, labOrderId } = await criticalLabEvent();

    injectIntoWrite((id, call) => {
      if (id === eventId && call === 1) throw new Error('could not obtain lock on row (transient)');
    });
    await drainUntil(eventId, (row) => row.attempts >= 1);

    expect(await eventRow(eventId)).toMatchObject({ status: 'pending', attempts: 1 });
    expect(await countFor(doctorUserId, { labOrderId })).toBe(0);

    vi.restoreAllMocks();
    await drainUntil(eventId, (row) => row.status !== 'pending');

    expect((await eventRow(eventId)).status).toBe('delivered');
    const alerts = await harness.prisma.notification.findMany({
      where: { recipientId: doctorUserId, labOrderId },
      select: { priority: true, pinned: true, title: true },
    });
    expect(alerts).toEqual([{ priority: 'CRITICAL', pinned: true, title: 'Critical lab result released' }]);
  });

  it('is dead-lettered after the maximum attempts of a permanent failure, masked and reported as critical', async () => {
    const { eventId, labOrderId } = await criticalLabEvent();
    injectIntoWrite((id) => {
      if (id === eventId) {
        throw new Error(`Failing row contains (${patientPublicId}, Layla Morsi, +20 100 777 1234) ops@outbox270.test`);
      }
    });
    const logged = vi.spyOn((raw as unknown as { logger: { error: (...a: unknown[]) => void } }).logger, 'error');

    const results = await drainUntil(eventId, (row) => row.status !== 'pending');

    const row = await eventRow(eventId);
    expect(row.status).toBe('failed');
    expect(row.attempts).toBe(OUTBOX_MAX_ATTEMPTS);
    expect(row.deliveredAt).toBeNull();
    expect(row.lastError).not.toContain(patientPublicId);
    expect(row.lastError).not.toContain('Layla Morsi');
    expect(row.lastError).not.toContain('777 1234');
    expect(row.lastError).not.toContain('ops@outbox270.test');
    expect(await countFor(doctorUserId, { labOrderId })).toBe(0);

    expect(results.reduce((sum, result) => sum + result.criticalDeadLettered, 0)).toBeGreaterThanOrEqual(1);
    const line = logged.mock.calls.find(
      (call) => (call[0] as { eventId?: string }).eventId === eventId,
    );
    expect(line?.[0]).toMatchObject({
      topic: 'lab_result.critical',
      critical: true,
      attempts: OUTBOX_MAX_ATTEMPTS,
      alert: 'notification-outbox-critical-dead-letter',
    });
    // The log line names the event, never its payload or the error text.
    expect(JSON.stringify(line)).not.toContain(patientPublicId);
    expect(JSON.stringify(line)).not.toMatch(/LAB-/);
  });
});

describe('concurrent drains (multi-replica)', () => {
  it('produce one notification per (event, recipient)', async () => {
    const ids = [
      await twoRecipientEvent('concurrent-1'),
      await twoRecipientEvent('concurrent-2'),
      await twoRecipientEvent('concurrent-3'),
    ];
    const { eventId: labEvent, labOrderId } = await criticalLabEvent();

    // Each fan-out holds its transaction open a little, so the other drains
    // meet locked rows rather than finished ones.
    injectIntoWrite(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    await Promise.all([dispatch.drain(), dispatch.drain(), dispatch.drain(), dispatch.drain()]);
    for (const id of [...ids, labEvent]) await drainUntil(id, (row) => row.status !== 'pending');

    for (const id of [...ids, labEvent]) expect((await eventRow(id)).status).toBe('delivered');
    expect(await countFor(doctorUserId, { title: 'Appointment reassigned' })).toBe(3);
    expect(await countFor(patientUserId, { title: 'Appointment reassigned' })).toBe(3);
    expect(await countFor(doctorUserId, { labOrderId })).toBe(1);
  });

  it('let one drain win a contended event while the others skip it', async () => {
    const eventId = await twoRecipientEvent('contended');
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered: () => void = () => undefined;
    const inside = new Promise<void>((resolve) => {
      entered = resolve;
    });
    injectIntoWrite(async (id, call) => {
      if (id === eventId && call === 1) {
        entered();
        await held;
      }
    });

    // The first drain locks the event and stops inside its fan-out.
    const first = dispatch.drain();
    await inside;
    // Two more drains run to completion meanwhile: the row is locked, so
    // they skip it instead of writing it a second time.
    await Promise.all([dispatch.drain(), dispatch.drain()]);
    expect((await eventRow(eventId)).status).toBe('pending');
    release();
    await first;

    expect((await eventRow(eventId)).status).toBe('delivered');
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
  });
});

describe('one notification per (event, recipient), held by the database (#335)', () => {
  it('notifies nobody again when a delivered event is put back to pending', async () => {
    const eventId = await twoRecipientEvent('requeued-delivered');
    await drainUntil(eventId, (row) => row.status !== 'pending');
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
    const deliveries = () =>
      harness.prisma.notificationDelivery.count({ where: { notification: { sourceEventId: eventId } } });
    const before = await deliveries();

    await harness.prisma.domainEvent.update({
      where: { id: eventId },
      data: { status: 'pending', attempts: 0, deliveredAt: null },
    });
    await drainUntil(eventId, (row) => row.status !== 'pending');

    expect((await eventRow(eventId)).status).toBe('delivered');
    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
    expect(await deliveries()).toBe(before);
  });

  it('notifies only the recipient who is still missing', async () => {
    const eventId = await twoRecipientEvent('requeued-half');
    await drainUntil(eventId, (row) => row.status !== 'pending');
    await harness.prisma.notification.deleteMany({ where: { sourceEventId: eventId, recipientId: patientUserId } });

    await harness.prisma.domainEvent.update({
      where: { id: eventId },
      data: { status: 'pending', attempts: 0, deliveredAt: null },
    });
    await drainUntil(eventId, (row) => row.status !== 'pending');

    expect(await countFor(doctorUserId)).toBe(1);
    expect(await countFor(patientUserId)).toBe(1);
  });

  it('refuses a second row for the same event and recipient, written by anyone', async () => {
    const eventId = await twoRecipientEvent('duplicate-write');
    const row = {
      recipientId: doctorUserId,
      sourceEventId: eventId,
      title: 'Duplicate',
      body: 'Duplicate',
      category: 'SYSTEM',
      kind: 'UPDATE',
      sender: 'Medora',
    } as const;
    await harness.prisma.notification.create({ data: row });
    await expect(harness.prisma.notification.create({ data: row })).rejects.toMatchObject({ code: 'P2002' });
    // Rows that name no event are outside the rule.
    await harness.prisma.notification.create({ data: { ...row, sourceEventId: null } });
    await harness.prisma.notification.create({ data: { ...row, sourceEventId: null } });
  });

  it('keeps the notification when its event is deleted, and lets nobody move it to another event', async () => {
    const eventId = await twoRecipientEvent('event-deleted');
    await drainUntil(eventId, (row) => row.status !== 'pending');
    const other = await twoRecipientEvent('event-other');
    await expect(
      harness.prisma.notification.updateMany({
        where: { sourceEventId: eventId, recipientId: doctorUserId },
        data: { sourceEventId: other },
      }),
    ).rejects.toThrow();

    await harness.prisma.domainEvent.delete({ where: { id: eventId } });
    await harness.prisma.domainEvent.delete({ where: { id: other } });
    expect(await countFor(doctorUserId, { title: 'Appointment reassigned', sourceEventId: null })).toBe(1);
  });
});

describe('the wait before the next attempt is stored (#335)', () => {
  it('does not claim an event before its next attempt is due', async () => {
    const eventId = await twoRecipientEvent('not-due');
    await harness.prisma.domainEvent.update({
      where: { id: eventId },
      data: { nextAttemptAt: new Date(Date.now() + 3_600_000) },
    });
    for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
    expect(await eventRow(eventId)).toMatchObject({ status: 'pending', attempts: 0 });

    await drainUntil(eventId, (row) => row.status !== 'pending');
    expect((await eventRow(eventId)).status).toBe('delivered');
  });

  it('spends one attempt, not two, when a second run starts right after a failed one', async () => {
    const eventId = await twoRecipientEvent('second-run');
    injectIntoWrite((id) => {
      if (id === eventId) throw new Error('transient');
    });
    await drainUntil(eventId, (row) => row.attempts >= 1);
    await dispatch.drain();
    expect(await eventRow(eventId)).toMatchObject({ status: 'pending', attempts: 1 });

    const { nextAttemptAt } = await harness.prisma.domainEvent.findUniqueOrThrow({
      where: { id: eventId },
      select: { nextAttemptAt: true },
    });
    expect(nextAttemptAt!.getTime() - Date.now()).toBeGreaterThan(0);
    // Below the one-minute interval of the job, so the spacing stays the job's.
    expect(nextAttemptAt!.getTime() - Date.now()).toBeLessThan(60_000);
  });
});
