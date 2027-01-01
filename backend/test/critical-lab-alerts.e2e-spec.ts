import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DomainEventRepository } from '../src/modules/notifications/repositories/domain-event.repository';
import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { runAsSystem } from '../src/shared/database';
import { JobRegistry } from '../src/shared/jobs';
import { OUTBOX, type OutboxPort } from '../src/shared/outbox';
import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { makeHospital, seedAdminToken } from './support/hospital-admin-fixture';
import { destroyLabFixtures, orderTest, post as postLab, seedPatient, toProcessing } from './support/lab-fixture';
import { recordPublishedKeys } from './support/own-outbox-events';

/**
 * ADR-065 — a critical laboratory result reaches whoever treats the patient
 * now, at the hospital that owns the order, and nobody anywhere else.
 *
 * Results are entered over HTTP, staff leave over HTTP, and the events run
 * through the real jobs. The file runs as the owner, whom Row-Level Security
 * does not bind, and as the restricted runtime role.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const API = '/api/v1';
const PASSWORD = 'Medora123!';
const TOPIC = 'lab_result.critical';
const RERAISE = 'notifications.critical-lab-reraise';
/** Fixed for the whole run, so that midnight does not make it the next day. */
const TODAY = new Date();
const TOMORROW = new Date(TODAY.getTime() + 86_400_000);

interface Session {
  readonly token: string;
  readonly userId: string;
  readonly email: string;
}
interface Doctor extends Session {
  readonly doctorId: string;
}

let lock: DeliveryWorkerLock | undefined;
let harness: AuthHarness;
let dispatch: NotificationDispatchService;
let delivery: NotificationDeliveryService;
let ownKeys: ReadonlySet<string> = new Set();
let A = '';
let B = '';
/** The hospital of the cases that need one without an administrator. */
let C = '';
/** That of the case with two administrators. */
let D = '';
let adminA: Session;
let adminB: Session;
let platform: Session;
const patients: string[] = [];
const orders = new Set<string>();
let sequence = 0;

const as = (session: { readonly token: string }) => ({ Authorization: `Bearer ${session.token}` });
const get = (session: Session, path: string, query: Record<string, string> = {}) =>
  request(harness.server).get(`${API}${path}`).query(query).set(as(session));
const post = (session: Session, path: string, body: object = {}) =>
  request(harness.server).post(`${API}${path}`).set(as(session)).set('Idempotency-Key', randomUUID()).send(body);

