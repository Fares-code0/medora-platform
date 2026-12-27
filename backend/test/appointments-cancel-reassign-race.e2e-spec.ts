import pg from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';
import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';

import { asJob, type AuthHarness, createAuthHarness, dataOf, errorBody, recordPatientAt } from './support/auth-app';
import { createGate, scheduleLockWaiters, waitUntil } from './support/barrier';
import { bookingDoctor, bookingPatient, type DoctorSession, futureAt, useServer } from './support/booking-fixture';
import {
  acquireDeliveryWorkerLock,
  DELIVERY_WORKER_LOCK_TIMEOUT_MS,
  type DeliveryWorkerLock,
} from './support/delivery-worker-lock';
import { cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * An administrative cancellation racing a reassignment of the same
 * appointment, in every commit order, judged by what the database holds:
 * the appointment, its history, the outbox rows and whose account each
 * stored notification belongs to.
 *
 * The order is decided in the database, never by the client: both requests
 * are in flight together, queued on the schedule lock that a second
 * connection holds, and PostgreSQL grants a row lock in queue order. The one
 * order that lock cannot produce (the move commits between the cancellation's
 * first read and its transaction) parks the cancellation at that point.
 */
vi.setConfig({ testTimeout: 60_000 });

const TAG = 'aptcxr';
const MOVE_REASON = 'Doctor on emergency leave';
const CANCEL_REASON = 'Clinic closed for refurbishment';

let harness: AuthHarness;
let deliveryLock: DeliveryWorkerLock | undefined;
let admin: { token: string; userId: string };
let from: DoctorSession;
let to: DoctorSession;
let record: PatientRecord;
let people: { patient: string; from: string; to: string };
let day = 40;

// This file drains the outbox, which claims every suite's pending events.
beforeAll(async () => {
  deliveryLock = await acquireDeliveryWorkerLock();
}, DELIVERY_WORKER_LOCK_TIMEOUT_MS + 10_000);

afterAll(async () => {
  await deliveryLock?.release();
});

beforeAll(async () => {
  harness = await createAuthHarness('appointments-cancel-reassign-race');
  useServer(harness);
  from = await bookingDoctor(harness, 'cxr-from');
  to = await bookingDoctor(harness, 'cxr-to');
  await harness.prisma.doctor.updateMany({
    where: { id: { in: [from.doctorId, to.doctorId] } },
    data: { specialty: 'Cardiology' },
  });
  admin = await seedAdminToken(harness, 'cxr-admin', { hospitalId: from.hospitalId });
  record = (await createPatientRecords(harness.prisma, TAG, 1))[0]!;
  await recordPatientAt(harness.prisma, record.id, from.hospitalId);
  const patient = await bookingPatient(harness, 'cxr-patient', record.id);
  const userOf = async (doctorId: string) =>
    (await harness.prisma.doctor.findUniqueOrThrow({ where: { id: doctorId }, select: { userId: true } })).userId;
  people = { patient: patient.userId, from: await userOf(from.doctorId), to: await userOf(to.doctorId) };
}, 120_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

/** Sends now rather than when awaited: a supertest request is lazy. */
const send = (token: string, path: string, body: object) =>
  request(harness.server)
    .post(path)
    .set('Authorization', `Bearer ${token}`)
    .send(body)
    .then((response) => response);

const cancel = (reference: string) =>
  send(admin.token, `/api/v1/admin/appointments/${reference}/cancel-administratively`, {
    category: 'clinic-closure',
    reason: CANCEL_REASON,
  });
const reassign = (reference: string) =>
  send(admin.token, `/api/v1/admin/appointments/${reference}/reassign`, { doctorId: to.doctorId, reason: MOVE_REASON });

async function booked(): Promise<string> {
  day += 1;
  const response = await send(from.token, '/api/v1/appointments', {
    patientId: record.publicId,
    dateTime: futureAt(day, '10:00'),
    visitType: 'Consultation',
    reason: 'Follow-up review',
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return dataOf<{ id: string }>(response).id;
}

/**
 * Both requests in flight at once, committing in the order given: a second
 * connection holds the current doctor's schedule lock until each has queued.
 */
async function queued<T>(first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
  const holder = new pg.Client({ connectionString: process.env['DATABASE_URL'] });
  await holder.connect();
  const waiting = (count: number) =>
    waitUntil(
      async () => ((await scheduleLockWaiters(harness.prisma, from.doctorId)) >= count ? true : undefined),
      `${String(count)} request(s) to queue on the schedule lock`,
    );
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM doctors WHERE id = $1 FOR NO KEY UPDATE', [from.doctorId]);
    const one = first();
    await waiting(1);
    const two = second();
    await waiting(2);
    await holder.query('COMMIT');
    return await Promise.all([one, two]);
  } finally {
    await holder.end();
  }
}

/**
 * `reference` reassigned after `action` has read it and before its
 * transaction: the actor's name is the last read in between.
 */
async function overtaken<T>(reference: string, action: () => Promise<T>) {
  const repo = harness.app.get(AppointmentRepository);
  const real = repo.displayNameForUser.bind(repo);
  const gate = createGate();
  vi.spyOn(repo, 'displayNameForUser')
    .mockImplementation(real)
    .mockImplementationOnce(async (userId) => {
      await gate.arrive();
      return real(userId);
    });

  const acting = action();
  await waitUntil(() => (gate.arrivals() >= 1 ? true : undefined), 'the first request to read the appointment');
  const moved = await reassign(reference).finally(() => gate.open());
  return { moved, late: await acting };
}

/** Everything the database holds about the appointment, once its events are delivered. */
async function stored(reference: string) {
  const dispatch = asJob(harness.app.get(NotificationDispatchService));
  const about = { path: ['appointmentId'], equals: reference };
  const pending = () => harness.prisma.domainEvent.count({ where: { status: 'pending', payload: about } });
  for (let round = 0; round < 60 && (await pending()) > 0; round += 1) await dispatch.drain();
  expect(await pending()).toBe(0);

  const { status, doctorId, cancelledReason, events } = await harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: reference },
    select: {
      status: true,
      doctorId: true,
      cancelledReason: true,
      events: {
        where: { action: { not: 'CREATED' } },
        select: { action: true, fromStatus: true, toStatus: true, actorId: true, reason: true, detail: true },
        orderBy: { occurredAt: 'asc' },
      },
    },
  });
  const outbox = await harness.prisma.domainEvent.findMany({
    where: { payload: about, topic: { in: ['appointment.reassigned', 'appointment.cancelled_administratively'] } },
    select: { topic: true, payload: true, status: true },
  });
  const notices = await harness.prisma.notification.findMany({
    where: { appointment: { publicId: reference } },
    select: { recipientId: true, title: true },
  });
  const told = (title: string) =>
    [...new Set(notices.filter((notice) => notice.title === title).map((notice) => notice.recipientId))].sort();

  return {
    appointment: { status, doctorId, cancelledReason },
    events,
    outbox: outbox.sort((left, right) => key(left).localeCompare(key(right))),
    toldOfCancel: told('Appointment cancelled by the clinic'),
    toldOfMove: told('Appointment reassigned'),
  };
}

