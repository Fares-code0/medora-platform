import request from 'supertest';
import type { Prisma } from '../src/generated/prisma/client';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { MAX_OPEN_FUTURE_APPOINTMENTS } from '../src/modules/appointments/services/patient-appointment.policy';

import { type AuthHarness, createAuthHarness, dataOf, errorBody } from './support/auth-app';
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
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * Owner decision D1 — at most five open FUTURE appointments per patient,
 * across hospitals, through both creators (patient self-booking and the
 * doctor's own `POST /appointments`).
 *
 * Open = not deleted, a live status, `starts_at` after now. The check holds
 * a per-patient advisory lock after the doctor's lock, so two bookings with
 * DIFFERENT doctors at the boundary cannot both pass.
 */
vi.setConfig({ testTimeout: 120_000 });

/**
 * Fixture-only (call after `SET LOCAL session_replication_role = replica`):
 * moves an appointment to a past instant that cannot overlap any other row of
 * its doctor (`appointments_no_overlap`). The instant is derived, not random:
 * one hour before the doctor's earliest appointment, and never later than
 * 3000 minutes ago. Movers of the same doctor take turns on a transaction-level
 * advisory lock, so each sees the previous mover's committed row.
 */
async function movePastCollisionFree(tx: Prisma.TransactionClient, appointmentId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('open-cap-past:' || doctor_id::text, 0)) FROM appointments WHERE id = ${appointmentId}::uuid`;
  await tx.$executeRaw`
    UPDATE appointments a
       SET starts_at = p.t, ends_at = p.t + interval '30 minutes'
      FROM (
        SELECT least(now() - interval '3000 minutes', min(o.starts_at)) - interval '60 minutes' AS t
          FROM appointments o
         WHERE o.doctor_id = (SELECT doctor_id FROM appointments WHERE id = ${appointmentId}::uuid)
      ) p
     WHERE a.id = ${appointmentId}::uuid`;
}

let harness: AuthHarness;
let doctorA: DoctorSession; // hospital a
let doctorB: DoctorSession; // hospital a
let doctorC: DoctorSession; // hospital b
let records: PatientRecord[];
const TAG = 'cap';
const MAX = MAX_OPEN_FUTURE_APPOINTMENTS;
let nextRecord = 0;
let day = 40;

beforeAll(async () => {
  harness = await createAuthHarness('appointment-open-cap');
  useServer(harness);
  doctorA = await bookingDoctor(harness, 'cap-a', 'a');
  doctorB = await bookingDoctor(harness, 'cap-b', 'a');
  doctorC = await bookingDoctor(harness, 'cap-c', 'b');
  records = await createPatientRecords(harness.prisma, TAG, 14);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

interface Subject {
  readonly session: PatientSession;
  readonly record: PatientRecord;
}

async function subject(): Promise<Subject> {
  const record = records[nextRecord]!;
  nextRecord += 1;
  return { session: await bookingPatient(harness, `cap-p${String(nextRecord)}`, record.id), record };
}

/** A fresh calendar day per call, so no two cases share a doctor's time. */
function freshDay(): number {
  day += 1;
  return day;
}

async function patientBooks(
  who: Subject,
  doctor: DoctorSession,
  at: string,
): Promise<request.Response> {
  const slotId = await publishOne(doctor, at);
  return bookSlot(who.session, { slotId, reason: 'Check-up' });
}

/** Books `count` appointments for the patient with `doctor`, one per hour of a fresh day. */
async function fill(who: Subject, doctor: DoctorSession, count: number): Promise<string[]> {
  const d = freshDay();
  const ids: string[] = [];
  for (let i = 0; i < count; i += 1) {
    const response = await patientBooks(who, doctor, futureAt(d, `${String(8 + i).padStart(2, '0')}:00`));
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    ids.push(dataOf<{ id: string }>(response).id);
  }
  return ids;
}

function staffBook(doctor: DoctorSession, who: Subject, at: string): Promise<request.Response> {
  return request(harness.server)
    .post('/api/v1/appointments')
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({ patientId: who.record.publicId, dateTime: at, visitType: 'Consultation', reason: 'Follow-up' })
    .then((response) => response);
}

function expectLimit(response: request.Response): void {
  expect(response.status, JSON.stringify(response.body)).toBe(409);
  expect(errorBody(response).code).toBe('appointment_limit_reached');
}

async function openCount(who: Subject): Promise<number> {
  return harness.prisma.appointment.count({
    where: {
      patientId: who.record.id,
      deletedAt: null,
      startsAt: { gt: new Date() },
      status: { in: ['SCHEDULED', 'CONFIRMED', 'PENDING', 'RESCHEDULED', 'AWAITING_PATIENT'] },
    },
  });
}

describe('patient self-booking', () => {
  it('allows five open future appointments and refuses the sixth', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX);
    expect(await openCount(me)).toBe(MAX);

    expectLimit(await patientBooks(me, doctorA, futureAt(freshDay(), '08:00')));
    expect(await openCount(me)).toBe(MAX);
  });

  it('frees capacity when an appointment is cancelled', async () => {
    const me = await subject();
    const ids = await fill(me, doctorA, MAX);
    expectLimit(await patientBooks(me, doctorB, futureAt(freshDay(), '08:00')));

    const cancelled = await request(harness.server)
      .post(`/api/v1/me/appointments/${ids[0]!}/cancel`)
      .set('Authorization', `Bearer ${me.session.token}`)
      .send({ reasonCode: 'other' });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);

    const again = await patientBooks(me, doctorB, futureAt(freshDay(), '09:00'));
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    expectLimit(await patientBooks(me, doctorB, futureAt(freshDay(), '10:00')));
  });

  it('frees capacity when an appointment is completed or has started (past rows do not count)', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX);
    expectLimit(await patientBooks(me, doctorB, futureAt(freshDay(), '08:00')));

    // Completed, and a second one whose start is now in the past: neither is "open future".
    const rows = await harness.prisma.appointment.findMany({
      where: { patientId: me.record.id },
      orderBy: { startsAt: 'asc' },
      select: { id: true },
    });
    // Fixture-only: the ADR-001 trigger forbids walking a future booking to
    // `completed`, and the slot trigger pins `starts_at`; replica mode skips both.
    await harness.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await tx.$executeRaw`UPDATE appointments SET status = 'completed' WHERE id = ${rows[0]!.id}::uuid`;
      await movePastCollisionFree(tx, rows[1]!.id);
    });
    const open = await openCount(me);
    expect(open).toBeLessThan(MAX);

    // The remaining capacity is exactly what the count says.
    for (let i = open; i < MAX; i += 1) {
      const ok = await patientBooks(me, doctorB, futureAt(freshDay(), '11:00'));
      expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    }
    expectLimit(await patientBooks(me, doctorB, futureAt(freshDay(), '12:00')));
  });

  it('counts across hospitals', async () => {
    const me = await subject();
    await fill(me, doctorA, 3); // hospital a
    await fill(me, doctorC, 2); // hospital b

    expectLimit(await patientBooks(me, doctorA, futureAt(freshDay(), '08:00')));
    expectLimit(await patientBooks(me, doctorC, futureAt(freshDay(), '08:00')));
  });

  it('is per patient: another patient is unaffected', async () => {
    const full = await subject();
    await fill(full, doctorA, MAX);
    const other = await subject();
    const ok = await patientBooks(other, doctorA, futureAt(freshDay(), '08:00'));
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
  });
});

describe("the doctor's own booking (POST /appointments)", () => {
  it('refuses the sixth open appointment, whichever flow made the first five', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX);

    expectLimit(await staffBook(doctorA, me, futureAt(freshDay(), '08:00')));
    expect(await openCount(me)).toBe(MAX);
  });

  it('allows up to the cap and counts patient-made bookings toward it', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX - 2);

    const first = await staffBook(doctorA, me, futureAt(freshDay(), '08:00'));
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const second = await staffBook(doctorA, me, futureAt(freshDay(), '08:00'));
    expect(second.status, JSON.stringify(second.body)).toBe(201);

    expectLimit(await staffBook(doctorA, me, futureAt(freshDay(), '08:00')));
    // …and the patient's own flow is refused too.
    expectLimit(await patientBooks(me, doctorB, futureAt(freshDay(), '08:00')));
  });
});

describe("the doctor's back-entry of a PAST appointment (POST /appointments)", () => {
  it('is not refused for a patient already at the cap (a past row is not an open one)', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX);
    expect(await openCount(me)).toBe(MAX);

    const past = await staffBook(doctorA, me, futureAt(-freshDay(), '08:00'));
    expect(past.status, JSON.stringify(past.body)).toBe(201);
    // It did not become an open future appointment…
    expect(await openCount(me)).toBe(MAX);
    // …and a FUTURE one is still refused.
    expectLimit(await staffBook(doctorA, me, futureAt(freshDay(), '08:00')));
  });
});

describe('concurrent bookings at the boundary', () => {
  it('two patient bookings with different doctors: exactly one succeeds', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX - 1);
    const d = freshDay();
    const [slotA, slotB] = [
      await publishOne(doctorA, futureAt(d, '08:00')),
      await publishOne(doctorB, futureAt(d, '08:00')),
    ];

    const responses = await Promise.all([
      bookSlot(me.session, { slotId: slotA, reason: 'Race' }),
      bookSlot(me.session, { slotId: slotB, reason: 'Race' }),
    ]);

    const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
    expect(statuses, JSON.stringify(responses.map((r) => r.body as unknown))).toEqual([201, 409]);
    expectLimit(responses.find((response) => response.status === 409)!);
    expect(await openCount(me)).toBe(MAX);
  });

  it('a patient booking and a doctor booking (different doctors): exactly one succeeds', async () => {
    const me = await subject();
    await fill(me, doctorA, MAX - 1);
    const d = freshDay();
    const slotA = await publishOne(doctorA, futureAt(d, '08:00'));

    const responses = await Promise.all([
      bookSlot(me.session, { slotId: slotA, reason: 'Race' }),
      staffBook(doctorB, me, futureAt(d, '09:00')),
    ]);

    const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
    // The doctor may lose for the other reason (no record at that hospital
    // is not the case here: both doctors are at hospital a), so 201 + 409.
    expect(statuses, JSON.stringify(responses.map((r) => r.body as unknown))).toEqual([201, 409]);
    expectLimit(responses.find((response) => response.status === 409)!);
    expect(await openCount(me)).toBe(MAX);
  });
});

describe("the doctor's reschedule of a past, never-closed appointment", () => {
  /** A SCHEDULED appointment made by the doctor, then moved into the past (fixture-only, as above). */
  async function pastScheduled(who: Subject, doctor: DoctorSession): Promise<string> {
    const made = await staffBook(doctor, who, futureAt(freshDay(), '08:00'));
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const id = dataOf<{ id: string }>(made).id;
    const row = await harness.prisma.appointment.findFirstOrThrow({
      where: { patientId: who.record.id, publicId: id },
      select: { id: true },
    });
    await harness.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SET LOCAL session_replication_role = replica`;
      await movePastCollisionFree(tx, row.id);
    });
    return id;
  }

  const reschedule = (doctor: DoctorSession, id: string, at: string): Promise<request.Response> =>
    request(harness.server)
      .post(`/api/v1/appointments/${id}/reschedule`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ dateTime: at, reason: 'Back into the book' })
      .then((response) => response);

  it('is refused at the cap (a past row moved into the future is a new open one)', async () => {
    const me = await subject();
    await fill(me, doctorA, 1); // gives the patient a record the doctor can book for
    const past = await pastScheduled(me, doctorB);
    await fill(me, doctorA, MAX - 1);
    expect(await openCount(me)).toBe(MAX);

    expectLimit(await reschedule(doctorB, past, futureAt(freshDay(), '08:00')));
    expect(await openCount(me)).toBe(MAX);
  });

  it('succeeds under the cap', async () => {
    const me = await subject();
    await fill(me, doctorA, 1);
    const past = await pastScheduled(me, doctorB);
    await fill(me, doctorA, MAX - 2);

    const moved = await reschedule(doctorB, past, futureAt(freshDay(), '08:00'));
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await openCount(me)).toBe(MAX);
  });
});
