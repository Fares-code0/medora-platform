import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';
import { PatientBookingRepository } from '../src/modules/appointments/repositories/patient-booking.repository';
import { HospitalTimezoneResolver } from '../src/modules/appointments/services/hospital-timezone';
import { SlotConflictChecker } from '../src/modules/appointments/services/slot-conflict.checker';
import { PrismaService, runWithTenantContext } from '../src/shared/database';
import { OUTBOX, type OutboxPort } from '../src/shared/outbox';

import { type AuthHarness, createAuthHarness, dataOf, errorBody, recordPatientAt } from './support/auth-app';
import { createGate, scheduleLockWaiters, waitUntil } from './support/barrier';
import {
  bookingDoctor,
  bookingPatient,
  bookSlot,
  type DoctorSession,
  futureAt,
  type PatientSession,
  publish,
  publishOne,
  useServer,
} from './support/booking-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

/**
 * #281 — the holder of a doctor's schedule lock must not need anything the
 * bookings queued behind it hold.
 *
 * Each booking queued on the doctor's row lock holds a pooled connection
 * while it waits. The holder used to read the doctor's occupancy (time off,
 * live appointments across hospitals, under `system`) on a SECOND pooled
 * connection, so with the pool full of its own waiters it waited until they
 * gave up (`lock_timeout`, 503) — or failed itself on pool exhaustion, and a
 * burst could end with no booking at all. Those reads now run on the lock
 * holder's own transaction.
 *
 * Deterministic: the holder is parked at a gate INSIDE the lock, before its
 * occupancy reads, until every other request is observed blocked on the
 * doctor's row (`scheduleLockWaiters`, on a separate observer connection)
 * and so every pooled connection of the app is held by a waiter. Only then
 * is the gate opened. Nothing is decided by elapsed time; `waitUntil`'s
 * deadline only turns a hang into a readable failure.
 *
 * The number of requests equals the app's pool size: the holder plus one
 * waiter per remaining connection, with no request left queuing for the
 * pool (whose own timeout would make the outcome load-dependent).
 *
 * Asserted: exactly one 201, every other request the existing well-defined
 * conflict code (`409 slot_conflict` for staff booking, `409 slot_taken` for
 * patient booking), and exactly one live appointment.
 */
vi.setConfig({ testTimeout: 120_000 });

const TAG = 'blkh';
let harness: AuthHarness;
let doctor: DoctorSession;
let observer: PrismaService;
let poolMax: number;
let records: PatientRecord[];
const patients: PatientSession[] = [];

const runtimeUrl = ((): string | undefined => {
  const url = process.env['E2E_RUNTIME_DATABASE_URL'];
  if (url === undefined || url === '') return undefined;
  const owner = new URL(loadEnv().DATABASE_URL);
  const runtime = new URL(url);
  return runtime.host === owner.host && runtime.pathname === owner.pathname ? url : undefined;
})();

/** A client on its own pool, so it is served while the app's pool is full. */
async function ownPool(max: number, connectionTimeoutMs: number, asRuntime: boolean): Promise<PrismaService> {
  const env = {
    ...loadEnv(),
    DATABASE_POOL_MAX: max,
    DATABASE_CONNECTION_TIMEOUT_MS: connectionTimeoutMs,
    ...(asRuntime && runtimeUrl !== undefined ? { DATABASE_URL: runtimeUrl, DATABASE_TENANT_CONTEXT: true } : {}),
  };
  const prisma = new PrismaService(new ConfigService(env));
  await prisma.$connect();
  return prisma;
}

beforeAll(async () => {
  harness = await createAuthHarness('booking-concurrency-lock-holder');
  useServer(harness);
  poolMax = harness.app.get(ConfigService).env.DATABASE_POOL_MAX;
  doctor = await bookingDoctor(harness, 'blkh-doc');
  observer = await ownPool(1, 5_000, false);

  // One staff-booked chart (index 0) plus one account per remaining request
  // for patient self-booking: one each, so no patient-side limit is involved.
  records = await createPatientRecords(harness.prisma, TAG, poolMax + 1);
  await recordPatientAt(harness.prisma, records[0]!.id, doctor.hospitalId);
  for (let index = 1; index <= poolMax; index += 1) {
    patients.push(await bookingPatient(harness, `blkh-p${String(index)}`, records[index]!.id));
  }
}, 180_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await observer?.$disconnect();
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
});