const key = (row: { topic: string; payload: unknown }) =>
  `${row.topic} ${(row.payload as { recipient: string }).recipient}`;

const cancelEvent = () => ({
  action: 'CANCEL',
  fromStatus: 'SCHEDULED',
  toStatus: 'CANCELLED',
  actorId: admin.userId,
  reason: CANCEL_REASON,
  detail: { administrative: true, category: 'clinic-closure' },
});
const moveEvent = () => ({
  action: 'REASSIGNED',
  fromStatus: null,
  toStatus: null,
  actorId: admin.userId,
  reason: MOVE_REASON,
  detail: { fromDoctorId: from.doctorId, toDoctorId: to.doctorId },
});
const cancelRows = (reference: string, doctorId: string) =>
  ['doctor', 'patient'].map((recipient) => ({
    topic: 'appointment.cancelled_administratively',
    status: 'delivered',
    payload: { appointmentId: reference, patientId: record.publicId, doctorId, category: 'clinic-closure', recipient },
  }));
const moveRows = (reference: string) =>
  ['patient', 'receiving-doctor'].map((recipient) => ({
    topic: 'appointment.reassigned',
    status: 'delivered',
    payload: {
      appointmentId: reference,
      patientId: record.publicId,
      fromDoctorId: from.doctorId,
      toDoctorId: to.doctorId,
      recipient,
    },
  }));

/** Cancelled while with the receiving doctor, after one move: both are told of it, the previous doctor is not. */
async function expectMovedThenCancelled(reference: string): Promise<void> {
  const result = await stored(reference);
  expect(result).toMatchObject({
    appointment: { status: 'CANCELLED', doctorId: to.doctorId, cancelledReason: CANCEL_REASON },
    events: [moveEvent(), cancelEvent()],
    toldOfCancel: [people.patient, people.to].sort(),
  });
  expect(result.outbox).toEqual([...cancelRows(reference, to.doctorId), ...moveRows(reference)]);
  expect(result.toldOfMove).toContain(people.patient);
  expect(result.toldOfMove).not.toContain(people.from);
}

