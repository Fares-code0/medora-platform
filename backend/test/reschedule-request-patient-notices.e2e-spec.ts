import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { PatientBookingRepository } from '../src/modules/appointments/repositories/patient-booking.repository';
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
 * #75 (ADR-061 §2 item 4, owner decision A): the patient gets an in-app
 * notice when a reschedule request expires or is superseded — once per
 * request per transition — and #83: the staff queue GET writes nothing.
 *
 * Push has no adapter yet (#82); only the in-app notice is asserted.
 * Every assertion is keyed to this file's own requests and users: the sweep
 * and the outbox drain are global.
 */
vi.setConfig({ testTimeout: 120_000 });

const STAFF = '/api/v1/appointments';
const ME = '/api/v1/me/appointments';
const HOUR = 3_600_000;
const TAG = 'rpn';
const NOTE = 'secret-free-text-note';
const EXPIRED = 'Reschedule request expired';
const CLOSED = 'Reschedule request closed';

let harness: AuthHarness;
let doctorA: DoctorSession;
let receptionA: { token: string; userId: string };
let records: PatientRecord[];
let nextRecord = 0;
let day = 120;

const as = (session: { token: string }) => ({ Authorization: `Bearer ${session.token}` });

interface Case {
  readonly patient: PatientSession;
  readonly reference: string;
  readonly requestId: string;
  readonly appointmentId: string;
  readonly requestedSlot: string;
}

async function filed(): Promise<Case> {
  const record = records[nextRecord]!;
  nextRecord += 1;
  const patient = await bookingPatient(harness, `rpn-p${String(nextRecord)}`, record.id);
  day += 1;
  const slot = await publishOne(doctorA, futureAt(day, '09:00'));
  const booked = await bookSlot(patient, { slotId: slot, reason: 'Check-up' });
  expect(booked.status, JSON.stringify(booked.body)).toBe(201);
  const reference = dataOf<{ id: string }>(booked).id;
  const confirmed = await request(harness.server).post(`${STAFF}/${reference}/approve`).set(as(doctorA));
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(200);
  const requestedSlot = await publishOne(doctorA, futureAt(day, '11:00'));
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
    requestId: dataOf<{ id: string }>(response).id,
    appointmentId: appointment.id,
    requestedSlot,
  };
}

const row = (id: string) => harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id } });
const queue = (who: { token: string }, status = 'pending') =>
  request(harness.server).get(`${STAFF}/reschedule-requests?status=${status}&pageSize=100`).set(as(who));
const queueItems = <T>(response: { body: unknown }): T[] => dataOf<{ items: T[] }>(response).items;

async function age(id: string, hours: number): Promise<void> {
  await harness.prisma.appointmentRescheduleRequest.update({
    where: { id },
    data: { createdAt: new Date(Date.now() - hours * HOUR - 60_000) },
  });
}

/** Runs the sweep over `id` only, asserts it is retired, then once more (idempotent). */
async function sweepUntilRetired(id: string): Promise<void> {
  // Restricted to this request: the real sweep code, but never another
  // spec's rows (files share one database and run in parallel).
  const sweeper = asJob(harness.app.get(PatientBookingRepository));
  await sweeper.sweepRequests(500, [id]);
  expect((await row(id)).status).toBe('superseded');
  await sweeper.sweepRequests(500, [id]);
}

async function drain(): Promise<void> {
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  for (let round = 0; round < 60; round += 1) if ((await dispatch.drain()).claimed === 0) break;
  await dispatch.drain();
}

const noticesFor = (userId: string, appointmentId: string) =>
  harness.prisma.notification.findMany({
    where: { recipientId: userId, appointmentId, title: { in: [EXPIRED, CLOSED] } },
  });

const eventCount = (topic: string, requestId: string) =>
  harness.prisma.domainEvent.count({ where: { dedupeKey: `${topic}:${requestId}` } });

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
  harness = await createAuthHarness('reschedule-request-patient-notices');
  useServer(harness);
  doctorA = await bookingDoctor(harness, 'rpn-a', 'a');
  records = await createPatientRecords(harness.prisma, TAG, 20);
  const email = testEmail('rpn-rec-a');
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'reception' } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: role.id } });
  await makeClinicalStaff(harness.prisma, email, doctorA.hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: 'Medora123!', rememberMe: false });
  const user = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  receptionA = { token: dataOf<{ accessToken: string }>(login).accessToken, userId: user.id };
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.prisma.staffMember.deleteMany({
    where: { email: { endsWith: `@${harness.domain}` }, userId: null },
  });
  await harness.close();
}, 180_000);

