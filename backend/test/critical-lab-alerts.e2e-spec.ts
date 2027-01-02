import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { DomainEventRepository } from '../src/modules/notifications/repositories/domain-event.repository';
import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { PATIENT_REMOVAL_POLICY } from '../src/modules/patients/services/patient-removal.policy';
import { runAsSystem } from '../src/shared/database';
import { type InlineJobQueue, JOB_QUEUE, JobRegistry } from '../src/shared/jobs';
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
const SUMMARY = 'notifications.critical-lab-summary';
/** About a hospital and not about one order; this file raises those of its own hospitals only. */
const HOSPITAL_TOPICS = ['hospital.lab_review_summary', 'hospital.staffing_escalated'];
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
/** Those of the cases that change who administers a hospital. */
let D = '';
let E = '';
let F = '';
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

/**
 * None of `secrets` is in the answer. Its times are left out first: a clock
 * that says 13:38:37.240 contains "7.2" and shows no lab value (#569).
 */
function expectNone(answer: string, secrets: readonly string[]): void {
  const said = answer.replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g, '');
  for (const secret of secrets) expect(said).not.toContain(secret);
}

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

/** A job as the scheduler runs it. */
async function runJob(name: string, now: Date): Promise<void> {
  const job = harness.app.get(JobRegistry).findRunnable(name);
  expect(job, `${name} is registered`).not.toBeNull();
  await runAsSystem(async () => await job!.handler({ now, attempt: 1, trigger: 'schedule', correlationId: randomUUID() }));
}
const reraise = (now = TODAY) => runJob(RERAISE, now);

/** 09:00 at the hospitals of this file (UTC), that many days from today: after the hour of the summary. */
const morning = (days: number) => new Date(`${new Date(TODAY.getTime() + days * 86_400_000).toISOString().slice(0, 10)}T09:00:00.000Z`);

/** The notices about a hospital and no order, in the order they were made. */
async function hospitalNotices(title: string, people: Session[]) {
  return harness.prisma.notification.findMany({
    where: { title, recipientId: { in: people.map(({ userId }) => userId) } },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, recipientId: true, body: true, priority: true, hospitalId: true, patientId: true, labOrderId: true,
      appointmentId: true, hospitalMedicalRecordId: true,
    },
  });
}
const summaries = (...people: Session[]) => hospitalNotices('Critical lab results are waiting for a review', people);
const staffing = (...people: Session[]) => hospitalNotices('A hospital has nobody to answer an urgent alert', people);
const hospitalEvents = (topic: string, hospitalId: string) =>
  harness.prisma.domainEvent.findMany({
    where: { topic, payload: { path: ['hospitalId'], equals: hospitalId } },
    select: { id: true, status: true, payload: true },
  });
/** What is filed about the hospital itself. */
const hospitalAudit = async (eventType: string, hospitalId: string) => {
  const { publicId } = await harness.prisma.hospital.findUniqueOrThrow({ where: { id: hospitalId }, select: { publicId: true } });
  return harness.prisma.auditEvent.findMany({
    where: { eventType, target: `hospital:${publicId}` },
    orderBy: { occurredAt: 'asc' },
    select: { actorId: true, hospitalId: true, payload: true },
  });
};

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

/** What a removal from before critical results held it back has left at hospital A. */
async function removedBefore(patient: string): Promise<void> {
  const { id: patientId } = await harness.prisma.patient.findUniqueOrThrow({ where: { publicId: patient }, select: { id: true } });
  await harness.prisma.hospitalMedicalRecord.update({
    where: { patientId_hospitalId: { patientId, hospitalId: A } },
    data: { deletedAt: new Date() },
  });
  await harness.prisma.patientDoctorAssignment.updateMany({
    where: { patientId, hospitalId: A, revokedAt: null },
    data: { revokedAt: new Date() },
  });
}

