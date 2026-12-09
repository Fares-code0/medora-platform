import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';
import {
  type BookabilityRequest,
  SlotConflictChecker,
} from '../src/modules/appointments/services/slot-conflict.checker';
import { RecordRepository } from '../src/modules/medical-records/repositories/record.repository';
import { AUDIT_DISPATCHER, type AuditDispatcher } from '../src/shared/audit';
import { isExclusionViolation, isUniqueViolation, PrismaService, runWithTenantContext } from '../src/shared/database';
import {
  commitIdempotencyWithin,
  IdempotencyClaimLost,
  IdempotencyStore,
  runWithIdempotencyClaim,
} from '../src/shared/idempotency';
import { OUTBOX, type OutboxPort } from '../src/shared/outbox';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createGate, waitUntil } from './support/barrier';
import { FUTURE_MONDAY } from './support/future-dates';

/**
 * WS-C — transaction integrity (D-04, D-05, D-06, WS4-L2/L3/L4).
 *
 * Every test here forces the failure or the interleaving it is about —
 * a throw injected at a known step, or two requests parked at a gate
 * until both have read — and then asserts against the **tables**, not
 * only the response. Each one fails on the code before this change (see
 * the WS-C report for the negative-control runs).
 */
let harness: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PATIENTS = '/api/v1/patients';
const APPOINTMENTS = '/api/v1/appointments';
const AVAILABILITY = '/api/v1/me/availability';
const RECORDS = '/api/v1/medical-records';
const PRESCRIPTIONS = '/api/v1/prescriptions';
const PASSWORD = 'Medora123!';

const slot = (time: string): string => `${FUTURE_MONDAY}T${time}:00.000Z`;

interface Doctor {
  readonly token: string;
  readonly id: string;
  readonly userId: string;
}

const charts: string[] = [];
let seq = 0;

function week(): unknown[] {
  const open = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => ({
    weekday,
    open: open.includes(weekday),
    windows: open.includes(weekday) ? [{ start: '08:00', end: '18:00' }] : [],
    breaks: [],
  }));
}

async function seedDoctor(local: string): Promise<Doctor> {
  const email = testEmail(`txn-${local}`);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email);
  const token = dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  const saved = await request(harness.server)
    .put(AVAILABILITY)
    .set('Authorization', `Bearer ${token}`)
    .send({ week: week(), defaultDurationMin: 30, bufferMin: 0 });
  expect(saved.status).toBe(200);
  const doctor = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { email } },
    select: { id: true, userId: true },
  });
  return { token, id: doctor.id, userId: doctor.userId };
}

async function seedPatient(doctor: Doctor): Promise<string> {
  seq += 1;
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({
      fullName: `Txn Patient ${String(seq)}`,
      dateOfBirth: '1988-04-12',
      gender: 'female',
      bloodType: 'A+',
      phone: '+20 100 777 1234',
      allergies: [],
      chronicConditions: [],
    });
  expect(response.status).toBe(201);
  const id = dataOf<{ id: string }>(response).id;
  charts.push(id);
  return id;
}

function book(doctor: Doctor, patientId: string, time: string, key?: string): Promise<request.Response> {
  const call = request(harness.server).post(APPOINTMENTS).set('Authorization', `Bearer ${doctor.token}`);
  return (key === undefined ? call : call.set('Idempotency-Key', key))
    .send({ patientId, dateTime: slot(time), visitType: 'Consultation', reason: 'Blood pressure review' })
    .then((response) => response);
}

async function bookOk(doctor: Doctor, patientId: string, time: string): Promise<string> {
  const response = await book(doctor, patientId, time);
  expect(response.status).toBe(201);
  return dataOf<{ id: string }>(response).id;
}

const post = (doctor: Doctor, path: string, body: unknown): Promise<request.Response> =>
  request(harness.server)
    .post(path)
    .set('Authorization', `Bearer ${doctor.token}`)
    .send(body as object)
    .then((response) => response);

const uniqueKey = (label: string): string =>
  `${label}-${String(Date.now())}-${Math.random().toString(36).slice(2, 10)}`;