async function read<T>(call: request.Test): Promise<T> {
  const response = await call;
  expect(response.status, `${call.method} ${call.url}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
  return dataOf<T>(response);
}

async function signIn(email: string): Promise<Session> {
  const { accessToken } = await read<{ accessToken: string }>(
    request(harness.server).post(`${API}/auth/login`).send({ email, password: PASSWORD, rememberMe: false }),
  );
  const { id } = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { token: accessToken, userId: id, email };
}

async function doctorAt(hospitalId: string): Promise<Doctor> {
  sequence += 1;
  const email = testEmail(`doctor-${String(sequence)}`);
  await read(request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email })));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  return { ...(await signIn(email)), doctorId };
}

/** `doctor` treats the patient too, at the hospital where they work. */
async function treats(doctor: Doctor, patientPublicId: string): Promise<void> {
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, endedAt: null },
    select: { id: true, hospitalId: true },
  });
  const { id: patientId } = await harness.prisma.patient.findUniqueOrThrow({
    where: { publicId: patientPublicId },
    select: { id: true },
  });
  await harness.prisma.patientDoctorAssignment.create({
    data: {
      patientId,
      doctorId: doctor.doctorId,
      hospitalId: employment.hospitalId,
      hospitalMedicalRecordId: await recordPatientAt(harness.prisma, patientId, employment.hospitalId),
      doctorEmploymentId: employment.id,
    },
  });
}

async function patientOf(doctor: Doctor, ...colleagues: Doctor[]): Promise<string> {
  const { id } = await seedPatient(harness, doctor.token);
  patients.push(id);
  for (const colleague of colleagues) await treats(colleague, id);
  return id;
}

/** Ordered by `orderer`; the critical value is entered by `by`. Returns the order's reference. */
async function criticalResult(patient: string, orderer: Doctor, by: Doctor = orderer): Promise<string> {
  const { id } = await orderTest(harness, orderer.token, patient);
  orders.add(id);
  await toProcessing(harness, orderer.token, id);
  await entered(by, id);
  return id;
}

async function entered(by: Doctor, order: string, potassium = '7.2'): Promise<void> {
  const values = { Sodium: '140', Potassium: potassium, Chloride: '102', Glucose: '88', Creatinine: '0.9', BUN: '14' };
  const response = await postLab(harness, by.token, `/${order}/results`, {
    results: Object.entries(values).map(([analyte, value]) => ({ analyte, value })),
  });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

async function leaves(doctor: Doctor, hospitalId: string): Promise<void> {
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, hospitalId, endedAt: null },
    select: { id: true },
  });
  await read(post(platform, `/hospitals/${hospitalId}/doctor-employments/${employment.id}/end`, { reason: 'Contract ended' }));
}

const movesToB = (doctor: Doctor) =>
  read(post(platform, `/doctors/${doctor.doctorId}/transfer`, { toHospitalId: B, reason: 'Moves to hospital B' }));

/** Every notice about the order: who has it and what it says, in the order they were made. */
async function alerts(order: string) {
  return harness.prisma.notification.findMany({
    where: { labOrder: { is: { publicId: order } } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, recipientId: true, title: true, body: true, priority: true, pinned: true, hospitalId: true,
    },
  });
}
const told = async (order: string) => (await alerts(order)).map(({ recipientId }) => recipientId).sort();
const ids = (...people: Session[]) => people.map(({ userId }) => userId).sort();

async function eventsOf(order: string) {
  return harness.prisma.domainEvent.findMany({
    where: { topic: TOPIC, payload: { path: ['labOrderId'], equals: order } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, status: true, attempts: true, payload: true },
  });
}

async function audited(order: string) {
  return harness.prisma.auditEvent.findMany({
    where: { eventType: 'lab_result.critical_alert_sent', target: `lab_order:${order}` },
    orderBy: { occurredAt: 'asc' },
    select: { actorId: true, hospitalId: true, payload: true },
  });
}

/** The job as the scheduler runs it. */
async function reraise(now = TODAY): Promise<void> {
  const job = harness.app.get(JobRegistry).findRunnable(RERAISE);
  expect(job, `${RERAISE} is registered`).not.toBeNull();
  await runAsSystem(async () => await job!.handler({ now, attempt: 1, trigger: 'schedule', correlationId: randomUUID() }));
}

/** Drains until the order has no waiting event: each run tries one once. Returns the alarms raised. */
async function drainAll(order: string): Promise<number> {
  let alarms = 0;
  for (let run = 0; run < 8; run += 1) {
    await harness.prisma.domainEvent.updateMany({
      where: { dedupeKey: { in: [...ownKeys] }, status: 'pending' },
      data: { nextAttemptAt: null },
    });
    alarms += (await dispatch.drain()).criticalDeadLettered;
    if ((await eventsOf(order)).every(({ status }) => status !== 'pending')) break;
  }
  return alarms;
}

/** As if everything about the order had happened that many hours earlier. */
async function longAgo(order: string, hours: number): Promise<void> {
  await harness.prisma.$executeRaw`
    UPDATE lab_results SET resulted_at = resulted_at - make_interval(hours => ${hours}::int)
     WHERE lab_order_id = (SELECT id FROM lab_orders WHERE public_id = ${order})`;
  await harness.prisma.$executeRaw`
    UPDATE notifications SET created_at = created_at - make_interval(hours => ${hours}::int)
     WHERE lab_order_id = (SELECT id FROM lab_orders WHERE public_id = ${order})`;
}

/** The fan-out of this order's events fails, as with a database error, until the returned function runs. */
function failing(): () => void {
  const spy = vi.spyOn(harness.app.get(DomainEventRepository), 'markDelivered').mockRejectedValue(new Error('broken'));
  return () => spy.mockRestore();
}
const reviewedNow = (order: string, by: Session) =>
  harness.prisma.labOrder.update({ where: { publicId: order }, data: { reviewedAt: new Date(), reviewedBy: by.userId } });

beforeAll(async () => {
  lock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

beforeAll(async () => {
  harness = await createAuthHarness('critlab');
  dispatch = asJob(harness.app.get(NotificationDispatchService));
  delivery = asJob(harness.app.get(NotificationDeliveryService));

  // One outbox and one set of orders for the whole run: this file raises,
  // claims and deletes its own events only (#461).
  const outbox = harness.app.get<OutboxPort>(OUTBOX);
  const publish = outbox.publishWithin.bind(outbox);
  outbox.publishWithin = (tx, message) =>
    message.topic === TOPIC && !orders.has(String(message.payload['labOrderId']))
      ? Promise.resolve()
      : publish(tx, message);
  ownKeys = recordPublishedKeys(outbox);
  const events = harness.app.get(DomainEventRepository);
  const claimNext = events.claimNext.bind(events);
  vi.spyOn(events, 'claimNext').mockImplementation(async (exclude, ...rest) => {
    const foreign = await harness.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM domain_events
       WHERE status = 'pending' AND (dedupe_key = ANY(${[...ownKeys]}::text[])) IS NOT TRUE`;
    return claimNext([...exclude, ...foreign.map(({ id }) => id)], ...rest);
  });

  A = await makeHospital(harness, 'Critical A');
  B = await makeHospital(harness, 'Critical B');
  C = await makeHospital(harness, 'Critical C');
  adminA = await seedAdminToken(harness, 'admin-a', { hospitalId: A });
  adminB = await seedAdminToken(harness, 'admin-b', { hospitalId: B });
  platform = await seedAdminToken(harness, 'platform', { platform: true });
});

