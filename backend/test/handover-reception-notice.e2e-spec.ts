import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';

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
 * #449 step 1, with the owner's decisions of 2026-12-28.
 *
 *  - A handover tells the reception of the appointment's own hospital; with no
 *    reception account that can act, its Hospital Admin (N1); else nobody, and
 *    the doctor's answer says which.
 *  - They learn that a handover was requested, never the doctor's reason (N4),
 *    nor the patient's name.
 *  - The patient hears nothing until a new doctor is assigned.
 *
 * Each case uses a hospital of its own: other suites add reception accounts to
 * the shared fixture hospitals.
 */
vi.setConfig({ testTimeout: 60_000 });

const TAG = 'hrn';
const REASON = 'private-reason-of-the-doctor';
const TITLE = 'Handover requested';

interface Session {
  readonly token: string;
  readonly userId: string;
}
interface Booked {
  readonly doctor: DoctorSession;
  readonly patient: PatientSession;
  readonly reference: string;
  readonly startsAt: Date;
}
interface Resolution {
  readonly resolved: string[];
  readonly notified: number;
  readonly withoutNotice: string[];
  readonly clinicNotice: { id: string; to: string }[];
}

let harness: AuthHarness;
let records: PatientRecord[];
let used = 0;
let deliveryLock: DeliveryWorkerLock | undefined;

const as = (session: { token: string }) => ({ Authorization: `Bearer ${session.token}` });

async function receptionAt(local: string, hospitalId: string): Promise<Session> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  const user = await harness.prisma.user.update({
    where: { email },
    data: { roleId: role.id },
    select: { id: true },
  });
  await makeClinicalStaff(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: 'Medora123!', rememberMe: false });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: user.id };
}

async function booked(doctor: DoctorSession): Promise<Booked> {
  const record = records[used]!;
  used += 1;
  const patient = await bookingPatient(harness, `hrn-p${String(used)}`, record.id);
  const slotId = await publishOne(doctor, futureAt(200 + used, '09:00'));
  const response = await bookSlot(patient, { slotId, reason: 'Check-up' });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const reference = dataOf<{ id: string }>(response).id;
  const { startsAt } = await harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: reference },
    select: { startsAt: true },
  });
  return { doctor, patient, reference, startsAt };
}

async function blockFor(one: Booked): Promise<string> {
  const block = await request(harness.server)
    .post('/api/v1/me/time-off')
    .set(as(one.doctor))
    .send({
      from: new Date(one.startsAt.getTime() - 60_000).toISOString(),
      to: new Date(one.startsAt.getTime() + 60_000).toISOString(),
      kind: 'emergency-block',
      mode: 'block-new',
    });
  expect(block.status, JSON.stringify(block.body)).toBe(201);
  return dataOf<{ timeOff: { id: string } }>(block).timeOff.id;
}

async function handOver(one: Booked, block: string): Promise<Resolution> {
  const response = await request(harness.server)
    .post(`/api/v1/me/time-off/${block}/resolve`)
    .set(as(one.doctor))
    .send({ action: 'handover', confirmedCount: 1, reason: REASON });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return dataOf<Resolution>(response);
}

async function drain(): Promise<void> {
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
}

const noticesOf = (one: Booked, title = TITLE) =>
  harness.prisma.notification.findMany({
    where: { appointment: { publicId: one.reference }, title },
    select: { recipientId: true, body: true, hospitalId: true },
  });
const recipientsOf = async (one: Booked, title = TITLE) =>
  (await noticesOf(one, title)).map((row) => row.recipientId).sort();

beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('handover-reception-notice');
  useServer(harness);
  records = await createPatientRecords(harness.prisma, TAG, 7);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await cleanupAdmins(harness);
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.prisma.staffMember.deleteMany({
    where: { email: { endsWith: `@${harness.domain}` }, userId: null },
  });
  await harness.close();
}, 120_000);