beforeAll(async () => {
  lock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

beforeAll(async () => {
  // The removal is off in the product; its rules are held all the same.
  harness = await createAuthHarness('critlab', { overrides: [{ token: PATIENT_REMOVAL_POLICY, value: { available: true } }] });
  dispatch = asJob(harness.app.get(NotificationDispatchService));
  delivery = asJob(harness.app.get(NotificationDeliveryService));

  // One outbox and one set of orders for the whole run: this file raises,
  // claims and deletes its own events only (#461).
  const outbox = harness.app.get<OutboxPort>(OUTBOX);
  const publish = outbox.publishWithin.bind(outbox);
  outbox.publishWithin = (tx, message) =>
    (message.topic === TOPIC && !orders.has(String(message.payload['labOrderId']))) ||
    (HOSPITAL_TOPICS.includes(message.topic) && ![A, B, C, D, E, F].includes(String(message.payload['hospitalId'])))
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
    const hospitals = [A, B, C, D, E, F].filter((id) => id !== '');
    // The platform's notices have no hospital; every Platform Admin there is got them.
    const named = await prisma.hospital.findMany({ where: { id: { in: hospitals } }, select: { name: true } });
    await prisma.notification.deleteMany({
      where: { OR: [{ hospitalId: { in: hospitals } }, ...named.map(({ name }) => ({ body: { startsWith: name } }))] },
    });
    await destroyLabFixtures(harness, patients);
    await prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
    await prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
    await harness.reset();
    await harness.close();
  } finally {
    await lock?.release();
  }
});

describe('the check that an answer shows no lab value', () => {
  it('ignores the clock, and nothing else', () => {
    expectNone('{"createdAt":"2027-01-01T13:38:37.240Z","body":"One result waits."}', ['7.2']);
    for (const shown of ['{"body":"Potassium 7.2"}', '{"at":"2027-01-01T13:38:37.240Z","body":"7.2 mmol/L"}', '{"value":7.2}']) {
      expect(() => { expectNone(shown, ['7.2']); }, shown).toThrow();
    }
  });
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

  it('does not ask an administrator about the same result every day: the daily summary does (D-065-03)', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await leaves(doctor, A);
    await drainAll(order);
    for (let day = 0; day < 3; day += 1) {
      await longAgo(order, 25);
      await reraise();
      await drainAll(order);
    }
    expect(await told(order)).toEqual(ids(adminA));
    // A doctor who is found is told at once all the same.
    const successor = await doctorAt(A);
    await treats(successor, patient);
    await reraise();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA, successor));
  });
});