/** Every case has its own doctors and patient, so nothing of one is due in the next. */
beforeEach(async () => {
  await harness.prisma.labOrder.updateMany({
    where: { publicId: { in: [...orders] } },
    data: { hasCriticalResult: false },
  });
  await harness.prisma.domainEvent.deleteMany({ where: { dedupeKey: { in: [...ownKeys] } } });
});

afterAll(async () => {
  try {
    if (harness === undefined) return;
    const { prisma } = harness;
    await prisma.domainEvent.deleteMany({ where: { dedupeKey: { in: [...ownKeys] } } });
    await prisma.notification.deleteMany({ where: { labOrder: { is: { publicId: { in: [...orders] } } } } });
    await destroyLabFixtures(harness, patients);
    const hospitals = [A, B, C, D].filter((id) => id !== '');
    await prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
    await prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
    await harness.reset();
    await harness.close();
  } finally {
    await lock?.release();
  }
});

describe('a critical result goes to the doctors who treat the patient now', () => {
  it('tells every treating doctor of the order’s hospital, and nobody at another one', async () => {
    const [orderer, colleague, elsewhere] = [await doctorAt(A), await doctorAt(A), await doctorAt(B)];
    const bystander = await doctorAt(A);
    const patient = await patientOf(orderer, colleague, elsewhere);
    const order = await criticalResult(patient, orderer);
    await drainAll(order);

    const sent = await alerts(order);
    expect(sent.map(({ recipientId }) => recipientId).sort()).toEqual(ids(orderer, colleague));
    for (const alert of sent) {
      expect(alert).toMatchObject({ title: 'Critical lab result released', priority: 'CRITICAL', pinned: true, hospitalId: A });
      expect(alert.body).toContain(order);
      expect(alert.body).not.toContain('7.2');
    }
    for (const session of [elsewhere, bystander, adminA, adminB, platform]) {
      expect((await get(session, '/notifications', { pageSize: '100' })).text).not.toContain(order);
    }
  });

  it('does not depend on the ordering doctor, who has left, and records who that was', async () => {
    const [orderer, colleague] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(orderer, colleague);
    const { id: order } = await orderTest(harness, orderer.token, patient);
    orders.add(order);
    await toProcessing(harness, orderer.token, order);
    await leaves(orderer, A);
    await entered(colleague, order);
    await drainAll(order);

    expect(await told(order)).toEqual(ids(colleague));
    // The order and the ledger both still say who ordered it.
    expect(await harness.prisma.labOrder.findUniqueOrThrow({ where: { publicId: order }, select: { orderedBy: true } }))
      .toEqual({ orderedBy: orderer.doctorId });
    expect(await audited(order)).toEqual([
      {
        actorId: null,
        hospitalId: A,
        payload: expect.objectContaining({
          orderingDoctorId: orderer.doctorId,
          orderingDoctorUserId: orderer.userId,
          orderingDoctorTold: false,
          recipients: colleague.userId,
          escalated: false,
        }) as unknown,
      },
    ]);
  });

  it('does not follow the ordering doctor to another hospital, even when they treat the patient there', async () => {
    const [orderer, colleague] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(orderer, colleague);
    const order = await criticalResult(patient, orderer);
    await movesToB(orderer);
    await treats(orderer, patient); // the care at A ended with the transfer, or this is refused
    await drainAll(order);

    expect(await told(order)).toEqual(ids(colleague));
    const now = await signIn(orderer.email);
    for (const path of ['/notifications', '/dashboard/doctor/critical-alerts', '/dashboard/doctor/action-queue']) {
      expect((await get(now, path)).text, path).not.toContain(order);
    }
    expect((await get(now, `/lab-orders/${order}`)).status).toBe(404);
  });

  it('passes over a doctor who may not open the order today', async () => {
    const [orderer, suspended, revoked, unverified] = [await doctorAt(A), await doctorAt(A), await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(orderer, suspended, revoked, unverified);
    const order = await criticalResult(patient, orderer);
    await harness.prisma.user.update({ where: { id: suspended.userId }, data: { status: 'SUSPENDED' } });
    await harness.prisma.doctor.update({ where: { id: unverified.doctorId }, data: { verificationStatus: 'PENDING' } });
    await harness.prisma.patientDoctorAssignment.updateMany({
      where: { doctorId: revoked.doctorId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await drainAll(order);

    expect(await told(order)).toEqual(ids(orderer));
  });

  it('shows the result to a treating doctor who did not order it, in the banner and its count', async () => {
    const [orderer, colleague, elsewhere] = [await doctorAt(A), await doctorAt(A), await doctorAt(B)];
    const patient = await patientOf(orderer, colleague, elsewhere);
    const order = await criticalResult(patient, orderer);

    const banner = (session: Session) =>
      read<{ alerts: unknown[]; totalItems: number }>(get(session, '/dashboard/doctor/critical-alerts'));
    for (const session of [orderer, colleague]) {
      const shown = await banner(session);
      expect(JSON.stringify(shown.alerts)).toContain(order);
      expect(shown.totalItems).toBe(1);
    }
    expect(await banner(elsewhere)).toMatchObject({ alerts: [], totalItems: 0 });
  });
});

describe('when no treating doctor is available', () => {
  it('tells the administrators of that hospital only, without anything clinical', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor, await doctorAt(B));
    const order = await criticalResult(patient, doctor);
    await leaves(doctor, A);
    await drainAll(order);

    const sent = await alerts(order);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      recipientId: adminA.userId,
      title: 'Critical lab result needs a doctor',
      priority: 'CRITICAL',
      pinned: true,
      hospitalId: A,
    });
    expect(sent[0]!.body).toContain(order);
    expect(sent[0]!.body).not.toMatch(/Potassium|7\.2|Morsi/);
    expect((await get(adminA, '/notifications')).text).toContain(order);
    expect((await audited(order))[0]?.payload).toMatchObject({
      orderingDoctorId: doctor.doctorId,
      orderingDoctorTold: false,
      recipients: adminA.userId,
      escalated: true,
    });
  });

  it('tells a doctor on vacation, and the administrators as well', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await harness.prisma.doctor.update({ where: { id: doctor.doctorId }, data: { practiceStatus: 'VACATION' } });
    await drainAll(order);
    expect(await told(order)).toEqual(ids(doctor, adminA));
  });

  it('is never recorded as delivered to nobody, and arrives as soon as there is somebody', async () => {
    const doctor = await doctorAt(C);
    const patient = await patientOf(doctor, await doctorAt(B));
    const order = await criticalResult(patient, doctor);
    await leaves(doctor, C);

    await dispatch.drain();
    expect(await eventsOf(order)).toMatchObject([{ status: 'pending', attempts: 1 }]);
    // The critical dead letter: the event is kept, and the alarm is raised.
    expect(await drainAll(order)).toBe(1);
    expect(await eventsOf(order)).toMatchObject([{ status: 'failed' }]);
    expect(await told(order)).toEqual([]);

    // It is raised again once a day while there is nobody …
    await reraise();
    await reraise();
    expect(await eventsOf(order)).toHaveLength(2);
    await drainAll(order);
    await reraise();
    expect((await eventsOf(order)).map(({ status }) => status)).toEqual(['failed', 'failed']);
    await reraise(TOMORROW);
    expect(await eventsOf(order)).toHaveLength(3);
    await drainAll(order);

    // … and at once when a doctor takes over.
    const successor = await doctorAt(C);
    await treats(successor, patient);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(successor));
  });

  it('raises the alarm too when the only doctor is away and there is no administrator', async () => {
    const doctor = await doctorAt(C);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await harness.prisma.doctor.update({ where: { id: doctor.doctorId }, data: { practiceStatus: 'VACATION' } });
    expect(await drainAll(order)).toBe(0);
    expect(await told(order)).toEqual(ids(doctor));
    expect((await audited(order))[0]?.payload).toMatchObject({ doctorAvailable: false, escalated: false });

    await reraise();
    expect(await drainAll(order)).toBe(1);
    await reraise();
    expect(await drainAll(order), 'once a day').toBe(0);
    expect(await told(order)).toEqual(ids(doctor));
  });

  it('tells a doctor who comes back from vacation, and the administrators again when they go away again', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    const practice = async (practiceStatus: 'ACTIVE' | 'VACATION') => {
      await harness.prisma.doctor.update({ where: { id: doctor.doctorId }, data: { practiceStatus } });
      await reraise();
      await drainAll(order);
      return told(order);
    };
    expect(await practice('VACATION')).toEqual(ids(doctor, adminA));
    expect(await practice('ACTIVE')).toEqual(ids(doctor, adminA, doctor));
    expect(await practice('ACTIVE'), 'once').toEqual(ids(doctor, adminA, doctor));
    expect(await practice('VACATION')).toEqual(ids(doctor, adminA, doctor, adminA));
    expect(await practice('VACATION'), 'once').toEqual(ids(doctor, adminA, doctor, adminA));
  });

  it('asks a new administrator, and not the one who was asked already', async () => {
    D = await makeHospital(harness, 'Critical D');
    const first = await seedAdminToken(harness, 'admin-d1', { hospitalId: D });
    const doctor = await doctorAt(D);
    const order = await criticalResult(await patientOf(doctor), doctor);
    await leaves(doctor, D);
    await drainAll(order);
    const second = await seedAdminToken(harness, 'admin-d2', { hospitalId: D });
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(first, second));
  });

  it('asks the administrators again the next day, until it is reviewed', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await leaves(doctor, A);
    await drainAll(order);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA));

    await longAgo(order, 25);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA, adminA));

    await longAgo(order, 25);
    await reviewedNow(order, adminA);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA, adminA));
  });
});

