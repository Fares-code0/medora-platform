import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';

import {
  type AuthHarness,
  asJob,
  createAuthHarness,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import {
  destroyLabFixtures,
  orderTest,
  post,
  seedDoctor,
  seedPatient,
  toProcessing,
} from './support/lab-fixture';

/**
 * ADR-050 — the patient-facing test-status notification.
 *
 * What matters, and what this file proves:
 *
 * · a linked patient is told that a test completed — and only that;
 * · a CRITICAL completion and a NORMAL one produce notifications that are
 *   indistinguishable to the patient (title, category, priority, kind,
 *   pinned), so the notification cannot disclose a critical result before
 *   any release policy exists (ADR-031 is open);
 * · no value reaches the patient's notification row;
 * · an unlinked record notifies nobody, and the doctor's own alerting is
 *   unchanged (a critical result still pages the orderer, once).
 */
let harness: AuthHarness;
let dispatch: NotificationDispatchService;
let lock: DeliveryWorkerLock | undefined;

/**
 * Drains until a pass claims nothing. One `drain()` takes the oldest 100
 * pending events, and other files publish (and never drain) appointment
 * events in parallel, so under a full run this file's event can sit behind
 * more than one batch of older rows (#257). This file holds the
 * delivery-worker lock, so no other spec is draining meanwhile; the bound
 * only guards against a producer that never stops.
 */
// The outbox is every test file's: in a parallel run their events are drained first.
vi.setConfig({ testTimeout: 60_000 });

async function drainAll(): Promise<void> {
  for (let round = 0; round < 50; round += 1) {
    if ((await dispatch.drain()).claimed === 0) return;
  }
}

const REGISTER = '/api/v1/auth/register';
const charts: string[] = [];

let doctorToken = '';
let doctorUserId = '';
let patientUserId = '';
let linkedPatient = '';
let unlinkedPatient = '';

function panel(potassium: string): { analyte: string; value: string }[] {
  return Object.entries({
    Sodium: '140',
    Potassium: potassium,
    Chloride: '102',
    Glucose: '88',
    Creatinine: '0.9',
    BUN: '14',
  }).map(([analyte, value]) => ({ analyte, value }));
}

/** Returns the order's reference (`LAB-…`). */
async function complete(patientId: string, potassium: string): Promise<string> {
  const order = await orderTest(harness, doctorToken, patientId);
  await toProcessing(harness, doctorToken, order.id);
  const response = await post(harness, doctorToken, `/${order.id}/results`, {
    results: panel(potassium),
  });
  expect(response.status).toBe(200);
  // The completion event is published on the transition, not on entry.
  const completed = await post(harness, doctorToken, `/${order.id}/transition`, {
    to: 'completed',
  });
  expect(completed.status).toBe(200);
  return order.id;
}

function forUser(userId: string) {
  return harness.prisma.db.notification.findMany({
    where: { recipientId: userId },
    orderBy: { createdAt: 'asc' },
  });
}

async function clearOwnEvents(): Promise<void> {
  // Only this suite's topics, so other files asserting on the outbox
  // keep their rows (#461).
  await harness.prisma.domainEvent.deleteMany({
    where: {
      topic: { in: ['lab_order.completed', 'lab_order.critical_released', 'lab_result.critical'] },
    },
  });
}

beforeAll(async () => {
  lock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

beforeAll(async () => {
  harness = await createAuthHarness('patient-lab-notify');
  dispatch = asJob(harness.app.get(NotificationDispatchService));

  doctorToken = await seedDoctor(harness, 'lab-notify-doctor');
  const doctor = await harness.prisma.db.user.findUniqueOrThrow({
    where: { email: testEmail('lab-notify-doctor') },
    select: { id: true },
  });
  doctorUserId = doctor.id;

  const linked = await seedPatient(harness, doctorToken);
  const unlinked = await seedPatient(harness, doctorToken);
  linkedPatient = linked.id;
  unlinkedPatient = unlinked.id;
  charts.push(linked.id, unlinked.id);

  const email = testEmail('lab-notify-patient');
  await request(harness.server)
    .post(REGISTER)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  const account = await harness.prisma.db.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });
  patientUserId = account.id;

  // Test-only link (ADR-048 links through staff in production).
  await harness.prisma.db.patient.update({
    where: { publicId: linkedPatient },
    data: { userId: patientUserId },
  });
}, 120_000);

beforeEach(async () => {
  // Other files' backlog first (#257): between this file's cases they publish
  // hundreds of events that nobody else drains, and each case's drainAll()
  // would otherwise process them all inside its own 5 s budget (it timed out
  // under a full runtime-role run). Draining them here leaves each case only
  // its own event and what arrives during it; the hook's bound is the backlog.
  await drainAll();
  await harness.prisma.db.notification.deleteMany({
    where: { recipientId: { in: [patientUserId, doctorUserId] } },
  });
  await clearOwnEvents();
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  await clearOwnEvents();
  await harness.prisma.db.patient.updateMany({
    where: { publicId: linkedPatient },
    data: { userId: null },
  });
  await destroyLabFixtures(harness, charts);
  await harness.reset();
  await harness.close();
  await lock?.release();
});

describe('ADR-050 — a linked patient is told a test completed, and nothing more', () => {
  it('notifies the patient of a normal completion with a lock-screen-safe title and no values', async () => {
    const reference = await complete(linkedPatient, '4.2');
    await drainAll();

    const mine = await forUser(patientUserId);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({
      title: 'Update about your test',
      category: 'LABORATORY',
      priority: 'NORMAL',
      kind: 'UPDATE',
      pinned: false,
    });
    expect(mine[0]?.labOrderId).not.toBeNull();
    // The whole text, so nothing else can be in it. Looking for the values in
    // it instead failed on an order numbered LAB-100140, sodium being 140 (#469).
    expect(mine[0]?.body).toBe(`Order ${reference}`);
  });

  it('makes a critical completion indistinguishable from a normal one', async () => {
    const normal = await complete(linkedPatient, '4.2');
    const critical = await complete(linkedPatient, '7.2');
    await drainAll();

    const mine = await forUser(patientUserId);
    expect(mine).toHaveLength(2);

    const shape = (n: (typeof mine)[number]) => ({
      title: n.title,
      category: n.category,
      priority: n.priority,
      kind: n.kind,
      pinned: n.pinned,
    });
    expect(shape(mine[0]!)).toEqual(shape(mine[1]!));
    expect(new Set(mine.map((n) => n.body))).toEqual(new Set([`Order ${normal}`, `Order ${critical}`]));
  });

  it('still pages the treating doctor once for a critical value', async () => {
    await complete(linkedPatient, '7.2');
    await drainAll();

    const doctors = await forUser(doctorUserId);
    expect(doctors).toHaveLength(1);
    expect(doctors[0]).toMatchObject({ title: 'Critical lab result released' });
  });

  it('notifies nobody for an unlinked record', async () => {
    await complete(unlinkedPatient, '4.2');
    await drainAll();

    expect(await forUser(patientUserId)).toHaveLength(0);
    expect(await forUser(doctorUserId)).toHaveLength(0);
  });
});
