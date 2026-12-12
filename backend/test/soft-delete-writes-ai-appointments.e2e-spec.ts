import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';
import {
  type ActionAppointmentRow,
  PatientBookingRepository,
} from '../src/modules/appointments/repositories/patient-booking.repository';
import { runAsSystem } from '../src/shared/database';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';
import { retireOpenAppointments } from './support/open-appointments';
import { body as mailBody } from './support/smtp-sink';

/**
 * #280 — the appointment compare-and-set writes ignore removed rows.
 *
 * `appointments.deleted_at` is not written by any route today, so a removed
 * appointment reaches these writes only through a race (the row is read or
 * locked without the soft-delete filter, a raw `SELECT … FOR UPDATE` or a
 * transaction client). The repositories are therefore driven directly: a
 * removed row must answer the existing lost-race result (`null`, `false`,
 * `'stale'`) and stay byte-identical; a live row behaves as before.
 *
 * The `ai` repositories needed no behaviour change (their remaining writes
 * touch or lock a thread read live in the same request and are annotated),
 * so their coverage is the existing `patient-ai*` / `ai-assistant` specs.
 * The allergy revive that must keep working is covered by
 * `patients-clinical.e2e-spec.ts` ("allergy re-recording after removal").
 */
vi.setConfig({ testTimeout: 120_000 });

/**
 * The repositories are called outside any request, so they get the context
 * the database requires of every app query. `system` is enough here: what is
 * under test is each write's own `deletedAt` condition, not the RLS policy,
 * and under the restricted runtime role (`test:e2e:runtime-role`) a call with
 * no context would see no row at all and pass or fail for the wrong reason.
 */
const asSystem = <T>(work: () => Promise<T>): Promise<T> => runAsSystem(work);

let harness: AuthHarness;
let appointments: AppointmentRepository;
let booking: PatientBookingRepository;

const PREFIX = '/api/v1';
const REGISTER = `${PREFIX}/auth/register`;
const LOGIN = `${PREFIX}/auth/login`;
const VERIFY = `${PREFIX}/auth/verify-email`;
const ME_APPOINTMENTS = `${PREFIX}/me/appointments`;
const STAFF = `${PREFIX}/appointments`;
const AVAILABILITY = `${PREFIX}/me/availability`;
const PASSWORD = 'Medora123!';
const PATIENT_TAG = 'sdwa';
const SPECIALTY = 'E2E Soft Delete Medicine';

interface Doctor {
  readonly token: string;
  readonly doctorId: string;
  readonly hospitalId: string;
  readonly employmentId: string;
}

interface Session {
  readonly token: string;
  readonly userId: string;
}

let recordIds: string[] = [];
let doctorA: Doctor;
let doctorB: Doctor;
let patientSession: Session;
let dayIndex = 0;

/** A distinct far-future day per call, so no two cases collide on a slot. */
function nextStart(time = '10:00'): Date {
  dayIndex += 1;
  const base = Date.parse('2031-03-03T00:00:00.000Z') + dayIndex * 86_400_000;
  const [h, m] = time.split(':').map(Number);
  return new Date(base + (h! * 60 + m!) * 60_000);
}

function week(): unknown[] {
  return ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => ({
    weekday,
    open: true,
    windows: [{ start: '00:00', end: '23:59' }],
    breaks: [],
  }));
}

async function seedDoctor(local: string, hospitalId: string): Promise<Doctor> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await harness.prisma.doctor.update({ where: { id: doctorId }, data: { specialty: SPECIALTY } });
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId, endedAt: null },
    select: { id: true },
  });
  const token = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  await request(harness.server)
    .put(AVAILABILITY)
    .set('Authorization', `Bearer ${token}`)
    .send({ week: week(), defaultDurationMin: 30, bufferMin: 0 })
    .expect(200);
  return { token, doctorId, hospitalId, employmentId: employment.id };
}

