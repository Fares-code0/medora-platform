import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { maskMrn, maskName, maskPhone } from '../src/shared/phi';
import { PatientBookingRepository } from '../src/modules/appointments/repositories/patient-booking.repository';

import {
  asJob,
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  makeClinicalStaff,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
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
import { cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * Owner decisions D6 and D7 for the clinic's reschedule-request queue.
 *
 *  - D6: only the appointment's doctor and reception staff of the doctor's
 *    hospital (an active affiliation) may list, approve and reject; a
 *    hospital admin is refused even holding the capability by override.
 *  - D7: a request lapses 48 hours after it was filed (stored `superseded` /
 *    `expired`): approve and reject are `409 request_expired`, a sweep job
 *    retires it, a new request is allowed afterwards, and the clinic's
 *    doctor and reception are notified when one is filed.
 */
vi.setConfig({ testTimeout: 120_000 });

const STAFF = '/api/v1/appointments';
const ME = '/api/v1/me/appointments';
const HOUR = 3_600_000;
const TAG = 'rrq';
const NOTE = 'secret-free-text-note';

let harness: AuthHarness;
let doctorA: DoctorSession; // hospital a
let doctorA2: DoctorSession; // hospital a, a second doctor
let doctorC: DoctorSession; // hospital b
let receptionA: Session;
let receptionB: Session;
let receptionEnded: Session;
let receptionRevoked: Session;
let adminA: Session;
let records: PatientRecord[];
let nextRecord = 0;
let day = 70;

interface Session {
  readonly token: string;
  readonly userId: string;
}

interface RequestView {
  id: string;
  status: string;
  decisionReason: string | null;
  hospital?: { id: string; name: string; timezone: string };
  doctor?: { id: string };
  patient?: { id: string; name: string; mrn: string; phone: string };
}

const as = (session: { token: string }) => ({ Authorization: `Bearer ${session.token}` });

async function stuff(local: string, hospitalId: string): Promise<Session> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: role.id } });
  await makeClinicalStaff(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: 'Medora123!', rememberMe: false });
  const user = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: user.id };
}

async function manageOwn(userId: string, allowed: boolean): Promise<void> {
  const permission = await harness.prisma.permission.findUniqueOrThrow({ where: { code: 'appointments.manageOwn' } });
  await harness.prisma.userPermission.upsert({
    where: { userId_permissionId: { userId, permissionId: permission.id } },
    create: { userId, permissionId: permission.id, allowed },
    update: { allowed },
  });
  await harness.prisma.user.update({ where: { id: userId }, data: { authzVersion: { increment: 1 } } });
}

// This file calls NotificationDispatchService.drain(), which claims every
// pending outbox row: it holds the delivery-worker lock like every other
// draining spec (test/support/delivery-worker-lock.ts), so its drains cannot
// claim another file's events mid-assertion (#257).
let deliveryLock: DeliveryWorkerLock | undefined;

// Registered first: acquired before setup, and (after-hooks run in reverse)
// released last, after this file's cleanup.
beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);
afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('reschedule-request-queue');
  useServer(harness);
  doctorA = await bookingDoctor(harness, 'rrq-a', 'a');
  doctorA2 = await bookingDoctor(harness, 'rrq-a2', 'a');
  doctorC = await bookingDoctor(harness, 'rrq-c', 'b');
  records = await createPatientRecords(harness.prisma, TAG, 24);
  receptionA = await stuff('rrq-rec-a', doctorA.hospitalId);
  receptionB = await stuff('rrq-rec-b', doctorC.hospitalId);
  receptionEnded = await stuff('rrq-rec-ended', doctorA.hospitalId);
  receptionRevoked = await stuff('rrq-rec-revoked', doctorA.hospitalId);
  await harness.prisma.hospitalStaffAffiliation.updateMany({
    where: { staff: { userId: receptionEnded.userId } },
    data: { endedAt: new Date() },
  });
  await manageOwn(receptionRevoked.userId, false);
  // Re-login so the ended / revoked tokens carry no stale permissions.
  const admin = await seedAdminToken(harness, 'rrq-admin', { hospitalId: doctorA.hospitalId });
  adminA = { token: admin.token, userId: admin.userId };
  await manageOwn(adminA.userId, true);
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await cleanupAdmins(harness);
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.prisma.staffMember.deleteMany({
    where: { email: { endsWith: `@${harness.domain}` }, userId: null },
  });
  await harness.close();
}, 180_000);