/**
 * Parks the first caller of `method` (the lock holder: no one else can reach
 * it while the lock is held) at a gate, fires `requests`, waits until every
 * other request is blocked on the doctor's row lock, then opens the gate.
 */
async function raceBehindHeldLock(
  target: object,
  method: string,
  requests: (() => Promise<request.Response>)[],
): Promise<request.Response[]> {
  const gate = createGate();
  const record = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const real = record[method]!.bind(target);
  vi.spyOn(record, method).mockImplementation(async (...args: unknown[]) => {
    await gate.arrive();
    return real(...args);
  });

  const inFlight = requests.map((fire) => fire());

  await waitUntil(
    async () =>
      gate.arrivals() === 1 && (await scheduleLockWaiters(observer, doctor.doctorId)) === requests.length - 1
        ? true
        : undefined,
    `the holder parked under the lock and ${String(requests.length - 1)} bookings blocked on it`,
    30_000,
  );
  expect(gate.arrivals()).toBe(1);
  gate.open();

  return Promise.all(inFlight);
}

function expectOneWinner(responses: request.Response[], loserCode: string): void {
  const statuses = responses.map((response) => response.status).sort((a, b) => a - b);
  const codes = responses.filter((response) => response.status !== 201).map((response) => errorBody(response).code);
  expect({ statuses, codes }).toEqual({
    statuses: [201, ...Array.from({ length: responses.length - 1 }, () => 409)],
    codes: Array.from({ length: responses.length - 1 }, () => loserCode),
  });
}

describe('staff booking (POST /appointments) with the pool full of waiters on the doctor lock', () => {
  it('the holder commits; every waiter gets 409 slot_conflict; one appointment', async () => {
    const dateTime = futureAt(70, '10:00');
    const book = (): Promise<request.Response> =>
      request(harness.server)
        .post('/api/v1/appointments')
        .set('Authorization', `Bearer ${doctor.token}`)
        .send({ patientId: records[0]!.publicId, dateTime, visitType: 'Consultation', reason: 'Follow-up review' })
        .then((response) => response);

    const responses = await raceBehindHeldLock(
      harness.app.get(AppointmentRepository),
      'assertUnderOpenCap',
      Array.from({ length: poolMax }, () => book),
    );

    expectOneWinner(responses, 'slot_conflict');
    expect(
      await harness.prisma.appointment.count({
        where: { doctorId: doctor.doctorId, startsAt: new Date(dateTime), deletedAt: null },
      }),
    ).toBe(1);
  });
});

describe('patient booking (POST /me/appointments) with the pool full of waiters on the doctor lock', () => {
  it('the holder commits; every waiter gets 409 slot_taken; one appointment', async () => {
    const slotId = await publishOne(doctor, futureAt(71, '10:00'));

    const responses = await raceBehindHeldLock(
      harness.app.get(PatientBookingRepository),
      'lockSlot',
      patients.map((patient) => () => bookSlot(patient, { slotId, reason: 'Check-up' }, randomUUID())),
    );

    expectOneWinner(responses, 'slot_taken');
    expect(await harness.prisma.appointment.count({ where: { publishedSlotId: slotId, deletedAt: null } })).toBe(1);
  });
});

describe('the occupancy check under the doctor lock needs no second connection', () => {
  it('reads time off and bookings on the lock transaction with a pool of ONE', async () => {
    const taken = futureAt(72, '10:00');
    const booked = await request(harness.server)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ patientId: records[0]!.publicId, dateTime: taken, visitType: 'Consultation', reason: 'Follow-up review' });
    expect(booked.status).toBe(201);

    const doctorUser = await harness.prisma.doctor.findUniqueOrThrow({
      where: { id: doctor.doctorId },
      select: { userId: true },
    });
    const one = await ownPool(1, 1_500, true);
    try {
      const checker = new SlotConflictChecker(new AppointmentRepository(one, harness.app.get<OutboxPort>(OUTBOX)));
      const occupancyAt = (startsAt: string): Promise<unknown> =>
        runWithTenantContext({ scope: 'hospital', hospitalId: doctor.hospitalId, userId: doctorUser.userId }, () =>
          checker.underScheduleLock([doctor.doctorId], (tx) =>
            checker.findOccupancy({
              doctorId: doctor.doctorId,
              bufferMin: 0,
              timeZone: 'UTC',
              candidate: { startsAt: new Date(startsAt), durationMin: 30 },
              tx,
            }),
          ),
        );

      // Sees the booking (so the read ran, under `system`, on the one
      // connection the lock transaction holds) …
      expect(await occupancyAt(taken)).not.toBeNull();
      // … and a free time is free.
      expect(await occupancyAt(futureAt(72, '13:00'))).toBeNull();
    } finally {
      await one.$disconnect();
    }
  });
});

