import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationDeliveryService } from '../src/modules/notifications/services/notification-delivery.service';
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
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * Owner decision, 2 January 2027: when a doctor leaves, reception gets one
 * notice with every appointment left, not one per appointment. Each case has a
 * hospital of its own.
 */
vi.setConfig({ testTimeout: 90_000 });

const TAG = 'ddn';
const TOPIC = 'hospital.doctor_departed';
const TITLE = 'A doctor left: appointments need attention';
const REASON = 'Contract ended';

let harness: AuthHarness;
let records: PatientRecord[];
let platform: string;
let used = 0;
let deliveryLock: DeliveryWorkerLock | undefined;

async function receptionAt(local: string, hospitalId: string): Promise<{ token: string; userId: string }> {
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

async function book(doctor: DoctorSession): Promise<{ reference: string; patient: PatientSession }> {
  const record = records[used]!;
  used += 1;
  const patient = await bookingPatient(harness, `ddn-p${String(used)}`, record.id);
  const slotId = await publishOne(doctor, futureAt(20 + used, '09:00'));
  const response = await bookSlot(patient, { slotId, reason: 'Private reason of the patient' });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return { reference: dataOf<{ id: string }>(response).id, patient };
}

const post = (path: string, body: object) =>
  request(harness.server).post(`/api/v1${path}`).set(as(platform)).send(body);

const employmentOf = (doctor: DoctorSession) =>
  harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, hospitalId: doctor.hospitalId },
    orderBy: { startedAt: 'desc' },
    select: { id: true },
  });

async function leave(doctor: DoctorSession): Promise<string> {
  const { id } = await employmentOf(doctor);
  const ended = await post(`/hospitals/${doctor.hospitalId}/doctor-employments/${id}/end`, { reason: REASON });
  expect(ended.status, JSON.stringify(ended.body)).toBeLessThan(300);
  return id;
}

async function drain(): Promise<void> {
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
}

const notices = (hospitalId: string) =>
  harness.prisma.notification.findMany({
    where: { hospitalId, title: TITLE },
    select: { recipientId: true, body: true, patientId: true, appointmentId: true },
  });
/** How the email of each notice ended, by recipient. */
async function emails(hospitalId: string): Promise<Record<string, string>> {
  // Before whatever other specs have queued: the queue is shared, and a run has an end.
  await harness.prisma.notificationDelivery.updateMany({
    where: { notification: { hospitalId, title: TITLE } },
    data: { createdAt: new Date(Date.UTC(2000, 0, 1)) },
  });
  await asJob(harness.app.get(NotificationDeliveryService)).run(100);
  const rows = await harness.prisma.notificationDelivery.findMany({
    where: { channel: 'EMAIL', notification: { hospitalId, title: TITLE } },
    select: { status: true, error: true, notification: { select: { recipientId: true } } },
  });
  return Object.fromEntries(rows.map((row) => [row.notification.recipientId, row.error ?? row.status]));
}
const events = (employmentId: string) =>
  harness.prisma.domainEvent.findMany({ where: { topic: TOPIC, dedupeKey: `${TOPIC}:${employmentId}` } });

beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('doctor-departure-notice');
  useServer(harness);
  records = await createPatientRecords(harness.prisma, TAG, 12);
  platform = (await seedAdminToken(harness, 'ddn-platform', { platform: true })).token;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await cleanupAdmins(harness);
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.prisma.staffMember.deleteMany({ where: { email: { endsWith: `@${harness.domain}` }, userId: null } });
  await harness.close();
}, 120_000);