describe('#75 — the patient is told when a request expires or is superseded', () => {
  it('an expired request: exactly one in-app notice, however often the sweep and the drain run', async () => {
    const one = await filed();
    const bystander = await filed();
    await age(one.requestId, 48);

    await sweepUntilRetired(one.requestId);
    await drain();
    await drain();

    expect((await row(one.requestId)).decisionReason).toBe('expired');
    const notices = await noticesFor(one.patient.userId, one.appointmentId);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.title).toBe(EXPIRED);
    expect(notices[0]!.body).toContain(one.reference);
    expect(notices[0]!.body).not.toContain(NOTE);
    expect(await eventCount('appointment.reschedule_request.expired', one.requestId)).toBe(1);

    // Nobody else hears it: not the other patient (whose request is live), not the clinic.
    expect(await noticesFor(bystander.patient.userId, bystander.appointmentId)).toHaveLength(0);
    expect(await noticesFor(bystander.patient.userId, one.appointmentId)).toHaveLength(0);
    expect(await noticesFor(receptionA.userId, one.appointmentId)).toHaveLength(0);
    const doctorUser = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctorA.doctorId },
      select: { userId: true },
    });
    expect(await noticesFor(doctorUser.userId, one.appointmentId)).toHaveLength(0);
    expect((await row(bystander.requestId)).status).toBe('pending');
  });

  it('an expiry found by an explicit action (approve) is announced once too', async () => {
    const one = await filed();
    await age(one.requestId, 49);
    const refused = await request(harness.server)
      .post(`${STAFF}/reschedule-requests/${one.requestId}/approve`)
      .set(as(doctorA));
    expect(refused.status).toBe(409);
    expect((await row(one.requestId)).decisionReason).toBe('expired');
    await asJob(harness.app.get(PatientBookingRepository)).sweepRequests(500, [one.requestId]);
    await drain();
    await drain();
    expect(await noticesFor(one.patient.userId, one.appointmentId)).toHaveLength(1);
    expect(await eventCount('appointment.reschedule_request.expired', one.requestId)).toBe(1);
  });

  it('a request superseded by the sweep (requested slot withdrawn): one notice', async () => {
    const one = await filed();
    await harness.prisma.publishedSlot.update({ where: { id: one.requestedSlot }, data: { withdrawnAt: new Date() } });

    await sweepUntilRetired(one.requestId);
    await drain();
    await drain();

    expect((await row(one.requestId)).decisionReason).toBeNull();
    const notices = await noticesFor(one.patient.userId, one.appointmentId);
    expect(notices.map((n) => n.title)).toEqual([CLOSED]);
    expect(notices[0]!.body).toContain(one.reference);
    expect(notices[0]!.body).not.toContain(NOTE);
    expect(await eventCount('appointment.reschedule_request.superseded', one.requestId)).toBe(1);
    expect(await eventCount('appointment.reschedule_request.expired', one.requestId)).toBe(0);
  });

  it('a request superseded in the doctor’s slot withdrawal: one notice, written in that transaction', async () => {
    const one = await filed();
    const withdrawn = await request(harness.server)
      .delete(`/api/v1/me/published-slots/${one.requestedSlot}`)
      .set(as(doctorA));
    expect(withdrawn.status, JSON.stringify(withdrawn.body)).toBe(200);
    expect(await eventCount('appointment.reschedule_request.superseded', one.requestId)).toBe(1);
    await drain();
    await drain();
    expect((await noticesFor(one.patient.userId, one.appointmentId)).map((n) => n.title)).toEqual([CLOSED]);
    // The sweep finds nothing left to retire for it.
    await asJob(harness.app.get(PatientBookingRepository)).sweepRequests(500, [one.requestId]);
    await drain();
    expect(await noticesFor(one.patient.userId, one.appointmentId)).toHaveLength(1);
  });

  it('an approved request is never announced as expired or closed', async () => {
    const one = await filed();
    const approved = await request(harness.server)
      .post(`${STAFF}/reschedule-requests/${one.requestId}/approve`)
      .set(as(doctorA));
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    await asJob(harness.app.get(PatientBookingRepository)).sweepRequests(500, [one.requestId]);
    await drain();
    expect(await noticesFor(one.patient.userId, one.appointmentId)).toHaveLength(0);
    expect(await eventCount('appointment.reschedule_request.superseded', one.requestId)).toBe(0);
  });
});