interface Case {
  readonly patient: PatientSession;
  readonly reference: string;
  readonly requestId: string;
  readonly appointmentId: string;
  readonly requestedSlot: string;
}

/** A confirmed appointment of `doctor` and a pending reschedule request against it. */
async function filed(doctor: DoctorSession = doctorA): Promise<Case> {
  const record = records[nextRecord]!;
  nextRecord += 1;
  const patient = await bookingPatient(harness, `rrq-p${String(nextRecord)}`, record.id);
  day += 1;
  const slot = await publishOne(doctor, futureAt(day, '09:00'));
  const booked = await bookSlot(patient, { slotId: slot, reason: 'Check-up' });
  expect(booked.status, JSON.stringify(booked.body)).toBe(201);
  const reference = dataOf<{ id: string }>(booked).id;
  const confirmed = await request(harness.server).post(`${STAFF}/${reference}/approve`).set(as(doctor));
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
  const requestedSlot = await publishOne(doctor, futureAt(day, '11:00'));
  const response = await request(harness.server)
    .post(`${ME}/${reference}/reschedule-requests`)
    .set(as(patient))
    .set('Idempotency-Key', randomUUID())
    .send({ slotId: requestedSlot, note: NOTE });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const appointment = await harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: reference },
    select: { id: true },
  });
  return {
    patient,
    reference,
    requestId: dataOf<RequestView>(response).id,
    appointmentId: appointment.id,
    requestedSlot,
  };
}

const approve = (who: { token: string }, id: string) =>
  request(harness.server).post(`${STAFF}/reschedule-requests/${id}/approve`).set(as(who));
const reject = (who: { token: string }, id: string) =>
  request(harness.server)
    .post(`${STAFF}/reschedule-requests/${id}/reject`)
    .set(as(who))
    .send({ reason: 'Not possible that day' });
const queue = (who: { token: string }, status = 'pending') =>
  request(harness.server).get(`${STAFF}/reschedule-requests?status=${status}&pageSize=100`).set(as(who));
const queueItems = (response: { body: unknown }): RequestView[] =>
  dataOf<{ items: RequestView[] }>(response).items;

async function row(id: string) {
  return harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id } });
}

async function age(id: string, hours: number, extraMinutes = 0): Promise<void> {
  await harness.prisma.appointmentRescheduleRequest.update({
    where: { id },
    data: { createdAt: new Date(Date.now() - hours * HOUR - extraMinutes * 60_000) },
  });
}