describe('a doctor leaves a hospital', () => {
  it('tells each receptionist once, with every open appointment and no other', async () => {
    const doctor = await bookingDoctor(harness, 'ddn-doc1', 'ddn_many');
    const colleague = await bookingDoctor(harness, 'ddn-doc2', 'ddn_many');
    const first = await receptionAt('ddn-rec1', doctor.hospitalId);
    const second = await receptionAt('ddn-rec2', doctor.hospitalId);
    await seedAdminToken(harness, 'ddn-admin1', { hospitalId: doctor.hospitalId });
    const open = [await book(doctor), await book(doctor), await book(doctor)];
    const cancelled = await book(doctor);
    const other = await book(colleague);
    await harness.prisma.appointment.update({
      where: { publicId: cancelled.reference },
      data: { status: 'CANCELLED', cancelledReason: 'Synthetic' },
    });

    const employment = await leave(doctor);
    expect(await events(employment)).toHaveLength(1);
    await drain();
    // One of them leaves too before the email goes out.
    await harness.prisma.hospitalStaffAffiliation.updateMany({
      where: { staff: { userId: second.userId } },
      data: { endedAt: new Date() },
    });
    expect(await emails(doctor.hospitalId)).toEqual({ [first.userId]: 'sent', [second.userId]: 'left-hospital' });

    const sent = await notices(doctor.hospitalId);
    expect(sent.map((row) => row.recipientId).sort()).toEqual([first.userId, second.userId].sort());
    for (const { body, patientId, appointmentId } of sent) {
      expect(body).toContain('3 appointments still have this doctor');
      for (const { reference } of open) expect(body).toContain(`${reference} · `);
      expect(body).not.toContain(cancelled.reference);
      expect(body).not.toContain(other.reference);
      expect(body).not.toContain('Private reason');
      expect({ patientId, appointmentId }).toEqual({ patientId: null, appointmentId: null });
    }
    const filed = await harness.prisma.auditEvent.findMany({
      where: {
        eventType: 'hospital.doctor_departure_notified',
        hospitalId: doctor.hospitalId,
        payload: { path: ['doctorId'], equals: doctor.doctorId },
      },
      select: { payload: true },
    });
    expect(filed).toMatchObject([{ payload: { doctorId: doctor.doctorId, appointments: 3 } }]);

    // Reception reads it, finds each appointment by its reference, and hands it on.
    const feed = await request(harness.server).get('/api/v1/notifications').set(as(first.token));
    expect(JSON.stringify(feed.body)).toContain(open[0]!.reference);
    for (const { reference } of open) {
      const found = await request(harness.server).get(`/api/v1/admin/appointments?q=${reference}`).set(as(first.token));
      expect(found.status, JSON.stringify(found.body)).toBe(200);
      expect(JSON.stringify(found.body)).toContain(reference);
      const moved = await request(harness.server)
        .post(`/api/v1/admin/appointments/${reference}/reassign`)
        .set(as(first.token))
        .send({ doctorId: colleague.doctorId, reason: 'The doctor left' });
      expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    }
  });

  it('a transfer tells the hospital the doctor leaves, not the one they go to', async () => {
    const doctor = await bookingDoctor(harness, 'ddn-doc3', 'ddn_from');
    const there = await bookingDoctor(harness, 'ddn-doc4', 'ddn_to');
    const from = await receptionAt('ddn-rec3', doctor.hospitalId);
    await receptionAt('ddn-rec4', there.hospitalId);
    const { reference } = await book(doctor);
    const moved = await post(`/doctors/${doctor.doctorId}/transfer`, { toHospitalId: there.hospitalId, reason: REASON });
    expect(moved.status, JSON.stringify(moved.body)).toBeLessThan(300);
    await drain();
    expect(await notices(doctor.hospitalId)).toMatchObject([
      { recipientId: from.userId, body: expect.stringContaining(reference) as string },
    ]);
    expect(await notices(there.hospitalId)).toEqual([]);
  });

  it('tells nobody when nothing is left', async () => {
    const doctor = await bookingDoctor(harness, 'ddn-doc5', 'ddn_none');
    await receptionAt('ddn-rec5', doctor.hospitalId);
    const employment = await leave(doctor);
    await drain();
    expect(await events(employment)).toMatchObject([{ status: 'delivered' }]);
    expect(await notices(doctor.hospitalId)).toEqual([]);
  });

  it('without a receptionist the Hospital Admin hears it', async () => {
    const doctor = await bookingDoctor(harness, 'ddn-doc6', 'ddn_admin');
    const admin = await seedAdminToken(harness, 'ddn-admin2', { hospitalId: doctor.hospitalId });
    await book(doctor);
    await leave(doctor);
    await drain();
    expect((await notices(doctor.hospitalId)).map((row) => row.recipientId)).toEqual([admin.userId]);
    expect(await emails(doctor.hospitalId)).toEqual({ [admin.userId]: 'sent' });
  });

  it('with nobody to act it is kept and tried again, and arrives once somebody can', async () => {
    const doctor = await bookingDoctor(harness, 'ddn-doc7', 'ddn_nobody');
    const { reference } = await book(doctor);
    const employment = await leave(doctor);
    await drain();
    expect(await events(employment)).toMatchObject([{ status: 'pending', attempts: 1 }]);

    const late = await receptionAt('ddn-rec7', doctor.hospitalId);
    await vi.waitFor(
      async () => {
        await drain();
        expect(await notices(doctor.hospitalId)).toMatchObject([
          { recipientId: late.userId, body: expect.stringContaining(reference) as string },
        ]);
      },
      { timeout: 60_000, interval: 2_000 },
    );
  });
});