async function seedPatient(index: number): Promise<Session> {
  const email = testEmail(`sdwa-p${index}-${randomUUID().slice(0, 6)}`);
  await request(harness.server)
    .post(REGISTER)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(VERIFY)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: PASSWORD })
    .expect(200);
  const row = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
  await harness.prisma.patient.update({
    where: { id: recordIds[index]! },
    data: { userId: row.id },
  });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: row.id };
}

async function publishSlot(doctor: Doctor, startsAt: Date): Promise<string> {
  const slot = await harness.prisma.publishedSlot.create({
    data: {
      hospitalId: doctor.hospitalId,
      doctorEmploymentId: doctor.employmentId,
      startsAt,
      durationMinutes: 30,
    },
    select: { id: true },
  });
  return slot.id;
}

/** Books a fresh slot of `doctor` as the patient and has the doctor confirm it. */
async function confirmed(doctor: Doctor): Promise<{ reference: string; slotId: string }> {
  const slotId = await publishSlot(doctor, nextStart());
  const response = await request(harness.server)
    .post(ME_APPOINTMENTS)
    .set('Authorization', `Bearer ${patientSession.token}`)
    .set('Idempotency-Key', randomUUID())
    .send({ slotId, reason: 'Routine check' });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const reference = dataOf<{ id: string }>(response).id;
  const approved = await request(harness.server)
    .post(`${STAFF}/${reference}/approve`)
    .set('Authorization', `Bearer ${doctor.token}`);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return { reference, slotId };
}

const rowOf = (reference: string) =>
  harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: reference } });

const remove = (reference: string) =>
  harness.prisma.appointment.update({
    where: { publicId: reference },
    data: { deletedAt: new Date() },
  });

const eventCount = (appointmentId: string) =>
  harness.prisma.appointmentEvent.count({ where: { appointmentId } });

async function actionRow(reference: string): Promise<ActionAppointmentRow> {
  return harness.prisma.appointment.findUniqueOrThrow({
    where: { publicId: reference },
    select: {
      id: true,
      publicId: true,
      patientId: true,
      doctorId: true,
      status: true,
      startsAt: true,
      durationMin: true,
      hospitalId: true,
      doctorEmploymentId: true,
      publishedSlotId: true,
      updatedAt: true,
      patient: { select: { publicId: true } },
    },
  });
}