describe('staff reschedule under the doctor lock reads no zone it already has', () => {
  it('publishes appointment.rescheduled with the zone resolved before the lock, on no second connection', async () => {
    const booked = await request(harness.server)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({
        patientId: records[0]!.publicId,
        dateTime: futureAt(73, '10:00'),
        visitType: 'Consultation',
        reason: 'Follow-up review',
      });
    expect(booked.status).toBe(201);
    const appointmentId = dataOf<{ id: string }>(booked).id;

    // The reschedule resolves its hospital's zone before taking the lock. A
    // second read of it from inside the lock (`notificationTimezone`, a
    // fresh pooled connection) is the pool-starvation pattern of #281.
    const lookup = vi.spyOn(harness.app.get(PatientBookingRepository), 'notificationTimezone');

    const moved = await request(harness.server)
      .post(`/api/v1/appointments/${appointmentId}/reschedule`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ dateTime: futureAt(73, '13:00'), reason: 'Clinic running late' });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(lookup).not.toHaveBeenCalled();

    const resolver = harness.app.get(HospitalTimezoneResolver);
    const expected = (await resolver.forHospital(doctor.hospitalId)).timeZone;
    const events = await harness.prisma.domainEvent.findMany({
      where: {
        topic: 'appointment.rescheduled',
        dedupeKey: { startsWith: `appointment.rescheduled:${appointmentId}:` },
      },
      select: { payload: true },
    });
    expect(events.map((event) => (event.payload as { timezone?: string }).timezone)).toEqual([expected]);
  });
});

describe('a schedule lock that is not released in time (#281)', () => {
  it('answers 503 with Retry-After on every route that waits for it, and writes nothing', async () => {
    const slotId = await publishOne(doctor, futureAt(74, '10:00'));
    const slotTime = new Date(futureAt(75, '10:00'));
    const post = (path: string, body: object): Promise<request.Response> =>
      request(harness.server)
        .post(path)
        .set('Authorization', `Bearer ${doctor.token}`)
        .send(body)
        .then((response) => response);

    // A real holder: another connection keeps the doctor's row locked.
    const gate = createGate();
    const holder = observer.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM doctors WHERE id = ${doctor.doctorId}::uuid FOR NO KEY UPDATE`;
        await gate.arrive();
      },
      { timeout: 60_000 },
    );
    await waitUntil(() => Promise.resolve(gate.arrivals() === 1 ? true : undefined), 'the holder to lock the row', 10_000);

    let responses: Record<string, request.Response>;
    try {
      const [staffBooking, patientBooking, publishing, timeOff] = await Promise.all([
        post('/api/v1/appointments', {
          patientId: records[0]!.publicId,
          dateTime: slotTime.toISOString(),
          visitType: 'Consultation',
          reason: 'Follow-up review',
        }),
        bookSlot(patients[0]!, { slotId, reason: 'Check-up' }),
        publish(doctor, { startsAt: slotTime.toISOString(), durationMin: 30 }),
        post('/api/v1/me/time-off', {
          from: slotTime.toISOString(),
          to: new Date(slotTime.getTime() + 3_600_000).toISOString(),
        }),
      ]);
      responses = { staffBooking, patientBooking, publishing, timeOff };
    } finally {
      gate.open();
      await holder;
    }

    for (const [name, response] of Object.entries(responses)) {
      expect(response.status, `${name} ${JSON.stringify(response.body)}`).toBe(503);
      expect(errorBody(response).code, name).toBe('service_unavailable');
      expect(response.headers['retry-after'], name).toBe('2');
    }
    const at = { startsAt: slotTime };
    expect(await harness.prisma.appointment.count({ where: { doctorId: doctor.doctorId, ...at } })).toBe(0);
    expect(await harness.prisma.appointment.count({ where: { publishedSlotId: slotId } })).toBe(0);
    expect(
      await harness.prisma.publishedSlot.count({ where: { employment: { doctorId: doctor.doctorId }, ...at } }),
    ).toBe(0);
    expect(await harness.prisma.doctorTimeOff.count({ where: { doctorId: doctor.doctorId, ...at } })).toBe(0);

    // The lock is free again: the same request succeeds.
    expect((await bookSlot(patients[0]!, { slotId, reason: 'Check-up' })).status).toBe(201);
  });
});