async function eventsFor(appointmentId: string, topic?: string): Promise<number> {
  const rows = await harness.prisma.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM domain_events
     WHERE payload->>'appointmentId' = ${appointmentId}
       AND (${topic ?? null}::text IS NULL OR topic = ${topic ?? null}::text)`;
  return rows[0]?.n ?? 0;
}

async function statusOf(appointmentId: string): Promise<string> {
  const row = await harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: appointmentId },
    select: { status: true },
  });
  return row.status;
}

function audit(): AuditDispatcher {
  return harness.app.get<AuditDispatcher>(AUDIT_DISPATCHER);
}

function outbox(): OutboxPort {
  return harness.app.get<OutboxPort>(OUTBOX);
}

vi.setConfig({ testTimeout: 60_000 });

beforeAll(async () => {
  harness = await createAuthHarness('db-txn-integrity');
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (harness === undefined) return;
  if (charts.length > 0) {
    const owned = { patient: { publicId: { in: charts } } };
    await harness.prisma.patientMedication.deleteMany({ where: owned });
    await harness.prisma.prescription.deleteMany({ where: owned });
    await harness.prisma.medicalRecord.deleteMany({ where: owned });
    await harness.prisma.appointment.deleteMany({ where: owned });
    const rows = await harness.prisma.patient.findMany({
      where: { publicId: { in: charts } },
      select: { id: true },
    });
    await purgeHospitalRecords(harness.prisma, rows.map((row) => row.id));
    await harness.prisma.patient.deleteMany({ where: { publicId: { in: charts } } });
  }
  await harness.reset();
  await harness.close();
});

// ── D-05 ─────────────────────────────────────────────────────────────────

describe('D-05 — the outbox event commits with the business write', () => {
  it('commit: exactly one event for one cancellation', async () => {
    const doctor = await seedDoctor('outbox-commit');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:00');

    const cancelled = await post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Patient called' });
    expect(cancelled.status).toBe(200);

    expect(await statusOf(id)).toBe('CANCELLED');
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(1);
    expect(await eventsFor(id, 'appointment.created')).toBe(1);
  });

  it('rollback: a failure later in the transaction leaves neither the move nor the event', async () => {
    const doctor = await seedDoctor('outbox-rollback');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:30');

    // The step after the compare-and-set, inside the same unit of work.
    vi.spyOn(harness.app.get(AppointmentRepository), 'expireProposals').mockRejectedValueOnce(
      new Error('injected failure after the status write'),
    );
    const cancelled = await post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Patient called' });

    expect(cancelled.status).toBe(500);
    expect(await statusOf(id)).toBe('SCHEDULED');
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(0);
  });

  it('rollback: a failed event write rolls the business write back', async () => {
    const doctor = await seedDoctor('outbox-fail');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '10:00');

    vi.spyOn(outbox(), 'publishWithin').mockRejectedValueOnce(new Error('injected outbox failure'));
    const cancelled = await post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Patient called' });

    expect(cancelled.status).toBe(500);
    expect(await statusOf(id)).toBe('SCHEDULED');
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(0);
  });

  it('a failure after the commit no longer loses the event', async () => {
    const doctor = await seedDoctor('outbox-after');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '10:30');

    vi.spyOn(audit(), 'record').mockRejectedValueOnce(new Error('injected post-commit failure'));
    const cancelled = await post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Patient called' });

    expect(cancelled.status).toBe(500);
    expect(await statusOf(id)).toBe('CANCELLED');
    // Before D-05 the publish ran after the audit write and was lost.
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(1);
  });
});

// ── D-06 ─────────────────────────────────────────────────────────────────

describe('D-06 — the Idempotency-Key result commits with the operation', () => {
  it('a retry after a post-commit failure replays instead of executing again', async () => {
    const doctor = await seedDoctor('idem-postcommit');
    const patient = await seedPatient(doctor);
    const key = uniqueKey('txn-postcommit');

    vi.spyOn(audit(), 'record').mockRejectedValueOnce(new Error('injected post-commit failure'));
    const first = await book(doctor, patient, '11:00', key);
    expect(first.status).toBe(500);

    const retry = await book(doctor, patient, '11:00', key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBe('true');
    expect(await harness.prisma.appointment.count({ where: { doctorId: doctor.id } })).toBe(1);
    const stored = await harness.prisma.appointment.findFirstOrThrow({
      where: { doctorId: doctor.id },
      select: { publicId: true },
    });
    expect(dataOf<{ id: string }>(retry).id).toBe(stored.publicId);
  });

  it('a rolled-back operation leaves no record, and the retry executes', async () => {
    const doctor = await seedDoctor('idem-rollback');
    const patient = await seedPatient(doctor);
    const key = uniqueKey('txn-rollback');

    vi.spyOn(outbox(), 'publishWithin').mockRejectedValueOnce(new Error('injected in-transaction failure'));
    const first = await book(doctor, patient, '11:30', key);
    expect(first.status).toBe(500);
    expect(await harness.prisma.appointment.count({ where: { doctorId: doctor.id } })).toBe(0);
    expect(
      await harness.prisma.idempotencyRecord.count({ where: { userId: doctor.userId, key } }),
    ).toBe(0);

    const retry = await book(doctor, patient, '11:30', key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBeUndefined();
    expect(await harness.prisma.appointment.count({ where: { doctorId: doctor.id } })).toBe(1);
  });

  it('a failure storing the result after a successful handler never releases the key', async () => {
    const doctor = await seedDoctor('idem-complete-fail');
    const patient = await seedPatient(doctor);
    const key = uniqueKey('txn-complete');

    vi.spyOn(harness.app.get(IdempotencyStore), 'complete').mockRejectedValueOnce(
      new Error('injected complete() failure'),
    );
    const first = await book(doctor, patient, '12:00', key);
    expect(first.status).toBe(201);

    const retry = await book(doctor, patient, '12:00', key);
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBe('true');
    expect(await harness.prisma.appointment.count({ where: { doctorId: doctor.id } })).toBe(1);
  });

  it('concurrent duplicates never create two operations (16 parallel, one key)', async () => {
    const doctor = await seedDoctor('idem-parallel');
    const patient = await seedPatient(doctor);
    const key = uniqueKey('txn-parallel');

    const responses = await Promise.all(
      Array.from({ length: 16 }, () => book(doctor, patient, '12:30', key)),
    );

    for (const response of responses) {
      expect([201, 409]).toContain(response.status);
      if (response.status === 409) expect(errorBody(response).code).toBe('idempotency_request_in_progress');
    }
    expect(await harness.prisma.appointment.count({ where: { doctorId: doctor.id } })).toBe(1);
  });

  it('prescriptions: a post-commit failure is replayed, one draft', async () => {
    const doctor = await seedDoctor('idem-rx');
    const patient = await seedPatient(doctor);
    const medication = await harness.prisma.medication.findFirstOrThrow({
      where: { name: 'Amoxil' },
      select: { id: true },
    });
    const body = {
      patientId: patient,
      medicationId: medication.id,
      strength: '500 mg',
      dosage: '1 capsule',
      frequency: 'Three times daily',
      durationDays: 7,
      quantity: 21,
      refillsAllowed: 0,
      instructions: 'Take with food.',
      startDate: '2026-09-14T00:00:00.000Z',
    };
    const key = uniqueKey('txn-rx');
    const send = () =>
      request(harness.server)
        .post(PRESCRIPTIONS)
        .set('Authorization', `Bearer ${doctor.token}`)
        .set('Idempotency-Key', key)
        .send(body);

    vi.spyOn(audit(), 'record').mockRejectedValueOnce(new Error('injected post-commit failure'));
    expect((await send()).status).toBe(500);
    const retry = await send();

    expect(retry.status).toBe(201);
    expect(retry.headers['idempotency-replayed']).toBe('true');
    expect(await harness.prisma.prescription.count({ where: { patient: { publicId: patient } } })).toBe(1);
  });

  it('store: a commit marker without a body is never released and answers committed', async () => {
    const doctor = await seedDoctor('idem-marker');
    const store = harness.app.get(IdempotencyStore);
    const request0 = { userId: doctor.userId, key: uniqueKey('txn-marker'), endpoint: 'POST /x', fingerprint: 'a'.repeat(64) };

    const prisma = harness.app.get(PrismaService);
    // As a request: RLS on idempotency_records admits the caller's own rows.
    await runWithTenantContext({ scope: 'self', userId: doctor.userId }, async () => {
      const claim = await store.claim(request0);
      expect(claim.kind).toBe('claimed');
      if (claim.kind !== 'claimed') return;

      await runWithIdempotencyClaim(claim.id, () =>
        prisma.$transaction((tx) => commitIdempotencyWithin(tx)),
      );
      await store.release(claim.id);

      expect(await store.claim(request0)).toEqual({ kind: 'committed' });
    });
  });

  it('store: a claim lost to expiry fences the late original — its transaction rolls back', async () => {
    const doctor = await seedDoctor('idem-fence');
    const store = harness.app.get(IdempotencyStore);
    const request0 = { userId: doctor.userId, key: uniqueKey('txn-fence'), endpoint: 'POST /x', fingerprint: 'b'.repeat(64) };

    const prisma = harness.app.get(PrismaService);
    const asCaller = <T,>(work: () => Promise<T>): Promise<T> =>
      runWithTenantContext({ scope: 'self', userId: doctor.userId }, work);

    const original = await asCaller(() => store.claim(request0));
    if (original.kind !== 'claimed') throw new Error('expected a claim');
    // The original stalls past the 24 h window; a retry re-claims the key.
    await harness.prisma.idempotencyRecord.update({
      where: { id: original.id },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });
    const retry = await asCaller(() => store.claim(request0));
    expect(retry.kind).toBe('claimed');

    const marker = `fence-${uniqueKey('n')}`;
    await expect(
      asCaller(() =>
      runWithIdempotencyClaim(original.id, () =>
        prisma.$transaction(async (tx) => {
          // createMany: no RETURNING — requests may append to the outbox but not read it (D-09).
          await tx.domainEvent.createMany({ data: [{ topic: 'test.fence', payload: {}, dedupeKey: marker }] });
          await commitIdempotencyWithin(tx, { late: true });
        }),
      ),
      ),
    ).rejects.toBeInstanceOf(IdempotencyClaimLost);
    expect(await harness.prisma.domainEvent.count({ where: { dedupeKey: marker } })).toBe(0);
  });
});

// ── D-04 ─────────────────────────────────────────────────────────────────

describe('D-04 — no silent overwrite of a medical record', () => {
  it('two concurrent edits: one wins, the other is 409, and the history is true', async () => {
    const doctor = await seedDoctor('occ-record');
    const patient = await seedPatient(doctor);
    const created = await request(harness.server)
      .post(RECORDS)
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({
        patientId: patient,
        visitDate: '2026-09-10T09:00:00.000Z',
        visitType: 'Consultation',
        priority: 'normal',
        chiefComplaint: 'Original complaint',
        historyOfPresentIllness: 'Gradual onset.',
        physicalExamination: 'Unremarkable.',
      });
    expect(created.status).toBe(201);
    const reference = dataOf<{ id: string }>(created).id;

    // Both requests have read the row and computed their diffs before
    // either writes: each parks at the gate on its way into the write.
    const records = harness.app.get(RecordRepository);
    const realUpdate = records.update.bind(records);
    const gate = createGate();
    vi.spyOn(records, 'update').mockImplementation(async (...args: Parameters<RecordRepository['update']>) => {
      await gate.arrive();
      return realUpdate(...args);
    });

    const edit = (complaint: string) =>
      request(harness.server)
        .patch(`${RECORDS}/${reference}`)
        .set('Authorization', `Bearer ${doctor.token}`)
        .send({ chiefComplaint: complaint })
        .then((response) => response);

    const inFlight = [edit('Edit by A'), edit('Edit by B')];
    await waitUntil(() => (gate.arrivals() >= 2 ? true : undefined), 'both edits to reach the write');
    gate.open();
    const responses = await Promise.all(inFlight);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(errorBody(responses.find((r) => r.status === 409)!).code).toBe('stale_write');

    const versions = await harness.prisma.recordVersion.findMany({
      where: { record: { publicId: reference } },
      select: { changes: true },
    });
    expect(versions).toHaveLength(1);
    const change = (versions[0]?.changes as Record<string, { before: unknown }>)['chiefComplaint'];
    expect(change?.before).toBe('Original complaint');
  });
});

// ── WS4-L4 ───────────────────────────────────────────────────────────────

describe('WS4-L4 — concurrent reschedules of one appointment', () => {
  it('the second, acting on a state it never saw, is 409 rather than a silent win', async () => {
    const doctor = await seedDoctor('l4-reschedule');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '13:00');

    const checker = harness.app.get(SlotConflictChecker);
    const realLock = checker.underScheduleLock.bind(checker);
    const gate = createGate();
    vi.spyOn(checker, 'underScheduleLock').mockImplementation(async (ids, work) => {
      await gate.arrive();
      return realLock(ids, work);
    });

    const move = (time: string) =>
      post(doctor, `${APPOINTMENTS}/${id}/reschedule`, { dateTime: slot(time), reason: 'Clinic request' });
    const inFlight = [move('14:00'), move('15:00')];
    await waitUntil(() => (gate.arrivals() >= 2 ? true : undefined), 'both reschedules to have read the row');
    gate.open();
    const responses = await Promise.all(inFlight);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(errorBody(responses.find((r) => r.status === 409)!).code).toBe('stale_write');
    expect(await eventsFor(id, 'appointment.rescheduled')).toBe(1);
  });
});

// ── WS4-L3 ───────────────────────────────────────────────────────────────

describe('WS4-L3 — propose-slots is one transaction', () => {
  it('a failed proposal insert leaves the appointment pending', async () => {
    const doctor = await seedDoctor('l3-propose');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '16:00');
    // A patient request is the state propose-slots starts from; seeded as
    // the owner with the transition trigger off for this one statement.
    await harness.prisma.$transaction([
      harness.prisma.$executeRaw`SET LOCAL session_replication_role = replica`,
      harness.prisma.$executeRaw`UPDATE appointments SET status = 'pending' WHERE public_id = ${id}`,
    ]);

    vi.spyOn(harness.app.get(AppointmentRepository), 'createProposal').mockRejectedValueOnce(
      new Error('injected proposal failure'),
    );
    const proposed = await post(doctor, `${APPOINTMENTS}/${id}/propose-slots`, {
      slots: [slot('16:30')],
      reason: 'Doctor unavailable',
    });

    expect(proposed.status).toBe(500);
    expect(await statusOf(id)).toBe('PENDING');
    expect(await eventsFor(id, 'appointment.slots_proposed')).toBe(0);
  });
});

// ── WS4-L2 ───────────────────────────────────────────────────────────────

describe('WS4-L2 — the exclusion backstop is a 409, not a 500', () => {
  it('reads the driver-adapter shape of a real 23P01', async () => {
    const doctor = await seedDoctor('l2-shape');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:00');
    const existing = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: id } });

    let caught: unknown;
    try {
      await harness.prisma.appointment.create({
        data: {
          publicId: `APT-X${String(Date.now()).slice(-8)}`,
          patientId: existing.patientId,
          doctorId: existing.doctorId,
          hospitalId: existing.hospitalId,
          hospitalMedicalRecordId: existing.hospitalMedicalRecordId,
          doctorEmploymentId: existing.doctorEmploymentId,
          visitTypeId: existing.visitTypeId,
          startsAt: new Date(existing.startsAt.getTime() + 10 * 60_000),
          durationMin: 30,
          reason: 'Overlap probe',
          status: 'SCHEDULED',
        },
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeDefined();
    expect(
      isExclusionViolation(caught, 'appointments_no_overlap'),
      `${String((caught as Error).message)} ${JSON.stringify(caught)}`,
    ).toBe(true);
    // Negative control: it is not mistaken for a unique violation, and an
    // unrelated error is not read as an exclusion.
    expect(isUniqueViolation(caught)).toBe(false);
    expect(isExclusionViolation(new Error('boom'))).toBe(false);
  });

  it('a booking that skipped the app check gets 409 slot_conflict', async () => {
    const doctor = await seedDoctor('l2-http');
    const patient = await seedPatient(doctor);
    await bookOk(doctor, patient, '10:00');

    // A writer that does not run the check: only the database refuses it.
    vi.spyOn(harness.app.get(SlotConflictChecker), 'assertBookable').mockImplementation(
      (_req: BookabilityRequest) => Promise.resolve(),
    );
    const overlapping = await book(doctor, patient, '10:15');

    expect(overlapping.status).toBe(409);
    expect(errorBody(overlapping).code).toBe('slot_conflict');
  });
});

// ── BE-1 re-verified ─────────────────────────────────────────────────────

describe('BE-1 still holds after the restructuring', () => {
  it('64 parallel bookings of one slot → exactly one', async () => {
    const doctor = await seedDoctor('be1-64');
    const patient = await seedPatient(doctor);

    const responses = await Promise.all(Array.from({ length: 64 }, () => book(doctor, patient, '17:00')));

    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    for (const response of responses.filter((r) => r.status !== 201)) {
      expect([409, 503]).toContain(response.status);
    }
    expect(
      await harness.prisma.appointment.count({ where: { doctorId: doctor.id, status: 'SCHEDULED' } }),
    ).toBe(1);
  }, 60_000);
});