describe('D6 — who may answer', () => {
  it('the appointment’s doctor lists and approves (unchanged scope)', async () => {
    const one = await filed();
    const listed = await queue(doctorA);
    expect(listed.status).toBe(200);
    const items = queueItems(listed);
    expect(items.map((item) => item.id)).toContain(one.requestId);
    expect(items.find((item) => item.id === one.requestId)?.hospital?.timezone).toEqual(expect.any(String));

    const approved = await approve(doctorA, one.requestId);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((await row(one.requestId)).status).toBe('approved');
  });

  it('the doctor reads the patient in the clear; reception reads the same row masked', async () => {
    const one = await filed();
    const patient = await harness.prisma.patient.findFirstOrThrow({
      where: { appointments: { some: { id: one.appointmentId } } },
      select: { publicId: true, fullName: true, mrn: true, phone: true },
    });
    const snapshotFor = async (who: { token: string }, status = 'pending') => {
      const response = await queue(who, status);
      expect(response.status).toBe(200);
      const found = queueItems(response).find((item) => item.id === one.requestId);
      return { body: JSON.stringify(response.body), snapshot: found?.patient };
    };

    expect((await snapshotFor(doctorA)).snapshot).toMatchObject({
      id: patient.publicId,
      name: patient.fullName,
      mrn: patient.mrn,
      phone: patient.phone,
    });

    const check = async (status: string) => {
      const { body, snapshot } = await snapshotFor(receptionA, status);
      expect(snapshot).toMatchObject({
        id: patient.publicId,
        name: maskName(patient.fullName),
        mrn: maskMrn(patient.mrn),
        phone: maskPhone(patient.phone),
      });
      for (const clear of [patient.fullName, patient.mrn, patient.phone]) expect(body).not.toContain(clear);
    };
    await check('pending');

    const answered = await approve(receptionA, one.requestId);
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    for (const clear of [patient.fullName, patient.mrn, patient.phone]) {
      expect(JSON.stringify(answered.body)).not.toContain(clear);
    }
    await check('approved');

    // Another hospital's desk has no row at all, masked or not.
    expect((await snapshotFor(receptionB)).snapshot).toBeUndefined();
  });

  it('reception at the doctor’s hospital lists, approves and rejects', async () => {
    const first = await filed();
    const second = await filed();

    const listed = await queue(receptionA);
    expect(listed.status, JSON.stringify(listed.body)).toBe(200);
    const ids = queueItems(listed).map((item) => item.id);
    expect(ids).toEqual(expect.arrayContaining([first.requestId, second.requestId]));

    const approved = await approve(receptionA, first.requestId);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(dataOf<RequestView>(approved).status).toBe('approved');
    const moved = await harness.prisma.appointment.findUniqueOrThrow({ where: { id: first.appointmentId } });
    expect(moved.status).toBe('RESCHEDULED');
    expect(moved.publishedSlotId).toBe(first.requestedSlot);
    expect(moved.doctorId).toBe(doctorA.doctorId);

    const rejected = await reject(receptionA, second.requestId);
    expect(rejected.status, JSON.stringify(rejected.body)).toBe(200);
    expect((await row(second.requestId)).status).toBe('rejected');
  });

  it('approved / rejected outbox payloads carry the appointment’s doctor and the hospital timezone (M1)', async () => {
    const one = await filed();
    const two = await filed();
    await approve(receptionA, one.requestId);
    await reject(receptionA, two.requestId);

    for (const [topic, id] of [
      ['appointment.reschedule_request.approved', one.requestId],
      ['appointment.reschedule_request.rejected', two.requestId],
    ] as const) {
      const event = await harness.prisma.domainEvent.findUniqueOrThrow({ where: { dedupeKey: `${topic}:${id}` } });
      const payload = event.payload as Record<string, unknown>;
      expect(payload['timezone'], topic).toEqual(expect.any(String));
      expect(payload['doctorId'], topic).toBe(doctorA.doctorId);
    }
  });

  it('reception at another hospital sees nothing and gets 404 on approve / reject', async () => {
    const one = await filed();
    const listed = await queue(receptionB);
    expect(listed.status).toBe(200);
    expect(queueItems(listed).map((item) => item.id)).not.toContain(one.requestId);
    expect((await approve(receptionB, one.requestId)).status).toBe(404);
    expect((await reject(receptionB, one.requestId)).status).toBe(404);
    expect((await row(one.requestId)).status).toBe('pending');
  });

  it('a doctor of another hospital gets 404', async () => {
    const one = await filed();
    expect((await approve(doctorC, one.requestId)).status).toBe(404);
    expect((await reject(doctorC, one.requestId)).status).toBe(404);
    expect(queueItems(await queue(doctorC)).map((item) => item.id)).not.toContain(one.requestId);
  });

  it('another doctor of the same hospital gets 404 (the doctor scope is unchanged)', async () => {
    const one = await filed();
    expect((await approve(doctorA2, one.requestId)).status).toBe(404);
  });

  it('reception whose affiliation ended is refused', async () => {
    const one = await filed();
    // Deterministic: ending the affiliation does not revoke the session (the
    // token stays valid, so never 401); the route's clinical-standing gate
    // refuses the request itself.
    for (const response of [await queue(receptionEnded), await approve(receptionEnded, one.requestId)]) {
      expect(response.status, JSON.stringify(response.body)).toBe(403);
      expect(errorBody(response).code).toBe('clinical_standing_required');
    }
    expect((await row(one.requestId)).status).toBe('pending');
  });

  it('reception without the capability is refused', async () => {
    const one = await filed();
    expect((await queue(receptionRevoked)).status).toBe(403);
    expect((await approve(receptionRevoked, one.requestId)).status).toBe(403);
  });

  it('a hospital admin is refused even with appointments.manageOwn granted by override', async () => {
    const one = await filed();
    const listed = await queue(adminA);
    expect(listed.status).toBe(403);
    expect(errorBody(listed).code).toBe('forbidden');
    const approved = await approve(adminA, one.requestId);
    expect(approved.status).toBe(403);
    expect(errorBody(approved).code).toBe('forbidden');
    const rejected = await reject(adminA, one.requestId);
    expect(rejected.status).toBe(403);
    expect(errorBody(rejected).code).toBe('forbidden');
    expect((await row(one.requestId)).status).toBe('pending');
  });

  it('a bare GET answers the page envelope (page 1, size 20); page is bounded', async () => {
    const bare = await request(harness.server).get(`${STAFF}/reschedule-requests`).set(as(doctorA));
    expect(bare.status).toBe(200);
    const body = dataOf<{ items: unknown[]; page: number; pageSize: number; totalItems: number; totalPages: number }>(bare);
    expect(Array.isArray(body)).toBe(false);
    expect(Object.keys(body).sort()).toEqual(['items', 'page', 'pageSize', 'totalItems', 'totalPages']);
    expect(body.items).toBeInstanceOf(Array);
    expect(body.page).toBe(1);
    expect(body.pageSize).toBe(20);
    expect(body.items.length).toBeLessThanOrEqual(20);
    expect(body.totalPages).toBe(Math.ceil(body.totalItems / 20));
    const paged = await request(harness.server).get(`${STAFF}/reschedule-requests?page=1`).set(as(doctorA));
    expect(dataOf<{ items: unknown[]; pageSize: number }>(paged).pageSize).toBe(20);
    expect((await request(harness.server).get(`${STAFF}/reschedule-requests?page=10001`).set(as(doctorA))).status).toBe(422);
    expect((await request(harness.server).get(`${STAFF}/reschedule-requests?pageSize=101`).set(as(doctorA))).status).toBe(422);
  });
});