describe('while a critical result stays unreviewed', () => {
  it('is raised again for the others when the doctor who was told leaves', async () => {
    const [orderer, successor] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(orderer);
    const order = await criticalResult(patient, orderer);
    await drainAll(order);
    expect(await told(order)).toEqual(ids(orderer));
    await reraise();
    expect(await eventsOf(order), 'nothing to do yet').toHaveLength(1);

    await movesToB(orderer);
    await reraise();
    await drainAll(order);
    expect(await told(order), 'no doctor yet').toEqual(ids(orderer, adminA));

    await treats(successor, patient);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(orderer, adminA, successor));

    // Everybody has it: nobody is told twice.
    await reraise();
    await reraise(TOMORROW);
    await drainAll(order);
    expect(await told(order)).toEqual(ids(orderer, adminA, successor));
    expect((await audited(order)).map(({ payload }) => (payload as { orderingDoctorId: string }).orderingDoctorId)).toEqual([
      orderer.doctorId, orderer.doctorId, orderer.doctorId,
    ]);
  });

  it('asks the administrator again when the next doctor leaves too, on the same day', async () => {
    const [orderer, successor] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(orderer);
    const order = await criticalResult(patient, orderer);
    await leaves(orderer, A);
    await drainAll(order);
    await treats(successor, patient);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA, successor));

    await leaves(successor, A);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA, adminA, successor));
    await reraise();
    await drainAll(order);
    expect(await told(order), 'and then no more').toEqual(ids(adminA, adminA, successor));
  });

  it('covers a critical value that was entered after the review', async () => {
    const [orderer, successor] = [await doctorAt(C), await doctorAt(C)];
    const patient = await patientOf(orderer);
    const order = await criticalResult(patient, orderer);
    await drainAll(order);
    await reviewedNow(order, orderer);
    await leaves(orderer, C);
    await reraise();
    expect(await eventsOf(order), 'it was reviewed').toHaveLength(1);

    await harness.prisma.labResult.updateMany({
      where: { order: { is: { publicId: order } }, analyte: 'Potassium' },
      data: { resultedAt: new Date(), valueText: '7.9' },
    });
    await reraise();
    expect(await drainAll(order), 'nobody is there').toBe(1);
    await treats(successor, patient);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(orderer, successor));
  });

  it('is raised again when the alert about a value entered after the review was lost', async () => {
    const doctor = await doctorAt(A);
    const order = await criticalResult(await patientOf(doctor), doctor);
    await drainAll(order);
    await reviewedNow(order, doctor);
    await entered(doctor, order, '7.9');
    const repaired = failing();
    try {
      expect(await drainAll(order)).toBe(1);
    } finally {
      repaired();
    }
    expect(await told(order)).toEqual(ids(doctor));
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(doctor, doctor));
  });

  it('is left alone at a hospital that is not active', async () => {
    const [orderer, successor] = [await doctorAt(C), await doctorAt(C)];
    const patient = await patientOf(orderer);
    const order = await criticalResult(patient, orderer);
    await drainAll(order);
    await treats(successor, patient);
    await harness.prisma.hospital.update({ where: { id: C }, data: { status: 'SUSPENDED' } });
    try {
      await reraise();
      expect(await eventsOf(order)).toHaveLength(1);
    } finally {
      await harness.prisma.hospital.update({ where: { id: C }, data: { status: 'ACTIVE' } });
    }
    await reraise();
    expect(await eventsOf(order)).toHaveLength(2);
  });

  it('is raised again for everybody when the alert about a second value was lost', async () => {
    const [first, second] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(first, second);
    const order = await criticalResult(patient, first);
    await drainAll(order);
    await entered(first, order, '7.4');
    const repaired = failing();
    try {
      expect(await drainAll(order)).toBe(1);
      expect(await told(order)).toEqual(ids(first, second));
      await reraise();
      expect(await drainAll(order), 'it fails again').toBe(1);
    } finally {
      repaired();
    }
    await reraise();
    expect(await eventsOf(order), 'not at once').toHaveLength(3);
    await reraise(new Date(TODAY.getTime() + 3_600_000));
    await drainAll(order);
    expect(await told(order)).toEqual(ids(first, first, second, second));
  });

  it('tells nobody any more when it was reviewed before the alert went out', async () => {
    const [orderer, successor] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(orderer);
    const order = await criticalResult(patient, orderer);
    await drainAll(order);
    await treats(successor, patient);
    await reraise();
    await reviewedNow(order, orderer);
    expect(await drainAll(order)).toBe(0);
    expect(await told(order)).toEqual(ids(orderer));
    expect((await eventsOf(order)).map(({ status }) => status)).toEqual(['delivered', 'delivered']);
  });

  it('is raised for the hospital that removed the patient too, and stops once it is reviewed', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const [removed, reviewed] = [await criticalResult(patient, doctor), await criticalResult(patient, doctor)];
    await drainAll(removed);
    await reviewedNow(reviewed, doctor);
    await read(request(harness.server).delete(`${API}/patients/${patient}`).set(as(doctor)));

    await reraise();
    await drainAll(removed);
    expect(await told(removed)).toEqual(ids(doctor, adminA));
    expect(await told(reviewed)).toEqual(ids(doctor));
  });

  it('tells each person once when two jobs run at the same moment', async () => {
    const [first, second] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(first);
    const order = await criticalResult(patient, first);
    await Promise.all([dispatch.drain(), dispatch.drain()]);
    await treats(second, patient);
    await Promise.all([reraise(), reraise()]);
    await Promise.all([dispatch.drain(), dispatch.drain()]);
    await drainAll(order);
    expect(await told(order)).toEqual(ids(first, second));
    expect(await audited(order)).toHaveLength(2);
  });

  it('alerts everybody again when another critical value is entered', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await drainAll(order);
    await entered(doctor, order, '7.4');
    await drainAll(order);
    expect(await told(order)).toEqual(ids(doctor, doctor));
  });
});