/**
 * #265 Q3-B and Q4-B (owner decision, 2026-12-23): a cancellation says so
 * once, or not at all to the patient who made it. "Request closed" beside it
 * read as though something else had ended. Every other supersession keeps it.
 */
describe('#265 — a cancelled appointment does not also announce its request as closed', () => {
  const SILENT = 'appointment.reschedule_request.closed_by_cancellation';

  /** Every notice the patient has about the appointment since it was confirmed. */
  async function noticesSince(one: Case): Promise<string[]> {
    await drain();
    await drain();
    const rows = await harness.prisma.notification.findMany({
      where: { recipientId: one.patient.userId, appointmentId: one.appointmentId },
      select: { title: true },
    });
    return rows.map((notice) => notice.title).filter((title) => title !== 'Appointment confirmed');
  }

  /** The request is retired and the closure recorded exactly once, whoever is told. */
  async function expectClosedQuietly(one: Case): Promise<void> {
    expect((await row(one.requestId)).status).toBe('superseded');
    expect(await eventCount(SILENT, one.requestId)).toBe(1);
    expect(await eventCount('appointment.reschedule_request.superseded', one.requestId)).toBe(0);
    const event = await harness.prisma.domainEvent.findFirstOrThrow({
      where: { dedupeKey: `${SILENT}:${one.requestId}` },
      select: { status: true, payload: true },
    });
    expect(event.status).toBe('delivered');
    expect(JSON.stringify(event.payload)).not.toContain(NOTE);
  }

  const statusOf = async (one: Case) =>
    (await harness.prisma.appointment.findUniqueOrThrow({ where: { id: one.appointmentId }, select: { status: true } }))
      .status;

  it('the patient cancels: no notice to them, and the clinic is still told', async () => {
    const one = await filed();
    const cancelled = await request(harness.server)
      .post(`${ME}/${one.reference}/cancel`)
      .set(as(one.patient))
      .set('Idempotency-Key', randomUUID())
      .send({ reasonCode: 'schedule_conflict' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    expect(await noticesSince(one)).toEqual([]);
    expect(await statusOf(one)).toBe('CANCELLED');
    await expectClosedQuietly(one);
    const clinic = await harness.prisma.notification.findMany({
      where: { appointmentId: one.appointmentId, title: 'Appointment cancelled by the patient' },
    });
    expect(clinic).toHaveLength(1);
    expect(clinic[0]?.recipientId).not.toBe(one.patient.userId);
  });

  it('the doctor cancels: the cancellation notice, and only that', async () => {
    const one = await filed();
    const cancelled = await request(harness.server)
      .post(`${STAFF}/${one.reference}/cancel`)
      .set(as(doctorA))
      .send({ reason: 'Clinic closed' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    expect(await noticesSince(one)).toEqual(['Appointment cancelled']);
    expect(await statusOf(one)).toBe('CANCELLED');
    await expectClosedQuietly(one);
  });

  it('an administrator cancels: the administrative notice, and only that', async () => {
    const one = await filed();
    const admin = await seedAdminToken(harness, 'rpn-hadmin', { hospitalId: doctorA.hospitalId });
    const cancelled = await request(harness.server)
      .post(`/api/v1/admin/appointments/${one.reference}/cancel-administratively`)
      .set(as(admin))
      .send({ category: 'clinic-closure', reason: 'Clinic closed' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    // One title, not one row: this event is published once per party while its
    // rule addresses both, a separate defect that this change leaves alone.
    expect([...new Set(await noticesSince(one))]).toEqual(['Appointment cancelled by the clinic']);
    await expectClosedQuietly(one);
  });

  it('a time-off block cancels: the cancellation notice, and only that', async () => {
    const one = await filed();
    const { startsAt } = await harness.prisma.appointment.findUniqueOrThrow({
      where: { id: one.appointmentId },
      select: { startsAt: true },
    });
    const block = await request(harness.server)
      .post('/api/v1/me/time-off')
      .set(as(doctorA))
      .send({
        from: new Date(startsAt.getTime() - 60_000).toISOString(),
        to: new Date(startsAt.getTime() + 60_000).toISOString(),
        kind: 'emergency-block',
        mode: 'block-new',
      });
    expect(block.status, JSON.stringify(block.body)).toBe(201);
    const resolved = await request(harness.server)
      .post(`/api/v1/me/time-off/${dataOf<{ timeOff: { id: string } }>(block).timeOff.id}/resolve`)
      .set(as(doctorA))
      .send({ action: 'cancel-apology', confirmedCount: 1, reason: 'Doctor unavailable' });
    expect(resolved.status, JSON.stringify(resolved.body)).toBe(200);

    expect(await noticesSince(one)).toEqual(['Appointment cancelled']);
    await expectClosedQuietly(one);
  });

  it('a request that lands as the appointment is cancelled is swept without a notice', async () => {
    const one = await filed();
    // The race's end state: the cancellation saw no request, then one committed.
    await harness.prisma.appointment.update({
      where: { id: one.appointmentId },
      data: { status: 'CANCELLED', cancelledReason: 'Fixture' },
    });
    await sweepUntilRetired(one.requestId);

    expect(await noticesSince(one)).toEqual([]);
    await expectClosedQuietly(one);
  });

  it('reassigned to another doctor: the appointment still stands, so the request’s closure is still told', async () => {
    const one = await filed();
    const receiving = await bookingDoctor(harness, 'rpn-b', 'a');
    const specialty = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctorA.doctorId },
      select: { specialty: true },
    });
    await harness.prisma.doctor.update({ where: { id: receiving.doctorId }, data: specialty });
    const reassigned = await request(harness.server)
      .post(`/api/v1/admin/appointments/${one.reference}/reassign`)
      .set(as(receptionA))
      .send({ doctorId: receiving.doctorId, reason: 'Covering for a colleague' });
    expect(reassigned.status, JSON.stringify(reassigned.body)).toBe(200);

    expect(await noticesSince(one)).toEqual(expect.arrayContaining(['Appointment reassigned', CLOSED]));
    expect(await eventCount(SILENT, one.requestId)).toBe(0);
  });

  it('the clinic moves the appointment instead: it still stands, so the request’s closure is still told', async () => {
    const one = await filed();
    const moved = await request(harness.server)
      .post(`${STAFF}/${one.reference}/reschedule`)
      .set(as(doctorA))
      .send({ dateTime: futureAt(day, '15:00'), reason: 'Clinic running late' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);

    expect(await noticesSince(one)).toContain(CLOSED);
    expect(await eventCount(SILENT, one.requestId)).toBe(0);
  });
});

// These two cases compare stored rows before and after a burst of GETs on
// deliberately stale requests. Other spec files run a GLOBAL sweep against the
// shared database and may legitimately retire these rows mid-test, so each
// case gets retries with fresh fixtures; a real GET write fails every attempt.
describe('#83 — the staff queue GET writes nothing', () => {
  const snapshot = async (cases: readonly Case[]) => {
    const rows = await harness.prisma.appointmentRescheduleRequest.findMany({
      where: { id: { in: cases.map((c) => c.requestId) } },
      orderBy: { id: 'asc' },
      select: { id: true, status: true, decisionReason: true, decidedAt: true, updatedAt: true },
    });
    const events = await harness.prisma.domainEvent.count({
      where: { OR: cases.map((c) => ({ dedupeKey: { endsWith: `:${c.requestId}` } })) },
    });
    const notifications = await harness.prisma.notification.count({
      where: { appointmentId: { in: cases.map((c) => c.appointmentId) }, title: { in: [EXPIRED, CLOSED] } },
    });
    return { rows, events, notifications };
  };

  it('repeated GETs leave rows, outbox and notifications unchanged, and list stale rows as the sweep will store them', async () => {
    const live = await filed();
    const lapsed = await filed();
    const slotGone = await filed();
    await age(lapsed.requestId, 49);
    await harness.prisma.publishedSlot.update({ where: { id: slotGone.requestedSlot }, data: { withdrawnAt: new Date() } });
    const before = await snapshot([live, lapsed, slotGone]);
    expect(before.rows.every((r) => r.status === 'pending')).toBe(true);

    for (const who of [doctorA, receptionA]) {
      for (let i = 0; i < 2; i += 1) {
        const pending = queueItems<{ id: string }>(await queue(who, 'pending')).map((item) => item.id);
        expect(pending).toContain(live.requestId);
        expect(pending).not.toContain(lapsed.requestId);
        expect(pending).not.toContain(slotGone.requestId);

        const paged = dataOf<{ items: { id: string }[]; totalItems: number }>(
          await request(harness.server)
            .get(`${STAFF}/reschedule-requests?status=pending&page=1&pageSize=100`)
            .set(as(who)),
        );
        expect(paged.items.map((item) => item.id)).not.toContain(lapsed.requestId);
        expect(paged.items.map((item) => item.id)).toContain(live.requestId);

        const superseded = queueItems<{
          id: string;
          status: string;
          decisionReason: string | null;
          decidedAt: string | null;
        }>(await queue(who, 'superseded'));
        const expired = superseded.find((item) => item.id === lapsed.requestId);
        expect(expired).toMatchObject({ status: 'superseded', decisionReason: 'expired' });
        expect(expired?.decidedAt).not.toBeNull();
        expect(superseded.find((item) => item.id === slotGone.requestId)).toMatchObject({
          status: 'superseded',
          decisionReason: null,
        });
        expect(superseded.map((item) => item.id)).not.toContain(live.requestId);
      }
    }
    expect(await snapshot([live, lapsed, slotGone])).toEqual(before);

    // Once the sweep has stored the transition, the listing says the same.
    await sweepUntilRetired(lapsed.requestId);
    await sweepUntilRetired(slotGone.requestId);
    const after = queueItems<{ id: string; status: string; decisionReason: string | null }>(
      await queue(doctorA, 'superseded'),
    );
    expect(after.find((item) => item.id === lapsed.requestId)).toMatchObject({
      status: 'superseded',
      decisionReason: 'expired',
    });
    expect(after.find((item) => item.id === slotGone.requestId)).toMatchObject({
      status: 'superseded',
      decisionReason: null,
    });
    expect(queueItems<{ id: string }>(await queue(doctorA, 'pending')).map((i) => i.id)).toContain(live.requestId);
  });
});

describe('#83 — the patient reschedule-request GETs write nothing', () => {
  it('repeated reads leave rows, outbox and notifications unchanged and show the derived state', async () => {
    const live = await filed();
    const lapsed = await filed();
    const slotGone = await filed();
    await age(lapsed.requestId, 49);
    await harness.prisma.publishedSlot.update({ where: { id: slotGone.requestedSlot }, data: { withdrawnAt: new Date() } });
    const cases = [live, lapsed, slotGone];
    const state = async () => ({
      rows: await harness.prisma.appointmentRescheduleRequest.findMany({
        where: { id: { in: cases.map((c) => c.requestId) } },
        orderBy: { id: 'asc' },
        select: { id: true, status: true, decisionReason: true, decidedAt: true, updatedAt: true },
      }),
      events: await harness.prisma.domainEvent.count({
        where: { OR: cases.map((c) => ({ dedupeKey: { endsWith: `:${c.requestId}` } })) },
      }),
      notifications: await harness.prisma.notification.count({
        where: { appointmentId: { in: cases.map((c) => c.appointmentId) }, title: { in: [EXPIRED, CLOSED] } },
      }),
    });
    const before = await state();

    for (let i = 0; i < 2; i += 1) {
      for (const one of [lapsed, slotGone, live]) {
        const list = dataOf<{ id: string; status: string; decisionReason: string | null; decidedAt: string | null }[]>(
          await request(harness.server).get(`${ME}/${one.reference}/reschedule-requests`).set(as(one.patient)),
        );
        const seen = list.find((item) => item.id === one.requestId);
        if (one === live) expect(seen?.status).toBe('pending');
        else {
          expect(seen?.status).toBe('superseded');
          expect(seen?.decisionReason).toBe(one === lapsed ? 'expired' : null);
          expect(seen?.decidedAt).not.toBeNull();
        }
        const detail = dataOf<{ pendingRescheduleRequest: { id: string } | null }>(
          await request(harness.server).get(`${ME}/${one.reference}`).set(as(one.patient)),
        );
        expect(detail.pendingRescheduleRequest?.id ?? null).toBe(one === live ? live.requestId : null);
        await request(harness.server).get(ME).set(as(one.patient)).expect(200);
      }
    }
    expect(await state()).toEqual(before);
    expect(before.rows.every((r) => r.status === 'pending')).toBe(true);
  });
});