describe('an administrative cancellation racing a reassignment', () => {
  it('cancellation commits first: cancelled with its doctor, and nobody hears of a move', async () => {
    const reference = await booked();

    const [cancelled, moved] = await queued(
      () => cancel(reference),
      () => reassign(reference),
    );

    expect([cancelled.status, moved.status]).toEqual([200, 409]);
    expect(errorBody(moved).code).toBe('stale_write');
    expect(await stored(reference)).toEqual({
      appointment: { status: 'CANCELLED', doctorId: from.doctorId, cancelledReason: CANCEL_REASON },
      events: [cancelEvent()],
      outbox: cancelRows(reference, from.doctorId),
      toldOfCancel: [people.patient, people.from].sort(),
      toldOfMove: [],
    });
  });

  it('reassignment commits first: moved, the cancellation is refused whole, and its retry reaches the new doctor', async () => {
    const reference = await booked();

    const [moved, cancelled] = await queued(
      () => reassign(reference),
      () => cancel(reference),
    );

    expect([moved.status, cancelled.status]).toEqual([200, 409]);
    expect(errorBody(cancelled).code).toBe('stale_write');
    const afterRace = await stored(reference);
    expect(afterRace).toMatchObject({
      appointment: { status: 'SCHEDULED', doctorId: to.doctorId, cancelledReason: null },
      events: [moveEvent()],
      toldOfCancel: [],
    });
    expect(afterRace.outbox).toEqual(moveRows(reference));
    expect(afterRace.toldOfMove).not.toContain(people.from);

    expect((await cancel(reference)).status).toBe(200);
    await expectMovedThenCancelled(reference);
  });

  it('reassignment commits between the cancellation’s first read and its transaction: the new doctor is told', async () => {
    const reference = await booked();
    const { moved, late: cancelled } = await overtaken(reference, () => cancel(reference));

    expect([moved.status, cancelled.status]).toEqual([200, 200]);
    expect(dataOf<{ doctorId: string }>(cancelled).doctorId).toBe(to.doctorId);
    await expectMovedThenCancelled(reference);
  });
});

describe('the previous doctor acting on an appointment reassigned meanwhile', () => {
  /** Still `pending`, which only a patient's request is: inserted, as no route here creates one. */
  async function requested(): Promise<string> {
    const reference = await booked();
    const { id: _id, publicId: _publicId, createdAt: _createdAt, updatedAt: _updatedAt, ...row } =
      await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: reference } });
    const startsAt = new Date(row.startsAt.getTime() + 60 * 60_000);
    const [sequence] = await harness.prisma.$queryRaw<{ value: bigint }[]>`
      SELECT nextval('appointment_reference_seq') AS value`;
    const publicId = `APT-${String(sequence?.value)}`;
    await harness.prisma.appointment.create({ data: { ...row, publicId, startsAt, status: 'PENDING' } });
    // Only the copy is used, and a patient may hold five.
    await harness.prisma.appointment.update({
      where: { publicId: reference },
      data: { status: 'CANCELLED', cancelledReason: 'Fixture' },
    });
    return publicId;
  }

  /** The receiving doctor's appointment, untouched, with only the move on record. */
  async function expectOnlyMoved(reference: string, status: string): Promise<void> {
    const result = await stored(reference);
    expect(result).toMatchObject({
      appointment: { status, doctorId: to.doctorId, cancelledReason: null },
      events: [moveEvent()],
      toldOfCancel: [],
    });
    expect(result.outbox).toEqual(moveRows(reference));
    const others = await harness.prisma.domainEvent.count({
      where: {
        payload: { path: ['appointmentId'], equals: reference },
        topic: { in: ['appointment.cancelled', 'appointment.slots_requested', 'appointment.slots_proposed', 'appointment.handover_requested'] },
      },
    });
    expect(others).toBe(0);
    expect(await harness.prisma.appointmentRescheduleProposal.count({ where: { appointment: { publicId: reference } } })).toBe(0);
  }

  it('a slot proposal is refused, and offers the patient nothing', async () => {
    const reference = await requested();

    const { moved, late } = await overtaken(reference, () =>
      send(from.token, `/api/v1/appointments/${reference}/propose-slots`, { slots: [futureAt(day, '15:00')] }),
    );

    expect([moved.status, late.status]).toEqual([200, 409]);
    expect(errorBody(late).code).toBe('stale_write');
    await expectOnlyMoved(reference, 'PENDING');
  });

  it.each(['cancel-apology', 'reschedule-proposal', 'handover'])('a time-off %s skips it and says so', async (action) => {
    const reference = await requested();
    const at = (await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: reference } })).startsAt;
    const block = await send(from.token, '/api/v1/me/time-off', {
      from: at.toISOString(),
      to: new Date(at.getTime() + 30 * 60_000).toISOString(),
      kind: 'emergency-block',
      mode: 'block-new',
    });
    expect(block.status, JSON.stringify(block.body)).toBe(201);
    const { timeOff, impacted } = dataOf<{ timeOff: { id: string }; impacted: unknown[] }>(block);
    expect(impacted).toHaveLength(1);

    const { moved, late } = await overtaken(reference, () =>
      send(from.token, `/api/v1/me/time-off/${timeOff.id}/resolve`, { action, confirmedCount: 1 }),
    );

    expect([moved.status, late.status]).toEqual([200, 200]);
    expect(dataOf<{ resolved: string[]; skipped: unknown[] }>(late)).toMatchObject({
      resolved: [],
      skipped: [{ id: reference, reason: 'changed while the resolution was in flight' }],
    });
    await expectOnlyMoved(reference, 'PENDING');
  });
});