describe('the daily summary for the administrators of a hospital (D-065-03)', () => {
  const nameOf = async (patient: string) =>
    (await harness.prisma.patient.findUniqueOrThrow({ where: { publicId: patient }, select: { fullName: true } })).fullName;
  /** Everybody's summaries since the last look. */
  const fresh = async (...people: Session[]) => {
    const now = (await summaries(...people)).filter(({ id }) => !seen.has(id));
    for (const { id } of now) seen.add(id);
    return now;
  };
  const seen = new Set<string>();
  const drained = () => dispatch.drain();

  it('is one for everything that is open at the hospital, and names no patient, order or value', async () => {
    const [doctor, leaver, doctorB] = [await doctorAt(A), await doctorAt(A), await doctorAt(B)];
    const [first, second] = [await patientOf(doctor), await patientOf(leaver)];
    const atA = [await criticalResult(first, doctor), await criticalResult(first, doctor), await criticalResult(second, leaver)];
    const atB = await criticalResult(await patientOf(doctorB), doctorB);
    await leaves(leaver, A);
    for (const order of [...atA, atB]) await drainAll(order);
    await fresh(adminA, adminB);

    await runJob(SUMMARY, morning(1));
    await drained();
    const [summary, ...more] = await fresh(adminA);
    expect(more).toEqual([]);
    expect(summary).toMatchObject({
      body: '3 critical lab results at your hospital wait for a doctor’s review. 1 has no available treating doctor. Assign one now.',
      hospitalId: A, patientId: null, labOrderId: null, appointmentId: null, hospitalMedicalRecordId: null, priority: 'NORMAL',
    });
    expect(await fresh(adminB)).toMatchObject([
      { body: '1 critical lab result at your hospital waits for a doctor’s review.', hospitalId: B },
    ]);
    // To nobody else, and with nothing in it that leads to a patient.
    expect(await summaries(doctor, leaver, doctorB, platform)).toEqual([]);
    const shown = (await get(adminA, '/notifications', { q: 'waiting for a review', pageSize: '100' })).text;
    expect(shown).toContain(summary!.id);
    expectNone(shown, [...atA, atB, first, second, await nameOf(first), '7.2', 'Potassium']);

    const [filed, ...others] = await hospitalAudit('lab_result.critical_summary_sent', A);
    expect(others).toEqual([]);
    expect(filed).toMatchObject({
      actorId: null,
      hospitalId: A,
      payload: { day: morning(1).toISOString().slice(0, 10), waiting: 3, withoutDoctor: 1, blocked: 0, recipients: adminA.userId },
    });
  });

  it('comes once a day, also when two replicas run at once, and stops when nothing waits', async () => {
    const doctor = await doctorAt(A);
    const order = await criticalResult(await patientOf(doctor), doctor);
    await drainAll(order);
    await fresh(adminA);

    await Promise.all([1, 2, 3].map(() => runJob(SUMMARY, morning(2))));
    await drained();
    await runJob(SUMMARY, new Date(morning(2).getTime() + 3_600_000));
    await drained();
    expect(await fresh(adminA)).toHaveLength(1);
    expect(await hospitalEvents(HOSPITAL_TOPICS[0]!, A)).toHaveLength(1);

    await runJob(SUMMARY, morning(3));
    await drained();
    expect(await fresh(adminA)).toHaveLength(1);

    // Reviewed after the event was raised and before it is sent: there is nothing to say.
    await runJob(SUMMARY, morning(4));
    await reviewedNow(order, doctor);
    await drained();
    await runJob(SUMMARY, morning(5));
    await drained();
    expect(await fresh(adminA)).toEqual([]);
    expect(await told(order), 'the doctor was told once, as before').toEqual(ids(doctor));
  });

  it('does not hold back an alert to a treating doctor, before or after it', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const before = await criticalResult(patient, doctor);
    await runJob(SUMMARY, morning(6));
    await drained();
    expect(await told(before)).toEqual(ids(doctor));
    const after = await criticalResult(patient, doctor);
    await drained();
    expect(await alerts(after)).toMatchObject([{ recipientId: doctor.userId, priority: 'CRITICAL', pinned: true }]);
  });

  it('lets an alert pass that was raised after it', async () => {
    const [doctor, doctorB] = [await doctorAt(A), await doctorAt(B)];
    const patient = await patientOf(doctor);
    for (const order of [await criticalResult(patient, doctor), await criticalResult(await patientOf(doctorB), doctorB)]) {
      await drainAll(order);
    }
    await fresh(adminA, adminB);
    await runJob(SUMMARY, morning(7));
    const order = await criticalResult(patient, doctor);
    // One event at a time: both summaries are older, and the alert is first.
    await dispatch.drain(1);
    expect(await told(order)).toEqual(ids(doctor));
    expect(await fresh(adminA, adminB)).toEqual([]);
    await drained();
    expect(await fresh(adminA, adminB)).toHaveLength(2);
  });

  it('lets an alert pass that failed before, although the summaries never did', async () => {
    const [doctor, doctorB] = [await doctorAt(A), await doctorAt(B)];
    const patient = await patientOf(doctor);
    for (const order of [await criticalResult(patient, doctor), await criticalResult(await patientOf(doctorB), doctorB)]) {
      await drainAll(order);
    }
    await fresh(adminA, adminB);
    const order = await criticalResult(patient, doctor);
    const works = failing();
    await drained();
    works();
    expect(await eventsOf(order)).toMatchObject([{ status: 'pending', attempts: 1 }]);
    await harness.prisma.domainEvent.updateMany({ where: { dedupeKey: { in: [...ownKeys] } }, data: { nextAttemptAt: null } });
    await runJob(SUMMARY, morning(8));
    await dispatch.drain(1);
    expect(await told(order)).toEqual(ids(doctor));
    expect(await fresh(adminA, adminB)).toEqual([]);
    await drained();
    expect(await fresh(adminA, adminB)).toHaveLength(2);
  });

  it('counts the days from the oldest value that waits, not from the newest', async () => {
    const doctor = await doctorAt(A);
    const order = await criticalResult(await patientOf(doctor), doctor);
    await drainAll(order);
    await fresh(adminA);
    // Potassium the evening before, Sodium five minutes after the hour of the summary.
    const [evening, late] = [new Date(morning(9).getTime() - 12 * 3_600_000), new Date(morning(9).getTime() - 55 * 60_000)];
    const { id: labOrderId } = await harness.prisma.labOrder.findUniqueOrThrow({ where: { publicId: order }, select: { id: true } });
    const entered = (analyte: string, resultedAt: Date) =>
      harness.prisma.labResult.updateMany({ where: { labOrderId, analyte }, data: { flag: 'CRITICAL_HIGH', resultedAt } });
    expect([(await entered('Potassium', evening)).count, (await entered('Sodium', late)).count]).toEqual([1, 1]);
    const reviewedAt = (at: Date | null) =>
      harness.prisma.labOrder.update({
        where: { id: labOrderId },
        data: { reviewedAt: at, reviewedBy: at === null ? null : doctor.userId },
      });

    // Reviewed in between, only the later one waits, and it belongs to the next day.
    await reviewedAt(new Date(evening.getTime() + 60_000));
    await runJob(SUMMARY, morning(9));
    expect(await hospitalEvents(HOSPITAL_TOPICS[0]!, A)).toEqual([]);
    await reviewedAt(null);
    await runJob(SUMMARY, morning(9));
    await drained();
    expect(await fresh(adminA)).toHaveLength(1);
  });

  it('comes again on the same day when the administrator left before it was sent, and to one who came since', async () => {
    F = await makeHospital(harness, 'Critical F');
    const first = await seedAdminToken(harness, 'admin-f1', { hospitalId: F });
    const doctor = await doctorAt(F);
    await drainAll(await criticalResult(await patientOf(doctor), doctor));
    const inOffice = (userId: string, revokedAt: Date | null) =>
      harness.prisma.hospitalRoleAssignment.updateMany({ where: { userId }, data: { revokedAt } });

    await runJob(SUMMARY, morning(1));
    await inOffice(first.userId, new Date());
    await drained();
    await runJob(SUMMARY, morning(1));
    expect(await hospitalEvents(HOSPITAL_TOPICS[0]!, F), 'nobody to send it to').toHaveLength(1);

    const second = await seedAdminToken(harness, 'admin-f2', { hospitalId: F });
    for (let run = 0; run < 3; run += 1) {
      await Promise.all([1, 2].map(() => runJob(SUMMARY, morning(1))));
      await drained();
    }
    expect(await hospitalEvents(HOSPITAL_TOPICS[0]!, F)).toHaveLength(2);
    expect((await summaries(first, second)).map(({ recipientId }) => recipientId)).toEqual([second.userId]);

    // The first event is requeued by hand afterwards: the day has its summary already.
    await harness.prisma.domainEvent.updateMany({
      where: { topic: HOSPITAL_TOPICS[0]!, payload: { path: ['hospitalId'], equals: F } },
      data: { status: 'pending', attempts: 0, deliveredAt: null, nextAttemptAt: null },
    });
    await drained();
    expect((await hospitalEvents(HOSPITAL_TOPICS[0]!, F)).map(({ status }) => status)).toEqual(['delivered', 'delivered']);
    expect(await summaries(first, second)).toHaveLength(1);
  });

  it('goes to those who administer the hospital when it is sent, and leaves with the office', async () => {
    E = await makeHospital(harness, 'Critical E');
    const [first, second] = [
      await seedAdminToken(harness, 'admin-e1', { hospitalId: E }),
      await seedAdminToken(harness, 'admin-e2', { hospitalId: E }),
    ];
    const doctor = await doctorAt(E);
    await drainAll(await criticalResult(await patientOf(doctor), doctor));
    await runJob(SUMMARY, morning(1));
    await drained();
    expect((await summaries(first, second)).map(({ recipientId }) => recipientId).sort()).toEqual(ids(first, second));
    const [mine] = await summaries(first);
    expect((await get(first, '/notifications', { pageSize: '100' })).text).toContain(mine!.id);

    await runJob(SUMMARY, morning(2));
    await harness.prisma.hospitalRoleAssignment.updateMany({ where: { userId: first.userId }, data: { revokedAt: new Date() } });
    await drained();
    expect(await summaries(first), 'raised while in office, sent after it').toHaveLength(1);
    expect(await summaries(second)).toHaveLength(2);
    // What they had is not shown to them any more, and nothing is emailed after them.
    expect((await get(first, '/notifications', { pageSize: '100' })).text).not.toContain(mine!.id);
    // Not even when they go on working there: it is for who administers the hospital.
    const { id: roleId } = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' }, select: { id: true } });
    await harness.prisma.hospitalRoleAssignment.create({ data: { userId: first.userId, hospitalId: E, roleId } });
    await harness.prisma.notificationDelivery.updateMany({
      where: { notificationId: mine!.id, channel: 'EMAIL' },
      data: { status: 'pending', error: null, attempts: 0 },
    });
    const outcome = () =>
      harness.prisma.notificationDelivery.findFirst({ where: { notificationId: mine!.id, channel: 'EMAIL' }, select: { status: true, error: true } });
    for (let run = 0; run < 20 && (await outcome())?.status === 'pending'; run += 1) await delivery.run();
    expect(await outcome()).toEqual({ status: 'skipped', error: 'left-hospital' });
  });
});