beforeAll(async () => {
  harness = await createAuthHarness('soft-delete-writes-ai-appointments');
  appointments = harness.app.get(AppointmentRepository);
  booking = harness.app.get(PatientBookingRepository);
  recordIds = (await createPatientRecords(harness.prisma, PATIENT_TAG, 1)).map((r) => r.id);
  const hospitalId = await fixtureHospital(harness.prisma);
  doctorA = await seedDoctor('sdwa-a', hospitalId);
  doctorB = await seedDoctor('sdwa-b', hospitalId);
  patientSession = await seedPatient(0);
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, PATIENT_TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

// D1: five open future appointments per patient — each case starts clear.
beforeEach(async () => {
  await retireOpenAppointments(harness.prisma, recordIds);
});

describe('AppointmentRepository.transition (status compare-and-set)', () => {
  const cancel = (appointmentId: string) =>
    asSystem(() =>
      appointments.transition({
        appointmentId,
        from: 'CONFIRMED',
        to: 'CANCELLED',
        action: 'CANCEL',
        actorId: patientSession.userId,
        actorName: 'Test actor',
        reason: 'Cleared',
        cancelledReason: 'Cleared',
      }),
    );

  it('answers null for a removed appointment and leaves it and its history untouched', async () => {
    const { reference } = await confirmed(doctorA);
    await remove(reference);
    const before = await rowOf(reference);
    const events = await eventCount(before.id);

    expect(await cancel(before.id)).toBeNull();

    expect(await rowOf(reference)).toEqual(before);
    expect(await eventCount(before.id)).toBe(events);
  });

  it('still moves a live appointment and records the event', async () => {
    const { reference } = await confirmed(doctorA);
    const before = await rowOf(reference);
    const events = await eventCount(before.id);

    expect(await cancel(before.id)).not.toBeNull();

    expect((await rowOf(reference)).status).toBe('CANCELLED');
    expect(await eventCount(before.id)).toBe(events + 1);
  });
});

describe('AppointmentRepository.reassignTo (admin reassignment)', () => {
  const reassign = (appointmentId: string) =>
    asSystem(() =>
      appointments.reassignTo({
        appointmentId,
        fromDoctorId: doctorA.doctorId,
        toDoctorId: doctorB.doctorId,
        actorId: patientSession.userId,
        actorName: 'Test actor',
        reason: 'Cover',
      }),
    );

  it('answers null for a removed appointment and does not move it', async () => {
    const { reference } = await confirmed(doctorA);
    await remove(reference);
    const before = await rowOf(reference);
    const events = await eventCount(before.id);

    expect(await reassign(before.id)).toBeNull();

    expect(await rowOf(reference)).toEqual(before);
    expect(await eventCount(before.id)).toBe(events);
  });

  it('still reassigns a live appointment', async () => {
    const { reference } = await confirmed(doctorA);
    const id = (await rowOf(reference)).id;

    expect(await reassign(id)).not.toBeNull();

    expect((await rowOf(reference)).doctorId).toBe(doctorB.doctorId);
  });
});

describe('PatientBookingRepository.cancel (patient cancellation)', () => {
  const cancel = async (reference: string) => {
    const appointment = await actionRow(reference);
    return asSystem(() =>
      booking.cancel({
        appointment,
        userId: patientSession.userId,
        actorName: 'Test patient',
        cancelledReason: 'Cannot attend',
        reasonCode: 'other',
      }),
    );
  };

  it('answers false for a removed appointment and leaves it untouched', async () => {
    const { reference } = await confirmed(doctorA);
    const row = await actionRow(reference);
    await remove(reference);
    const before = await rowOf(reference);
    const events = await eventCount(row.id);

    expect(
      await asSystem(() =>
        booking.cancel({
          appointment: row,
          userId: patientSession.userId,
          actorName: 'Test patient',
          cancelledReason: 'Cannot attend',
          reasonCode: 'other',
        }),
      ),
    ).toBe(false);

    expect(await rowOf(reference)).toEqual(before);
    expect(await eventCount(row.id)).toBe(events);
  });

  it('still cancels a live appointment', async () => {
    const { reference } = await confirmed(doctorA);

    expect(await cancel(reference)).toBe(true);

    expect((await rowOf(reference)).status).toBe('CANCELLED');
  });
});

describe('PatientBookingRepository.approve (reschedule request approval)', () => {
  async function pendingRequest(): Promise<{
    reference: string;
    requestId: string;
    newSlotId: string;
  }> {
    const { reference } = await confirmed(doctorA);
    const newSlotId = await publishSlot(doctorA, nextStart('14:00'));
    const response = await request(harness.server)
      .post(`${ME_APPOINTMENTS}/${reference}/reschedule-requests`)
      .set('Authorization', `Bearer ${patientSession.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: newSlotId });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    return { reference, requestId: dataOf<{ id: string }>(response).id, newSlotId };
  }

  const approve = (requestId: string, newSlotId: string) =>
    asSystem(async () =>
      booking.approve({
        requestId,
        doctorId: doctorA.doctorId,
        slot: (await booking.slot(newSlotId))!,
        assertMovable: () => undefined,
        userId: patientSession.userId,
        actorName: 'Test doctor',
      }),
    );

  it('answers stale for a removed appointment and does not move it', async () => {
    const { reference, requestId, newSlotId } = await pendingRequest();
    await remove(reference);
    const before = await rowOf(reference);

    expect((await approve(requestId, newSlotId)).kind).toBe('stale');

    expect(await rowOf(reference)).toEqual(before);
  });

  it('still moves a live appointment to the requested slot', async () => {
    const { reference, requestId, newSlotId } = await pendingRequest();

    expect((await approve(requestId, newSlotId)).kind).toBe('approved');

    const after = await rowOf(reference);
    expect(after.status).toBe('RESCHEDULED');
    expect(after.publishedSlotId).toBe(newSlotId);
  });
});