describe('D7 — the 48-hour expiry', () => {
  it('47h59 is still answerable; 48h01 is expired (approve and reject → 409 request_expired)', async () => {
    const fresh = await filed();
    await age(fresh.requestId, 47, 59);
    expect(queueItems(await queue(doctorA)).map((item) => item.id)).toContain(fresh.requestId);
    const ok = await approve(doctorA, fresh.requestId);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);

    const lapsedApprove = await filed();
    await age(lapsedApprove.requestId, 48, 1);
    const refused = await approve(receptionA, lapsedApprove.requestId);
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(errorBody(refused).code).toBe('request_expired');
    const stored = await row(lapsedApprove.requestId);
    expect(stored.status).toBe('superseded');
    expect(stored.decisionReason).toBe('expired');
    expect(stored.decidedAt).not.toBeNull();
    const untouched = await harness.prisma.appointment.findUniqueOrThrow({ where: { id: lapsedApprove.appointmentId } });
    expect(untouched.status).toBe('CONFIRMED');

    const lapsedReject = await filed();
    await age(lapsedReject.requestId, 48, 1);
    const refusedReject = await reject(doctorA, lapsedReject.requestId);
    expect(refusedReject.status).toBe(409);
    expect(errorBody(refusedReject).code).toBe('request_expired');
    expect((await row(lapsedReject.requestId)).decisionReason).toBe('expired');

    // A second answer to an already-retired request reads the same.
    const again = await approve(doctorA, lapsedReject.requestId);
    expect(again.status).toBe(409);
    expect(errorBody(again).code).toBe('request_expired');
  });

  it('the sweep expires lapsed requests, spares younger ones, and is idempotent', async () => {
    const young = await filed();
    const old = await filed();
    await age(young.requestId, 47, 59);
    await age(old.requestId, 48, 1);
    const sweeper = asJob(harness.app.get(PatientBookingRepository));

    // Scoped to this case's own requests: other e2e files file and age
    // requests in parallel, and a global sweep would count (and retire) theirs.
    const mine = [young.requestId, old.requestId];
    const first = await sweeper.sweepRequests(500, mine);
    expect(first.expired).toBe(1);
    const retired = await row(old.requestId);
    expect(retired.status).toBe('superseded');
    expect(retired.decisionReason).toBe('expired');
    expect((await row(young.requestId)).status).toBe('pending');

    const second = await sweeper.sweepRequests(500, mine);
    expect(second.expired).toBe(0);
    const after = await row(old.requestId);
    expect(after.decidedAt?.getTime()).toBe(retired.decidedAt?.getTime());
    expect((await row(young.requestId)).status).toBe('pending');
  });

  it('a bounded sweep reaches a stale row (withdrawn slot) behind more live rows than the batch', async () => {
    const live = [await filed(), await filed()];
    const stale = await filed();
    // Stale for a reason other than age: its requested slot was withdrawn.
    await harness.prisma.publishedSlot.update({ where: { id: stale.requestedSlot }, data: { withdrawnAt: new Date() } });
    const sweeper = asJob(harness.app.get(PatientBookingRepository));

    // Batch of 1, several live rows older than the stale one: the candidates are
    // the stale rows themselves, not "the oldest pending", so one run retires it.
    // Scoped to this case's three requests, so no other file's stale rows compete
    // for the single slot.
    await sweeper.sweepRequests(1, [...live.map((one) => one.requestId), stale.requestId]);
    const retired = await row(stale.requestId);
    expect(retired.status).toBe('superseded');
    for (const one of live) expect((await row(one.requestId)).status).toBe('pending');
  });

  it('shows an expired request as superseded to the patient and the staff, and refuses to withdraw it', async () => {
    const one = await filed();
    await age(one.requestId, 49);
    await asJob(harness.app.get(PatientBookingRepository)).sweepRequests(500, [one.requestId]);

    const patientView = await request(harness.server)
      .get(`${ME}/${one.reference}/reschedule-requests`)
      .set(as(one.patient));
    const seen = dataOf<RequestView[]>(patientView).find((item) => item.id === one.requestId);
    expect(seen?.status).toBe('superseded');
    expect(seen?.decisionReason).toBe('expired');

    const staff = queueItems(await queue(receptionA, 'superseded'));
    expect(staff.find((item) => item.id === one.requestId)?.decisionReason).toBe('expired');

    const withdrawn = await request(harness.server)
      .post(`/api/v1/me/reschedule-requests/${one.requestId}/withdraw`)
      .set(as(one.patient));
    expect(withdrawn.status).toBe(409);
    expect(errorBody(withdrawn).code).toBe('request_expired');
  });

  it('expires a lapsed pending request without any read or job, so a new request is allowed', async () => {
    const one = await filed();
    await age(one.requestId, 48, 5);

    // No GET, no sweep: the create path itself retires the lapsed row.
    const replacement = await request(harness.server)
      .post(`${ME}/${one.reference}/reschedule-requests`)
      .set(as(one.patient))
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: await publishOne(doctorA, futureAt(day, '15:00')) });
    expect(replacement.status, JSON.stringify(replacement.body)).toBe(201);
    expect((await row(one.requestId)).decisionReason).toBe('expired');
    expect((await row(dataOf<RequestView>(replacement).id)).status).toBe('pending');
  });
});

