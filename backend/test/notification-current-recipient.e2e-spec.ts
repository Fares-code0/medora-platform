import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { type Mailer, MAILER } from '../src/shared/mail';

import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalStaff,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  bookingDoctor,
  bookingPatient,
  bookSlot,
  type DoctorSession,
  futureAt,
  type PatientSession,
  publishOne,
  useServer,
} from './support/booking-fixture';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * A notice about an appointment goes to the doctor who has it when the notice
 * is made, and its email to the doctor who has it when the email is sent.
 *
 * Between the event and the notice, and between the notice and the email, the
 * doctor can hand the appointment over or leave the hospital. Nobody who has
 * is told, and when nobody is left who would answer, the people who can assign
 * another doctor are: it is never lost silently. Appointments are booked, moved
 * and left over HTTP; each case has a hospital of its own.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const TAG = 'ncr';
const NEEDS = 'Appointment needs another doctor';

interface Session {
  readonly token: string;
  readonly userId: string;
}
interface Booked {
  readonly doctor: DoctorSession;
  readonly patient: PatientSession;
  readonly reference: string;
}

let harness: AuthHarness;
let platform: Session;
let records: PatientRecord[];
let used = 0;
let lock: DeliveryWorkerLock | undefined;

const as = (session: { token: string }) => ({ Authorization: `Bearer ${session.token}` });
const userOf = async (doctor: DoctorSession) =>
  (await harness.prisma.user.findUniqueOrThrow({ where: { email: doctor.email }, select: { id: true } })).id;

async function receptionAt(local: string, hospitalId: string): Promise<Session> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  const user = await harness.prisma.user.update({ where: { email }, data: { roleId: role.id }, select: { id: true } });
  await makeClinicalStaff(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: 'Medora123!', rememberMe: false });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: user.id };
}

async function booked(doctor: DoctorSession): Promise<Booked> {
  const record = records[used]!;
  used += 1;
  const patient = await bookingPatient(harness, `ncr-p${String(used)}`, record.id);
  const slotId = await publishOne(doctor, futureAt(20 + used, '09:00'));
  const response = await bookSlot(patient, { slotId, reason: 'Check-up' });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { doctor, patient, reference: dataOf<{ id: string }>(response).id };
}

async function reassign(by: Session, one: Booked, to: DoctorSession): Promise<void> {
  const moved = await request(harness.server)
    .post(`/api/v1/admin/appointments/${one.reference}/reassign`)
    .set(as(by))
    .set('Idempotency-Key', randomUUID())
    .send({ doctorId: to.doctorId, reason: 'Cover' });
  expect(moved.status, JSON.stringify(moved.body)).toBe(200);
}

/** The doctor’s employment ends, as the platform ends it. */
async function leaves(doctor: DoctorSession): Promise<void> {
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, endedAt: null },
    select: { id: true },
  });
  const ended = await request(harness.server)
    .post(`/api/v1/hospitals/${doctor.hospitalId}/doctor-employments/${employment.id}/end`)
    .set(as(platform))
    .set('Idempotency-Key', randomUUID())
    .send({ reason: 'Contract ended' });
  expect(ended.status, JSON.stringify(ended.body)).toBeLessThan(300);
}

const eventsOf = (one: Booked) =>
  harness.prisma.domainEvent.findMany({
    where: { payload: { path: ['appointmentId'], equals: one.reference } },
    select: { id: true, topic: true, status: true, attempts: true },
  });
/** Every waiting event about the appointment is tried once more, whatever its backoff. */
async function drain(one: Booked): Promise<void> {
  await harness.prisma.domainEvent.updateMany({
    where: { payload: { path: ['appointmentId'], equals: one.reference }, status: 'pending' },
    data: { nextAttemptAt: null },
  });
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
}

const noticesOf = async (one: Booked) =>
  (
    await harness.prisma.notification.findMany({
      where: { appointment: { publicId: one.reference }, recipientId: { not: one.patient.userId } },
      orderBy: { createdAt: 'asc' },
      select: { recipientId: true, title: true, body: true, hospitalId: true },
    })
  );
const told = async (one: Booked) => (await noticesOf(one)).map(({ recipientId, title }) => `${recipientId} ${title}`).sort();