describe('a hospital with reception accounts', () => {
  let doctor: DoctorSession;
  let colleague: DoctorSession;
  let first: Session;
  let second: Session;
  let suspended: Session;
  let revoked: Session;

  beforeAll(async () => {
    doctor = await bookingDoctor(harness, 'hrn-doc', 'hrn_reception');
    colleague = await bookingDoctor(harness, 'hrn-doc2', 'hrn_reception');
    first = await receptionAt('hrn-rec1', doctor.hospitalId);
    second = await receptionAt('hrn-rec2', doctor.hospitalId);
    suspended = await receptionAt('hrn-rec3', doctor.hospitalId);
    revoked = await receptionAt('hrn-rec4', doctor.hospitalId);
    await harness.prisma.user.update({ where: { id: suspended.userId }, data: { status: 'SUSPENDED' } });
    const permission = await harness.prisma.permission.findUniqueOrThrow({
      where: { code: 'appointments.reassign' },
    });
    await harness.prisma.userPermission.create({
      data: { userId: revoked.userId, permissionId: permission.id, allowed: false },
    });
    await harness.prisma.user.update({
      where: { id: revoked.userId },
      data: { authzVersion: { increment: 1 } },
    });
    // Neither is an audience while reception can act: the hospital's own
    // Admin, and the reception of another hospital.
    await seedAdminToken(harness, 'hrn-admin1', { hospitalId: doctor.hospitalId });
    const elsewhere = await bookingDoctor(harness, 'hrn-doc-other', 'hrn_other');
    await receptionAt('hrn-rec-other', elsewhere.hospitalId);
  }, 180_000);

  it('tells each active reception account that can act, once, and nobody else', async () => {
    const one = await booked(doctor);
    const result = await handOver(one, await blockFor(one));

    expect(result).toMatchObject({
      resolved: [one.reference],
      notified: 0,
      withoutNotice: [one.reference],
      clinicNotice: [{ id: one.reference, to: 'reception' }],
    });
    await drain();
    expect(await recipientsOf(one)).toEqual([first.userId, second.userId].sort());
  });

  it('asking again sends no second notice', async () => {
    const one = await booked(doctor);
    const block = await blockFor(one);
    await handOver(one, block);
    await drain();
    await handOver(one, block);
    await drain();
    expect(await noticesOf(one)).toHaveLength(2);
  });

  it('the reason reaches neither the event, the notice, the answer nor any page reception can open (N4)', async () => {
    const one = await booked(doctor);
    const result = await handOver(one, await blockFor(one));
    expect(JSON.stringify(result)).not.toContain(REASON);
    await drain();

    for (const notice of await noticesOf(one)) {
      expect(notice).toMatchObject({
        body: `Appointment ${one.reference}`,
        hospitalId: doctor.hospitalId,
      });
    }
    const event = await harness.prisma.domainEvent.findFirstOrThrow({
      where: { dedupeKey: { startsWith: `appointment.handover_requested:${one.reference}:` } },
      select: { payload: true },
    });
    expect(JSON.stringify(event.payload)).not.toContain(REASON);

    const feed = await request(harness.server).get('/api/v1/notifications?pageSize=50').set(as(first));
    expect(feed.status).toBe(200);
    expect(JSON.stringify(feed.body)).toContain(one.reference);
    expect(JSON.stringify(feed.body)).not.toContain(REASON);
    const { fullName } = await harness.prisma.patient.findUniqueOrThrow({
      where: { id: records[used - 1]!.id },
      select: { fullName: true },
    });
    expect(JSON.stringify(feed.body)).not.toContain(fullName);

    const book = await request(harness.server).get('/api/v1/admin/appointments').set(as(first));
    expect(book.status).toBe(200);
    expect(JSON.stringify(book.body)).toContain(one.reference);
    expect(JSON.stringify(book.body)).not.toContain(REASON);

    const detail = await request(harness.server).get(`/api/v1/appointments/${one.reference}`).set(as(first));
    expect([403, 404]).toContain(detail.status);
    expect(JSON.stringify(detail.body)).not.toContain(REASON);

    // It stays in the doctor's own history.
    const own = await request(harness.server).get(`/api/v1/appointments/${one.reference}`).set(as(doctor));
    expect(JSON.stringify(own.body)).toContain(REASON);
  });

  it('the patient hears nothing at the request, and once after reception assigns a new doctor', async () => {
    const one = await booked(doctor);
    await handOver(one, await blockFor(one));
    await drain();
    expect(await recipientsOf(one)).not.toContain(one.patient.userId);

    const reassigned = await request(harness.server)
      .post(`/api/v1/admin/appointments/${one.reference}/reassign`)
      .set(as(first))
      .set('Idempotency-Key', randomUUID())
      .send({ doctorId: colleague.doctorId, reason: 'Handover' });
    expect(reassigned.status, JSON.stringify(reassigned.body)).toBe(200);
    await drain();

    const told = await recipientsOf(one, 'Appointment reassigned');
    expect(told.filter((id) => id === one.patient.userId)).toHaveLength(1);
    expect(told).toHaveLength(2);
  });
});

describe('a hospital where no reception account can act (N1)', () => {
  it('tells its Hospital Admin, and no Platform Admin or other hospital’s Admin', async () => {
    const doctor = await bookingDoctor(harness, 'hrn-doc-adm', 'hrn_admin_only');
    const ended = await receptionAt('hrn-rec-ended', doctor.hospitalId);
    await harness.prisma.hospitalStaffAffiliation.updateMany({
      where: { staff: { userId: ended.userId } },
      data: { endedAt: new Date() },
    });
    const admin = await seedAdminToken(harness, 'hrn-admin2', { hospitalId: doctor.hospitalId });
    await seedAdminToken(harness, 'hrn-platform', { platform: true });

    const one = await booked(doctor);
    const result = await handOver(one, await blockFor(one));
    expect(result.clinicNotice).toEqual([{ id: one.reference, to: 'hospital-admin' }]);
    await drain();
    expect(await recipientsOf(one)).toEqual([admin.userId]);
  });

  it('without an Admin either, tells nobody and says so', async () => {
    const doctor = await bookingDoctor(harness, 'hrn-doc-none', 'hrn_nobody');
    const one = await booked(doctor);
    const result = await handOver(one, await blockFor(one));
    expect(result.clinicNotice).toEqual([{ id: one.reference, to: 'nobody' }]);
    await drain();
    expect(await noticesOf(one)).toEqual([]);
  });
});