describe('D7 — notifying the clinic of a new request', () => {
  it('tells the doctor and reception of that hospital, no one else, once', async () => {
    const one = await filed();
    const dispatch = asJob(harness.app.get(NotificationDispatchService));
    // `drain` claims at most one batch of the table's oldest pending events.
    for (let round = 0; round < 40; round += 1) {
      if ((await dispatch.drain()).claimed === 0) break;
    }
    await dispatch.drain();

    const heard = async (userId: string) =>
      harness.prisma.notification.findMany({ where: { recipientId: userId, appointmentId: one.appointmentId } });
    const doctorUser = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctorA.doctorId },
      select: { userId: true },
    });
    const outsiderDoctor = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctorC.doctorId },
      select: { userId: true },
    });

    const toDoctor = (await heard(doctorUser.userId)).filter((n) => n.title === 'Reschedule request');
    const toReception = (await heard(receptionA.userId)).filter((n) => n.title === 'Reschedule request');
    expect(toDoctor).toHaveLength(1);
    expect(toReception).toHaveLength(1);
    expect(toReception[0]!.body).toContain(one.reference);
    expect(toReception[0]!.body).not.toContain(NOTE);
    expect(toReception[0]!.hospitalId).toBe(doctorA.hospitalId);

    for (const outsider of [
      receptionB.userId,
      receptionEnded.userId,
      receptionRevoked.userId,
      adminA.userId,
      outsiderDoctor.userId,
    ]) {
      expect(await heard(outsider), outsider).toHaveLength(0);
    }

    const events = await harness.prisma.domainEvent.count({
      where: { dedupeKey: `appointment.reschedule_request.created:${one.requestId}` },
    });
    expect(events).toBe(1);
  });
});