/** The doctor’s notice has an email that was not sent yet. */
async function queued(one: Booked, recipientId: string): Promise<string> {
  const notice = await harness.prisma.notification.findFirstOrThrow({
    where: { appointment: { publicId: one.reference }, recipientId },
    select: { id: true },
  });
  const { id } = await harness.prisma.notificationDelivery.upsert({
    where: { notificationId_channel: { notificationId: notice.id, channel: 'EMAIL' } },
    create: { notificationId: notice.id, channel: 'EMAIL', status: 'pending' },
    update: { status: 'pending', error: null },
  });
  await harness.prisma.notificationDelivery.update({ where: { id }, data: { createdAt: new Date(Date.UTC(2000, 0, 1)) } });
  return id;
}
const outcome = (id: string) =>
  harness.prisma.notificationDelivery.findUniqueOrThrow({ where: { id }, select: { status: true, error: true } });
/** Runs the delivery job with a relay that takes everything. Answers who it was given mail for. */
async function deliver(answer: { ok: true } | { ok: false; error: string } = { ok: true }): Promise<string[]> {
  const sent: string[] = [];
  const spy = vi.spyOn(harness.app.get<Mailer>(MAILER), 'trySend').mockImplementation((message) => {
    sent.push(String(message.to));
    return Promise.resolve(answer);
  });
  await asJob(harness.app.get(NotificationDeliveryService)).run();
  spy.mockRestore();
  return sent;
}