describe('a hospital with no doctor and no administrator (D-065-04)', () => {
  it('is named to the Platform Admins, once a day, without a patient or a way to one', async () => {
    const hospital = await harness.prisma.hospital.findUniqueOrThrow({ where: { id: C }, select: { name: true, publicId: true } });
    const earlier = new Set((await staffing(platform)).map(({ id }) => id));
    const filedEarlier = (await hospitalAudit('hospital.staffing_escalated', C)).length;
    const doctor = await doctorAt(C);
    const patient = await patientOf(doctor);
    const [first, second] = [await criticalResult(patient, doctor), await criticalResult(patient, doctor)];
    await leaves(doctor, C);
    // Operations hear of it as before: both alerts fail, and are kept.
    expect((await drainAll(first)) + (await drainAll(second))).toBe(2);
    await dispatch.drain();
    expect([...(await eventsOf(first)), ...(await eventsOf(second))].map(({ status }) => status)).toEqual(['failed', 'failed']);

    const notices = (await staffing(platform)).filter(({ id }) => !earlier.has(id));
    expect(notices).toEqual([
      {
        id: expect.any(String) as string,
        recipientId: platform.userId,
        body: `${hospital.name} · No treating doctor is available and there is no Hospital Admin. Appoint a Hospital Admin now.`,
        priority: 'NORMAL',
        hospitalId: null, patientId: null, labOrderId: null, appointmentId: null, hospitalMedicalRecordId: null,
      },
    ]);
    const { fullName, mrn } = await harness.prisma.patient.findUniqueOrThrow({
      where: { publicId: patient }, select: { fullName: true, mrn: true },
    });
    const shown = (await get(platform, '/notifications', { q: hospital.name, pageSize: '100' })).text;
    expect(shown).toContain(hospital.name);
    expectNone(shown, [first, second, patient, fullName, mrn, '7.2', 'Potassium']);

    // It opens nothing: the platform reaches no patient, as before.
    for (const path of [`/patients/${patient}`, `/lab-orders/${first}`, `/patients/${patient}/treating-doctors`]) {
      expect([403, 404], path).toContain((await get(platform, path)).status);
    }
    // Nobody else hears of it, the administrators of other hospitals included.
    expect(await staffing(adminA, adminB, doctor)).toEqual([]);
    const filed = (await hospitalAudit('hospital.staffing_escalated', C)).slice(filedEarlier);
    expect(filed).toMatchObject([
      { actorId: null, hospitalId: C, payload: { problem: 'no_available_doctor_and_no_hospital_admin' } },
    ]);
    expect((filed[0]?.payload as { recipients: string }).recipients).toContain(platform.userId);
    expect(JSON.stringify(filed)).not.toContain(patient);
  });

  it('is not named while it has an administrator', async () => {
    const doctor = await doctorAt(A);
    const order = await criticalResult(await patientOf(doctor), doctor);
    await leaves(doctor, A);
    await drainAll(order);
    await dispatch.drain();
    expect(await told(order)).toEqual(ids(adminA));
    expect(await hospitalEvents(HOSPITAL_TOPICS[1]!, A)).toEqual([]);
  });
});