describe('a notice of a hospital the recipient has left', () => {
  it('is not shown, counted or changed any more, and stays for a colleague who is there', async () => {
    const [leaver, colleague] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(leaver, colleague);
    const order = await criticalResult(patient, leaver);
    await drainAll(order);
    const mine = (await alerts(order)).find(({ recipientId }) => recipientId === leaver.userId)!;
    expect((await get(leaver, '/notifications')).text).toContain(order);

    await movesToB(leaver);
    const now = await signIn(leaver.email);
    for (const status of ['active', 'unread', 'read', 'archived']) {
      expect((await get(now, '/notifications', { status })).text, status).not.toContain(order);
    }
    expect((await get(now, '/notifications', { q: order })).text).not.toContain(mine.id);
    expect(await read(get(now, '/notifications/badge-counts'))).toMatchObject({ notifications: 0 });
    expect(await read(get(now, '/notifications/summary'))).toMatchObject({ unread: 0, critical: 0 });
    const edit = await request(harness.server)
      .patch(`${API}/notifications/${mine.id}`)
      .set(as(now))
      .send({ pinned: false });
    expect(edit.status).toBe(404);
    await read(post(now, '/notifications/read-all'));
    expect(await harness.prisma.notification.findUniqueOrThrow({ where: { id: mine.id }, select: { readAt: true, pinned: true } }))
      .toEqual({ readAt: null, pinned: true });

    expect((await get(colleague, '/notifications')).text).toContain(order);
    expect(await read(get(colleague, '/notifications/badge-counts'))).toMatchObject({ notifications: 1 });

    // What hospital B tells them is theirs.
    const patientOfB = await patientOf(now as Doctor);
    const orderOfB = await criticalResult(patientOfB, { ...now, doctorId: leaver.doctorId });
    await drainAll(orderOfB);
    expect((await get(now, '/notifications')).text).toContain(orderOfB);
    expect(await read(get(now, '/notifications/badge-counts'))).toMatchObject({ notifications: 1 });
  });

  it('is not sent by email when they left before it went out', async () => {
    const [leaver, colleague, locked] = [await doctorAt(A), await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(leaver, colleague, locked);
    const order = await criticalResult(patient, leaver);
    await drainAll(order);
    await movesToB(leaver);
    await harness.prisma.user.update({ where: { id: locked.userId }, data: { status: 'LOCKED' } });

    const outcome = async (userId: string) =>
      harness.prisma.notificationDelivery.findFirstOrThrow({
        where: { channel: 'EMAIL', notification: { is: { recipientId: userId, labOrder: { is: { publicId: order } } } } },
        select: { status: true, error: true },
      });
    for (const { userId } of [leaver, colleague, locked]) {
      for (let run = 0; run < 20 && (await outcome(userId)).status === 'pending'; run += 1) await delivery.run();
    }
    expect(await outcome(leaver.userId)).toEqual({ status: 'skipped', error: 'left-hospital' });
    // Those who work there get it, one whose account is locked as well.
    for (const { userId } of [colleague, locked]) expect(await outcome(userId)).toEqual({ status: 'sent', error: null });
  });

  it('is sent by email to an administrator and to staff who work there, and not after staff left', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await leaves(doctor, A);
    await drainAll(order);
    const [asked] = await alerts(order);
    expect(asked?.recipientId).toBe(adminA.userId);
    const of = await harness.prisma.notification.findUniqueOrThrow({
      where: { id: asked!.id },
      select: { patientId: true, hospitalId: true, hospitalMedicalRecordId: true, labOrderId: true },
    });

    const staff = async (leftAlready: boolean) => {
      sequence += 1;
      const email = testEmail(`staff-${String(sequence)}`);
      await read(request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email })));
      const { staffId } = await makeClinicalStaff(harness.prisma, email, A);
      if (leftAlready) {
        await harness.prisma.hospitalStaffAffiliation.updateMany({ where: { staffId }, data: { endedAt: new Date() } });
      }
      const { id: recipientId } = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
      const { id } = await harness.prisma.notification.create({
        data: {
          ...of,
          recipientId,
          title: 'A notice of hospital A',
          body: 'Open Medora for details.',
          category: 'LABORATORY',
          kind: 'ALERT',
          sender: 'Medora',
          deliveries: { create: { channel: 'EMAIL', status: 'pending' } },
        },
        select: { id: true },
      });
      return id;
    };
    const [there, left] = [await staff(false), await staff(true)];

    const outcome = (notificationId: string) =>
      harness.prisma.notificationDelivery.findFirstOrThrow({
        where: { notificationId, channel: 'EMAIL' },
        select: { status: true, error: true },
      });
    for (const id of [asked!.id, there, left]) {
      for (let run = 0; run < 20 && (await outcome(id)).status === 'pending'; run += 1) await delivery.run();
    }
    expect(await outcome(asked!.id)).toEqual({ status: 'sent', error: null });
    expect(await outcome(there)).toEqual({ status: 'sent', error: null });
    expect(await outcome(left)).toEqual({ status: 'skipped', error: 'left-hospital' });
  });
});