beforeAll(async () => {
  lock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
beforeAll(async () => {
  harness = await createAuthHarness('notification-current-recipient');
  useServer(harness);
  records = await createPatientRecords(harness.prisma, TAG, 10);
  platform = await seedAdminToken(harness, 'ncr-platform', { platform: true });
});
afterEach(() => {
  vi.restoreAllMocks();
});
afterAll(async () => {
  try {
    if (harness === undefined) return;
    await cleanupAdmins(harness);
    await destroyPatientRecords(harness.prisma, TAG);
    await harness.reset();
    await harness.prisma.staffMember.deleteMany({ where: { email: { endsWith: `@${harness.domain}` }, userId: null } });
    await harness.close();
  } finally {
    await lock?.release();
  }
});

describe('the notice of a booking', () => {
  it('goes to the doctor who has it, once, also when the event is handled again', async () => {
    const doctor = await bookingDoctor(harness, 'ncr-plain', 'ncr_plain');
    const one = await booked(doctor);
    await drain(one);
    const first = await told(one);
    expect(first).toHaveLength(1);
    expect(first[0]).toContain(await userOf(doctor));

    await harness.prisma.domainEvent.updateMany({
      where: { id: { in: (await eventsOf(one)).map(({ id }) => id) } },
      data: { status: 'pending' },
    });
    await drain(one);
    expect(await told(one)).toEqual(first);
  });

  it('goes to the reception when the doctor left before it was made, and not to the doctor', async () => {
    const doctor = await bookingDoctor(harness, 'ncr-left', 'ncr_left');
    const [desk, elsewhere] = [await receptionAt('ncr-desk', doctor.hospitalId), await bookingDoctor(harness, 'ncr-else', 'ncr_else')];
    await receptionAt('ncr-desk-else', elsewhere.hospitalId);
    const one = await booked(doctor);
    await leaves(doctor);
    await drain(one);

    const notices = await noticesOf(one);
    expect(notices).toEqual([
      { recipientId: desk.userId, title: NEEDS, hospitalId: doctor.hospitalId, body: expect.stringContaining(one.reference) as unknown },
    ]);
    // No reason of the visit.
    expect(notices[0]?.body).not.toContain('Check-up');
    // What the notice asks for can be done.
    const next = await bookingDoctor(harness, 'ncr-left-next', 'ncr_left');
    await reassign(desk, one, next);
    await drain(one);
    expect(await told(one)).toContainEqual(expect.stringContaining(await userOf(next)));
  });

  it('waits, and is not lost, while nobody can assign another doctor', async () => {
    const doctor = await bookingDoctor(harness, 'ncr-alone', 'ncr_alone');
    const one = await booked(doctor);
    await leaves(doctor);
    await drain(one);
    expect(await told(one)).toEqual([]);
    expect((await eventsOf(one)).filter(({ topic }) => topic === 'appointment.created')).toEqual([
      expect.objectContaining({ status: 'pending' }),
    ]);

    const admin = await seedAdminToken(harness, 'ncr-late-admin', { hospitalId: doctor.hospitalId });
    await drain(one);
    expect(await told(one)).toEqual([`${admin.userId} ${NEEDS}`]);
    expect((await eventsOf(one)).every(({ status }) => status === 'delivered')).toBe(true);
  });

  it('is treated in the same way for a suspended account, and not for a locked one', async () => {
    const [suspended, locked] = [await bookingDoctor(harness, 'ncr-susp', 'ncr_susp'), await bookingDoctor(harness, 'ncr-lock', 'ncr_susp')];
    const desk = await receptionAt('ncr-desk-susp', suspended.hospitalId);
    const [first, second] = [await booked(suspended), await booked(locked)];
    await harness.prisma.user.update({ where: { email: suspended.email }, data: { status: 'SUSPENDED' } });
    await harness.prisma.user.update({ where: { email: locked.email }, data: { status: 'LOCKED' } });
    await drain(first);
    await drain(second);
    expect(await told(first)).toEqual([`${desk.userId} ${NEEDS}`]);
    expect((await noticesOf(second)).map(({ recipientId }) => recipientId)).toEqual([await userOf(locked)]);
  });
});

describe('an appointment that moved', () => {
  it('tells the doctor who has it now, and sends no email that waited for the one before', async () => {
    const [from, to] = [await bookingDoctor(harness, 'ncr-from', 'ncr_move'), await bookingDoctor(harness, 'ncr-to', 'ncr_move')];
    const desk = await receptionAt('ncr-desk-move', from.hospitalId);
    const one = await booked(from);
    await drain(one);
    const waiting = await queued(one, await userOf(from));

    await reassign(desk, one, to);
    await drain(one);
    const next = await queued(one, await userOf(to));
    const sent = await deliver();
    expect(sent).toContain(to.email);
    expect(sent).not.toContain(from.email);
    expect(await outcome(waiting)).toEqual({ status: 'skipped', error: 'appointment-reassigned' });
    expect(await outcome(next)).toMatchObject({ status: 'sent' });
  });

  it('moved twice before anything was made, tells only the last doctor', async () => {
    const [from, middle, last] = [
      await bookingDoctor(harness, 'ncr-3from', 'ncr_three'),
      await bookingDoctor(harness, 'ncr-3mid', 'ncr_three'),
      await bookingDoctor(harness, 'ncr-3last', 'ncr_three'),
    ];
    const desk = await receptionAt('ncr-desk-three', from.hospitalId);
    const one = await booked(from);
    await drain(one);
    await reassign(desk, one, middle);
    await reassign(desk, one, last);
    await drain(one);
    const people = (await noticesOf(one)).slice(1).map(({ recipientId }) => recipientId);
    expect(people).toEqual([await userOf(last)]);
  });

  it('tells the reception when the doctor it was given to leaves first', async () => {
    const [from, to] = [await bookingDoctor(harness, 'ncr-4from', 'ncr_four'), await bookingDoctor(harness, 'ncr-4to', 'ncr_four')];
    const desk = await receptionAt('ncr-desk-four', from.hospitalId);
    const one = await booked(from);
    await drain(one);
    await reassign(desk, one, to);
    await leaves(to);
    await drain(one);
    expect((await told(one)).filter((line) => line.endsWith(NEEDS))).toEqual([`${desk.userId} ${NEEDS}`]);
    expect((await noticesOf(one)).map(({ recipientId }) => recipientId)).not.toContain(await userOf(to));
  });
});

describe('an email that waits', () => {
  it('is not sent to a doctor who left, also when it failed before they did', async () => {
    const doctor = await bookingDoctor(harness, 'ncr-mail', 'ncr_mail');
    const one = await booked(doctor);
    await drain(one);
    const waiting = await queued(one, await userOf(doctor));
    expect(await deliver({ ok: false, error: 'relay-down' })).toContain(doctor.email);
    expect(await outcome(waiting)).toMatchObject({ status: 'pending' });

    await leaves(doctor);
    await harness.prisma.notificationDelivery.update({
      where: { id: waiting },
      data: { lastAttemptAt: new Date(Date.now() - 86_400_000) },
    });
    expect(await deliver()).not.toContain(doctor.email);
    expect(await outcome(waiting)).toEqual({ status: 'skipped', error: 'left-hospital' });
  });
});