describe('a doctor whom the Hospital Admin assigns (D-065-05)', () => {
  const team = (patient: string) => `/patients/${patient}/treating-doctors`;
  const reason = 'The treating doctor left the hospital';
  /** The job that the request asked for, which runs on its own. */
  const settled = () => harness.app.get<InlineJobQueue>(JOB_QUEUE).settle();

  it('hears at once of the result that nobody was there for, and can review it', async () => {
    const [leaver, successor] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(leaver);
    const order = await criticalResult(patient, leaver);
    await leaves(leaver, A);
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA));

    await read(post(adminA, team(patient), { doctorId: successor.doctorId, reason }));
    await settled();
    await drainAll(order);
    expect(await told(order)).toEqual(ids(adminA, successor));
    expect((await audited(order)).at(-1)?.payload).toMatchObject({ doctorAvailable: true, orderingDoctorId: leaver.doctorId });
    expect((await get(successor, `/lab-orders/${order}`)).status).toBe(200);
  });

  it('hears of no result any more once it ended, and the administrator is asked again', async () => {
    const [primary, second] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(primary);
    const { id } = await read<{ id: string }>(post(adminA, team(patient), { doctorId: second.doctorId, reason }));
    const order = await criticalResult(patient, primary);
    await drainAll(order);
    expect(await told(order)).toEqual(ids(primary, second));
    await leaves(primary, A);

    await read(post(adminA, `${team(patient)}/${id}/end`, { reason }));
    await settled();
    await drainAll(order);
    expect(await told(order), 'nobody treats the patient now').toEqual(ids(primary, second, adminA));
    const next = await criticalResult(patient, second);
    await drainAll(next);
    expect(await told(next), 'ordering it does not make one a treating doctor').toEqual(ids(adminA));
  });

  it('gets no email or push that was still waiting when it ended; the others get theirs', async () => {
    const [primary, second] = [await doctorAt(A), await doctorAt(A)];
    const patient = await patientOf(primary);
    const { id } = await read<{ id: string }>(post(adminA, team(patient), { doctorId: second.doctorId, reason }));
    const order = await criticalResult(patient, primary);
    await drainAll(order);

    // A critical notice to the patient about the same order is the patient's own.
    const account = testEmail('patient-of-the-order');
    await read(request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email: account })));
    const { id: patientUser } = await harness.prisma.user.findUniqueOrThrow({ where: { email: account }, select: { id: true } });
    await harness.prisma.patient.update({ where: { publicId: patient }, data: { userId: patientUser } });
    const notice = await harness.prisma.notification.findFirstOrThrow({
      where: { recipientId: second.userId, labOrder: { is: { publicId: order } } },
      select: {
        title: true, body: true, category: true, priority: true, kind: true, sender: true, patientId: true,
        hospitalId: true, hospitalMedicalRecordId: true, labOrderId: true,
      },
    });
    await harness.prisma.notification.create({
      data: { ...notice, recipientId: patientUser, deliveries: { create: { channel: 'EMAIL', status: 'pending' } } },
    });

    await read(post(adminA, `${team(patient)}/${id}/end`, { reason }));
    await settled();

    const outcome = (userId: string, channel: 'EMAIL' | 'PUSH') =>
      harness.prisma.notificationDelivery.findFirstOrThrow({
        where: { channel, notification: { is: { recipientId: userId, labOrder: { is: { publicId: order } } } } },
        select: { status: true, error: true },
      });
    const waiting = [
      [primary.userId, 'EMAIL'],
      [second.userId, 'EMAIL'],
      [second.userId, 'PUSH'],
      [patientUser, 'EMAIL'],
    ] as const;
    for (const [userId, channel] of waiting) expect((await outcome(userId, channel)).status).toBe('pending');
    for (const [userId, channel] of waiting) {
      for (let run = 0; run < 20 && (await outcome(userId, channel)).status === 'pending'; run += 1) await delivery.run();
    }
    expect(await outcome(second.userId, 'EMAIL')).toEqual({ status: 'skipped', error: 'assignment-ended' });
    expect(await outcome(second.userId, 'PUSH')).toEqual({ status: 'skipped', error: 'assignment-ended' });
    for (const userId of [primary.userId, patientUser]) {
      expect(await outcome(userId, 'EMAIL')).toEqual({ status: 'sent', error: null });
    }
    // The notice itself stays with them: they work there.
    expect((await get(second, '/notifications')).text).toContain(order);

    // Treating the patient again, they hear of it by email too, once.
    await read(post(adminA, team(patient), { doctorId: second.doctorId, reason }));
    await reraise();
    await drainAll(order);
    const notices = () =>
      harness.prisma.notification.findMany({
        where: { recipientId: second.userId, labOrder: { is: { publicId: order } } },
        orderBy: { createdAt: 'asc' },
        select: { deliveries: { where: { channel: 'EMAIL' }, select: { status: true } } },
      });
    expect(await notices()).toHaveLength(2);
    for (let run = 0; run < 20 && (await notices())[1]?.deliveries[0]?.status === 'pending'; run += 1) await delivery.run();
    expect((await notices())[1]?.deliveries).toEqual([{ status: 'sent' }]);
    await reraise();
    await drainAll(order);
    expect(await notices(), 'told now').toHaveLength(2);
  });

  it('is asked for at one hospital, and nobody at the other hears of it', async () => {
    const [atA, atB, second] = [await doctorAt(A), await doctorAt(B), await doctorAt(A)];
    const patient = await patientOf(atA, atB);
    await read(post(adminA, team(patient), { doctorId: second.doctorId, reason }));
    const [orderA, orderB] = [await criticalResult(patient, atA), await criticalResult(patient, atB)];
    await drainAll(orderA);
    await drainAll(orderB);
    expect(await told(orderA)).toEqual(ids(atA, second));
    expect(await told(orderB)).toEqual(ids(atB));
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
    const [doctor, colleague, elsewhere] = [await doctorAt(A), await doctorAt(A), await doctorAt(B)];
    const patient = await patientOf(doctor);
    const [removed, reviewed] = [await criticalResult(patient, doctor), await criticalResult(patient, doctor)];
    await drainAll(removed);
    await reviewedNow(reviewed, doctor);
    await treats(elsewhere, patient);
    await removedBefore(patient);

    await reraise();
    await drainAll(removed);
    expect(await told(removed)).toEqual(ids(doctor, adminA));
    expect(await told(reviewed)).toEqual(ids(doctor));

    // Any doctor of that hospital finds, reads and reviews it, and nothing else of the patient.
    const worklist = async () => (await get(colleague, '/lab-orders', { pageSize: '100' })).text;
    expect(await worklist()).toContain(removed);
    expect(await worklist()).not.toContain(reviewed);
    const opened = await read<{ results: { id: string; flag: string }[] }>(get(colleague, `/lab-orders/${removed}`));
    for (const path of [`/patients/${patient}`, `/patients/${patient}/notes`]) {
      expect((await get(colleague, path)).status, path).toBe(404);
    }
    expect((await postLab(harness, colleague.token, `/${removed}/results`, { results: [{ analyte: 'Sodium', value: '141' }] })).status).toBe(404);
    for (const path of [`/lab-orders/${removed}`]) expect((await get(elsewhere, path)).status).toBe(404);
    expect((await postLab(harness, elsewhere.token, `/${removed}/review`, { note: 'x' })).status).toBe(404);

    const critical = opened.results.filter(({ flag }) => flag.startsWith('critical')).map(({ id }) => id);
    const review = await postLab(harness, colleague.token, `/${removed}/review`, { acknowledgedResultIds: critical, note: 'Called the patient' });
    expect(review.status, JSON.stringify(review.body)).toBe(200);
    expect(await worklist()).not.toContain(removed);
    expect(
      await harness.prisma.auditEvent.count({ where: { eventType: 'lab_order.review', target: `lab_order:${removed}`, actorId: colleague.userId } }),
    ).toBe(1);
    await reraise(new Date(TODAY.getTime() + 3_600_000));
    await drainAll(removed);
    expect(await told(removed)).toEqual(ids(doctor, adminA));
  });

  it('keeps the patient while it waits, whoever asks at the same moment', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    const removal = () => request(harness.server).delete(`${API}/patients/${patient}`).set(as(doctor));
    for (const answer of await Promise.all([removal(), removal()])) {
      expect([answer.status, (answer.body as { code: string }).code]).toEqual([409, 'critical_result_waits']);
    }
    expect((await get(doctor, `/patients/${patient}`)).status).toBe(200);

    // Reviewed, and then another critical value: that one waits again.
    await reviewedNow(order, doctor);
    await entered(doctor, order, '7.4');
    expect((await removal()).status).toBe(409);
    await harness.prisma.labOrder.update({ where: { publicId: order }, data: { reviewedAt: new Date() } });
    expect((await removal()).status).toBe(204);
  });

  it('shows a critical value entered after the review on both dashboards, to those it concerns', async () => {
    const [doctor, elsewhere, bystander] = [await doctorAt(A), await doctorAt(B), await doctorAt(A)];
    const patient = await patientOf(doctor, elsewhere);
    const order = await criticalResult(patient, doctor);
    const shown = (session: Session) =>
      Promise.all(
        ['/dashboard/doctor/critical-alerts', '/dashboard/doctor/action-queue'].map(async (path) => (await get(session, path)).text.includes(order)),
      );
    expect(await shown(doctor)).toEqual([true, true]);
    await reviewedNow(order, doctor);
    expect(await shown(doctor)).toEqual([false, false]);
    await entered(doctor, order, '7.4');
    expect(await shown(doctor)).toEqual([true, true]);
    for (const session of [elsewhere, bystander]) expect(await shown(session)).toEqual([false, false]);
    // The number above the list of results says the same.
    const waiting = async (session: Session) => dataOf<{ criticalUnreviewed: number }>(await get(session, '/lab-orders/summary')).criticalUnreviewed;
    expect([await waiting(doctor), await waiting(elsewhere), await waiting(bystander)]).toEqual([1, 0, 0]);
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

    // Back at the hospital and with the patient while the result is open: told again, and now by email.
    await read(post(platform, `/doctors/${leaver.doctorId}/transfer`, { toHospitalId: A, reason: 'Comes back to hospital A' }));
    await treats(leaver, patient);
    await reraise();
    await drainAll(order);
    const emails = async () =>
      (
        await harness.prisma.notificationDelivery.findMany({
          where: { channel: 'EMAIL', notification: { is: { recipientId: leaver.userId, labOrder: { is: { publicId: order } } } } },
          orderBy: { createdAt: 'asc' },
          select: { status: true },
        })
      ).map(({ status }) => status);
    for (let run = 0; run < 20 && (await emails()).includes('pending'); run += 1) await delivery.run();
    expect(await emails()).toEqual(['skipped', 'sent']);
  });

  it('tells a doctor again whose account was closed when the email was due, once it is active', async () => {
    const doctor = await doctorAt(A);
    const patient = await patientOf(doctor);
    const order = await criticalResult(patient, doctor);
    await drainAll(order);
    const emails = async () =>
      (
        await harness.prisma.notificationDelivery.findMany({
          where: { channel: 'EMAIL', notification: { is: { recipientId: doctor.userId, labOrder: { is: { publicId: order } } } } },
          orderBy: { createdAt: 'asc' },
          select: { status: true, error: true },
        })
      ).map(({ status, error }) => error ?? status);
    const send = async () => {
      for (let run = 0; run < 20 && (await emails()).includes('pending'); run += 1) await delivery.run();
    };
    const account = (status: 'INACTIVE' | 'ACTIVE') =>
      harness.prisma.user.update({ where: { id: doctor.userId }, data: { status } });

    await account('INACTIVE');
    await send();
    expect(await emails()).toEqual(['account-inactive']);

    await account('ACTIVE');
    for (let run = 0; run < 2; run += 1) {
      await reraise();
      await drainAll(order);
      await send();
    }
    expect(await emails()).toEqual(['account-inactive', 'sent']);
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
