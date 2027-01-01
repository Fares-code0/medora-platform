import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import {
  createPatientRecords,
  destroyPatientRecords,
  type PatientRecord,
} from './support/patient-fixture';
import { retireOpenAppointments } from './support/open-appointments';
import { body as mailBody } from './support/smtp-sink';

/**
 * Patient appointment actions end to end (ADR-049): booking a published
 * slot, cancelling before the start, and the reschedule-request lifecycle
 * with the clinic's approve / reject.
 *
 * Runs unchanged under the restricted runtime role with tenant context on
 * (`npm run test:e2e:runtime-role -- test/patient-booking.e2e-spec.ts`),
 * which is what proves the RLS paths: a patient request in `patient`
 * scope, the booking transaction in the slot hospital's scope.
 */
// Each case signs up and links its own accounts; under the runtime role
// (tenant context on) that alone approaches the 5 s default.
vi.setConfig({ testTimeout: 120_000 });

let harness: AuthHarness;

const PREFIX = '/api/v1';
const REGISTER = `${PREFIX}/auth/register`;
const LOGIN = `${PREFIX}/auth/login`;
const VERIFY = `${PREFIX}/auth/verify-email`;
const ME_APPOINTMENTS = `${PREFIX}/me/appointments`;
const STAFF = `${PREFIX}/appointments`;
const PASSWORD = 'Medora123!';
const PATIENT_TAG = 'pbk';

interface Session {
  readonly token: string;
  readonly userId: string;
}

interface Doctor {
  readonly token: string;
  readonly doctorId: string;
  readonly hospitalId: string;
  readonly employmentId: string;
}

interface Detail {
  id: string;
  status: string;
  startsAt: string;
  durationMin: number;
  hospital: { id: string; name: string } | null;
  availableActions: string[];
  cancelledReason: string | null;
  pendingRescheduleRequest: RequestView | null;
  events: { action: string; actor: string }[];
}

interface StaffRequestView extends RequestView {
  patient: { id: string; name: string; mrn: string; phone: string; age: number; gender: string };
  appointment: { startsAt: string; durationMin: number; status: string };
  doctor: { id: string; name: string };
  hospital: { id: string; name: string };
}

interface StaffQueue {
  items: StaffRequestView[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

interface RequestView {
  id: string;
  appointmentId: string;
  status: string;
  requestedSlot: { id: string; startsAt: string; durationMin: number };
  note: string | null;
  decisionReason: string | null;
  decidedAt: string | null;
}

let records: PatientRecord[];
let doctorA: Doctor;
let doctorB: Doctor;
let slotHour = 0;

beforeAll(async () => {
  harness = await createAuthHarness('patient-booking');
  records = await createPatientRecords(harness.prisma, PATIENT_TAG, 4);
  doctorA = await seedDoctor('dra', 'pbka');
  doctorB = await seedDoctor('drb', 'pbkb');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, PATIENT_TAG);
  await harness.prisma.insuranceProvider.deleteMany({ where: { name: 'E2E patient-booking insurer' } });
  // Employments, their slots and the appointments on them go with the
  // suite's staffing (`deleteWithDependents`).
  await harness.reset();
  await harness.close();
}, 120_000);

beforeEach(async () => {
  // D1: five open future appointments per patient — each case starts clear.
  await retireOpenAppointments(harness.prisma, records.map((r) => r.id));
  // Unlink this file's patient records from the previous test's accounts
  // (the accounts are deleted by `reset()` below; `user_id` is SET NULL).
  await harness.prisma.patientInsurance.deleteMany({
    where: { patient: { publicId: { in: records.map((r) => r.publicId) } } },
  });
});

async function signUp(local: string, role = 'patient'): Promise<Session> {
  const email = testEmail(`${local}-${randomUUID().slice(0, 6)}`);
  await request(harness.server).post(REGISTER).send(registrationBody({ email, role })).expect(201);
  await request(harness.server)
    .post(VERIFY)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server).post(LOGIN).send({ email, password: PASSWORD }).expect(200);
  const row = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: row.id };
}

/** A patient account linked to record `index` (fixture-only link, as the contract allows in tests). */
async function patient(index: number): Promise<Session> {
  const session = await signUp(`p${index}`);
  await harness.prisma.patient.update({ where: { id: records[index]!.id }, data: { userId: session.userId } });
  return session;
}

async function seedDoctor(local: string, hospitalKey: string): Promise<Doctor> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const hospitalId = await fixtureHospital(harness.prisma, hospitalKey);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId, endedAt: null },
    select: { id: true },
  });
  const token = dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
  return { token, doctorId, hospitalId, employmentId: employment.id };
}

/** A fresh published slot for `doctor`, an hour after the previous one. */
async function publishSlot(doctor: Doctor, options: { startsAt?: Date; withdrawn?: boolean } = {}): Promise<string> {
  slotHour += 1;
  const startsAt = options.startsAt ?? new Date(Date.UTC(2031, 0, 1, 0, 0) + slotHour * 3_600_000);
  const slot = await harness.prisma.publishedSlot.create({
    data: {
      hospitalId: doctor.hospitalId,
      doctorEmploymentId: doctor.employmentId,
      startsAt,
      durationMinutes: 30,
      ...(options.withdrawn === true ? { withdrawnAt: new Date() } : {}),
    },
    select: { id: true },
  });
  return slot.id;
}

function book(session: Session, slotId: string, key: string = randomUUID()) {
  return request(harness.server)
    .post(ME_APPOINTMENTS)
    .set('Authorization', `Bearer ${session.token}`)
    .set('Idempotency-Key', key)
    .send({ slotId, reason: 'Routine check' });
}

async function booked(session: Session, slotId: string): Promise<Detail> {
  const response = await book(session, slotId);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return dataOf<Detail>(response);
}

async function confirm(appointmentId: string): Promise<void> {
  const response = await request(harness.server)
    .post(`${STAFF}/${appointmentId}/approve`)
    .set('Authorization', `Bearer ${doctorA.token}`);
  expect(response.status, JSON.stringify(response.body)).toBe(200);
}

function requestMove(session: Session, appointmentId: string, slotId: string) {
  return request(harness.server)
    .post(`${ME_APPOINTMENTS}/${appointmentId}/reschedule-requests`)
    .set('Authorization', `Bearer ${session.token}`)
    .set('Idempotency-Key', randomUUID())
    .send({ slotId, note: 'Mornings suit me better' });
}

function cancel(session: Session, appointmentId: string, reasonCode = 'schedule_conflict') {
  return request(harness.server)
    .post(`${ME_APPOINTMENTS}/${appointmentId}/cancel`)
    .set('Authorization', `Bearer ${session.token}`)
    .send({ reasonCode, note: 'Work trip' });
}

describe('slots and visit types', () => {
  it('lists only published, unbooked, future, non-withdrawn slots', async () => {
    const me = await patient(0);
    const open = await publishSlot(doctorA);
    const taken = await publishSlot(doctorA);
    const withdrawn = await publishSlot(doctorA, { withdrawn: true });
    await booked(me, taken);

    const response = await request(harness.server)
      .get(`${PREFIX}/patient/doctors/${doctorA.doctorId}/slots?from=2031-01-01T00:00:00Z&to=2031-01-31T00:00:00Z`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    const ids = dataOf<{ id: string; hospital: { id: string } }[]>(response).map((slot) => slot.id);

    expect(ids).toContain(open);
    expect(ids).not.toContain(taken);
    expect(ids).not.toContain(withdrawn);
  });

  it('refuses a window over 31 days', async () => {
    const me = await patient(0);
    await request(harness.server)
      .get(`${PREFIX}/patient/doctors/${doctorA.doctorId}/slots?from=2031-01-01T00:00:00Z&to=2031-03-01T00:00:00Z`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(422);
  });

  it('serves the active visit types to a patient and refuses a doctor', async () => {
    const me = await patient(0);
    const response = await request(harness.server)
      .get(`${PREFIX}/patient/visit-types`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(dataOf<{ name: string }[]>(response).map((v) => v.name)).toContain('Consultation');

    const denied = await request(harness.server)
      .get(`${PREFIX}/patient/visit-types`)
      .set('Authorization', `Bearer ${doctorA.token}`);
    expect(denied.status).toBe(403);
    expect(errorBody(denied).code).toBe('patient_only');
  });
});

describe('POST /me/appointments', () => {
  it('books a slot as pending, opens the hospital record, and offers cancel', async () => {
    const me = await patient(1);
    const slot = await publishSlot(doctorA);

    const detail = await booked(me, slot);

    expect(detail.status).toBe('pending');
    expect(detail.hospital?.id).toBe(doctorA.hospitalId);
    expect(typeof detail.hospital?.name).toBe('string');
    expect(detail.availableActions).toEqual(['cancel']);
    expect(detail.pendingRescheduleRequest).toBeNull();
    expect(detail.events[0]).toMatchObject({ action: 'created', actor: 'patient' });

    const row = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: detail.id } });
    expect(row.publishedSlotId).toBe(slot);
    expect(row.hospitalId).toBe(doctorA.hospitalId);
    const record = await harness.prisma.hospitalMedicalRecord.findUnique({
      where: { patientId_hospitalId: { patientId: records[1]!.id, hospitalId: doctorA.hospitalId } },
    });
    expect(record).not.toBeNull();
    expect(row.hospitalMedicalRecordId).toBe(record!.id);
  });

  it('opens the record again at a hospital that had removed the patient, and at no other (DR-03)', async () => {
    const patientId = records[2]!.id;
    const me = await patient(2);
    const record = { patientId_hospitalId: { patientId, hospitalId: doctorA.hospitalId } };
    const elsewhere = { patientId_hospitalId: { patientId, hospitalId: doctorB.hospitalId } };
    await harness.prisma.hospitalMedicalRecord.deleteMany({ where: { patientId, appointments: { none: {} } } });
    for (const { hospitalId } of [doctorA, doctorB]) {
      const { id } = await harness.prisma.hospitalMedicalRecord.upsert({
        where: { patientId_hospitalId: { patientId, hospitalId } },
        create: { patientId, hospitalId, deletedAt: new Date() },
        update: { deletedAt: new Date() },
      });
      await harness.prisma.hospitalPatientState.updateMany({
        where: { hospitalMedicalRecordId: id },
        data: { status: 'DISCHARGED', riskLevel: 'HIGH' },
      });
    }

    const detail = await booked(me, await publishSlot(doctorA));

    const select = { id: true, deletedAt: true, state: { select: { status: true, riskLevel: true } } } as const;
    const opened = await harness.prisma.hospitalMedicalRecord.findUniqueOrThrow({ where: record, select });
    expect(opened).toMatchObject({ deletedAt: null, state: { status: 'ACTIVE', riskLevel: 'HIGH' } });
    const row = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: detail.id } });
    expect(row).toMatchObject({ hospitalMedicalRecordId: opened.id, isNewPatient: false });
    const other = await harness.prisma.hospitalMedicalRecord.findUniqueOrThrow({ where: elsewhere, select });
    expect(other.deletedAt).not.toBeNull();
    expect(other.state).toEqual({ status: 'DISCHARGED', riskLevel: 'HIGH' });
  });

  it('refuses a reschedule request for a pending booking (409), exactly as availableActions says, until it is confirmed', async () => {
    // Audit X-1 (2026-12-16): the patient app's contract probe booked and then
    // requested a reschedule at once, and got 409. Owner decision 5 allows a
    // request only from SCHEDULED / CONFIRMED / RESCHEDULED; a fresh booking is
    // PENDING. The route and availableActions must agree, so the app never
    // offers an action the server refuses.
    const me = await patient(1);
    const detail = await booked(me, await publishSlot(doctorA));
    expect(detail.status).toBe('pending');
    expect(detail.availableActions).not.toContain('reschedule');

    const refused = await requestMove(me, detail.id, await publishSlot(doctorA));
    expect(refused.status, JSON.stringify(refused.body)).toBe(409);
    expect(errorBody(refused)).toMatchObject({
      code: 'conflict',
      detail: 'A reschedule can be requested only for a scheduled or confirmed appointment',
    });
    const history = await request(harness.server)
      .get(`${ME_APPOINTMENTS}/${detail.id}/reschedule-requests`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(dataOf<RequestView[]>(history)).toEqual([]);

    await confirm(detail.id);
    const confirmed = dataOf<Detail>(
      await request(harness.server)
        .get(`${ME_APPOINTMENTS}/${detail.id}`)
        .set('Authorization', `Bearer ${me.token}`)
        .expect(200),
    );
    expect(confirmed.availableActions).toEqual(['cancel', 'reschedule']);
    const accepted = await requestMove(me, detail.id, await publishSlot(doctorA));
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(201);
  });

  it('gives exactly one 201 to N concurrent bookings of one slot', async () => {
    const first = await patient(1);
    const second = await patient(2);
    const slot = await publishSlot(doctorA);

    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, index) => book(index % 2 === 0 ? first : second, slot)),
    );
    const statuses = responses.map((response) => response.status).sort();

    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 409)).toHaveLength(5);
    for (const response of responses.filter((r) => r.status === 409)) {
      expect(errorBody(response).code).toBe('slot_taken');
    }
    expect(await harness.prisma.appointment.count({ where: { publishedSlotId: slot } })).toBe(1);
  });

  it('replays the same appointment for a repeated Idempotency-Key', async () => {
    const me = await patient(1);
    const slot = await publishSlot(doctorA);
    const key = randomUUID();

    const first = await book(me, slot, key).expect(201);
    const replay = await book(me, slot, key).expect(201);

    expect(dataOf<Detail>(replay).id).toBe(dataOf<Detail>(first).id);
    expect(replay.headers['idempotency-replayed']).toBe('true');
    expect(await harness.prisma.appointment.count({ where: { publishedSlotId: slot } })).toBe(1);
  });

  it('requires the Idempotency-Key header', async () => {
    const me = await patient(1);
    const slot = await publishSlot(doctorA);
    const response = await request(harness.server)
      .post(ME_APPOINTMENTS)
      .set('Authorization', `Bearer ${me.token}`)
      .send({ slotId: slot, reason: 'Routine check' });
    expect(response.status).toBe(422);
  });

  it('refuses a withdrawn, a past and a booked slot, and an unknown one', async () => {
    const me = await patient(1);
    const other = await patient(2);

    const withdrawn = await publishSlot(doctorA, { withdrawn: true });
    expect((await book(me, withdrawn)).status).toBe(404);

    const past = await publishSlot(doctorA, { startsAt: new Date('2024-01-01T09:00:00Z') });
    const pastResponse = await book(me, past);
    expect(pastResponse.status).toBe(409);
    expect(errorBody(pastResponse).code).toBe('slot_taken');

    const taken = await publishSlot(doctorA);
    await booked(other, taken);
    const takenResponse = await book(me, taken);
    expect(takenResponse.status).toBe(409);
    expect(errorBody(takenResponse).code).toBe('slot_taken');

    expect((await book(me, randomUUID())).status).toBe(404);
  });

  it('answers 409 patient_not_linked for an unlinked patient account', async () => {
    const unlinked = await signUp('unlinked');
    const response = await book(unlinked, await publishSlot(doctorA));
    expect(response.status).toBe(409);
    expect(errorBody(response).code).toBe('patient_not_linked');
  });

  it('answers 403 patient_only to a non-patient role', async () => {
    const response = await request(harness.server)
      .post(ME_APPOINTMENTS)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: await publishSlot(doctorA), reason: 'Routine check' });
    expect(response.status).toBe(403);
    expect(errorBody(response).code).toBe('patient_only');
  });

  it('refuses an insured patient at a hospital that does not cover the provider (OD-14)', async () => {
    const me = await patient(3);
    const provider = await harness.prisma.insuranceProvider.upsert({
      where: { name: 'E2E patient-booking insurer' },
      create: { name: 'E2E patient-booking insurer' },
      update: {},
      select: { id: true },
    });
    await harness.prisma.patientInsurance.create({
      data: { patientId: records[3]!.id, providerId: provider.id, policyNumber: `POL-${randomUUID().slice(0, 8)}` },
    });

    const response = await book(me, await publishSlot(doctorA));
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('insurance_not_covered');
  });
});

describe('POST /me/appointments/:id/cancel', () => {
  it('cancels before the start, stores the closed reason, and frees the slot', async () => {
    const me = await patient(1);
    const other = await patient(2);
    const slot = await publishSlot(doctorA);
    const detail = await booked(me, slot);

    const response = await cancel(me, detail.id).expect(200);
    const cancelled = dataOf<Detail>(response);
    expect(cancelled.status).toBe('cancelled');
    // The patient reads the closed code (#79); the clinic's row keeps the note.
    expect(cancelled.cancelledReason).toBe('patient:schedule_conflict');
    expect(JSON.stringify(response.body)).not.toContain('Work trip');
    const read = await request(harness.server)
      .get(`/api/v1/me/appointments/${detail.id}`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(JSON.stringify(read.body)).not.toContain('Work trip');
    expect(
      await harness.prisma.appointment.findUniqueOrThrow({
        where: { publicId: detail.id },
        select: { cancelledReason: true },
      }),
    ).toEqual({ cancelledReason: 'patient:schedule_conflict — Work trip' });
    expect(cancelled.availableActions).toEqual([]);

    // The freed slot is bookable again.
    await booked(other, slot);

    // The patient is not notified of their own act; the doctor is.
    const events = await harness.prisma.domainEvent.findMany({
      where: { payload: { path: ['appointmentId'], equals: detail.id } },
      select: { topic: true },
    });
    const topics = events.map((event) => event.topic);
    expect(topics).toContain('appointment.cancelled_by_patient');
    expect(topics).not.toContain('appointment.cancelled');
  });

  // Migration 20261231030100 (#174) lets a patient session store an event of
  // exactly this shape and no other, so the two must not drift apart.
  it.each([
    ['with a note', { reasonCode: 'schedule_conflict', note: 'Work trip' }, 'patient:schedule_conflict — Work trip'],
    ['without a note', { reasonCode: 'feeling_better' }, 'patient:feeling_better'],
  ])('writes one history event of the shape the database requires, %s', async (_case, body, reason) => {
    const me = await patient(1);
    // The account's name signs the event, never the chart's.
    await harness.prisma.user.update({ where: { id: me.userId }, data: { displayName: 'Account Name 174' } });
    const detail = await booked(me, await publishSlot(doctorA));
    await request(harness.server)
      .post(`${ME_APPOINTMENTS}/${detail.id}/cancel`)
      .set('Authorization', `Bearer ${me.token}`)
      .send(body)
      .expect(200);

    const events = await harness.prisma.appointmentEvent.findMany({
      where: { appointment: { publicId: detail.id }, toStatus: 'CANCELLED' },
      select: { fromStatus: true, reason: true, detail: true, actorName: true, actorId: true },
    });
    expect(events).toEqual([
      {
        fromStatus: 'PENDING',
        reason,
        detail: { by: 'patient', reasonCode: body.reasonCode },
        actorName: 'Account Name 174',
        actorId: me.userId,
      },
    ]);
  });

  it('refuses after the start (409) and on a terminal appointment (409)', async () => {
    const me = await patient(1);
    const visitType = await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } });
    const started = await harness.prisma.appointment.create({
      data: {
        publicId: `APT-Tpbk-${Math.floor(Math.random() * 1_000_000)}`,
        patientId: records[1]!.id,
        doctorId: doctorA.doctorId,
        visitTypeId: visitType.id,
        startsAt: new Date(Date.now() - 60_000),
        durationMin: 30,
        status: 'CONFIRMED',
        reason: 'Started already',
      },
      select: { publicId: true },
    });
    const late = await cancel(me, started.publicId);
    expect(late.status).toBe(409);
    expect(errorBody(late).detail).toBeTruthy();

    const detail = await booked(me, await publishSlot(doctorA));
    await cancel(me, detail.id).expect(200);
    expect((await cancel(me, detail.id)).status).toBe(409);
  });

  it('answers 404 for another patient’s appointment and refuses an unknown reason', async () => {
    const me = await patient(1);
    const other = await patient(2);
    const theirs = await booked(other, await publishSlot(doctorA));

    expect((await cancel(me, theirs.id)).status).toBe(404);
    expect((await cancel(other, theirs.id, 'because')).status).toBe(422);
  });
});

describe('reschedule requests', () => {
  async function confirmedAppointment(session: Session): Promise<{ detail: Detail; slot: string }> {
    const slot = await publishSlot(doctorA);
    const detail = await booked(session, slot);
    await confirm(detail.id);
    return { detail, slot };
  }

  it('create → staff approve moves the same row to the new slot and frees the old one', async () => {
    const me = await patient(1);
    const other = await patient(2);
    const { detail, slot: oldSlot } = await confirmedAppointment(me);
    const target = await publishSlot(doctorA);

    const before = dataOf<Detail>(
      await request(harness.server)
        .get(`${ME_APPOINTMENTS}/${detail.id}`)
        .set('Authorization', `Bearer ${me.token}`)
        .expect(200),
    );
    expect(before.availableActions).toEqual(['cancel', 'reschedule']);

    const created = await requestMove(me, detail.id, target);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const view = dataOf<RequestView>(created);
    expect(view).toMatchObject({ appointmentId: detail.id, status: 'pending', note: 'Mornings suit me better' });
    expect(view.requestedSlot.id).toBe(target);

    const pendingDetail = dataOf<Detail>(
      await request(harness.server)
        .get(`${ME_APPOINTMENTS}/${detail.id}`)
        .set('Authorization', `Bearer ${me.token}`)
        .expect(200),
    );
    expect(pendingDetail.pendingRescheduleRequest?.id).toBe(view.id);
    expect(pendingDetail.availableActions).toEqual(['cancel']);

    const queue = await request(harness.server)
      .get(`${STAFF}/reschedule-requests?status=pending&pageSize=100`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .expect(200);
    expect(dataOf<StaffQueue>(queue).items.map((r) => r.id)).toContain(view.id);

    const approved = await request(harness.server)
      .post(`${STAFF}/reschedule-requests/${view.id}/approve`)
      .set('Authorization', `Bearer ${doctorA.token}`);
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect(dataOf<RequestView>(approved).status).toBe('approved');

    const row = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: detail.id } });
    expect(row.status).toBe('RESCHEDULED');
    expect(row.publishedSlotId).toBe(target);
    const targetRow = await harness.prisma.publishedSlot.findUniqueOrThrow({ where: { id: target } });
    expect(row.startsAt.toISOString()).toBe(targetRow.startsAt.toISOString());
    const events = await harness.prisma.appointmentEvent.findMany({
      where: { appointmentId: row.id, action: 'RESCHEDULE' },
    });
    expect(events).toHaveLength(1);

    // The old slot is free; the new one is held, also against a rescheduled row.
    await booked(other, oldSlot);
    const blocked = await book(other, target);
    expect(blocked.status).toBe(409);

    const outbox = await harness.prisma.domainEvent.findMany({
      where: { topic: 'appointment.reschedule_request.approved', payload: { path: ['appointmentId'], equals: detail.id } },
    });
    expect(outbox).toHaveLength(1);
  });

  it('reject leaves the appointment unchanged', async () => {
    const me = await patient(1);
    const { detail, slot } = await confirmedAppointment(me);
    const view = dataOf<RequestView>(await requestMove(me, detail.id, await publishSlot(doctorA)).expect(201));

    const rejected = await request(harness.server)
      .post(`${STAFF}/reschedule-requests/${view.id}/reject`)
      .set('Authorization', `Bearer ${doctorA.token}`)
      .send({ reason: 'The doctor is in theatre that morning' })
      .expect(200);
    expect(dataOf<RequestView>(rejected)).toMatchObject({
      status: 'rejected',
      decisionReason: 'The doctor is in theatre that morning',
    });

    const row = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: detail.id } });
    expect(row.status).toBe('CONFIRMED');
    expect(row.publishedSlotId).toBe(slot);

    const list = await request(harness.server)
      .get(`${ME_APPOINTMENTS}/${detail.id}/reschedule-requests`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(dataOf<RequestView[]>(list).map((r) => r.status)).toEqual(['rejected']);
  });

  it('refuses a second pending request (409) and allows withdrawing the first', async () => {
    const me = await patient(1);
    const { detail } = await confirmedAppointment(me);
    const first = dataOf<RequestView>(await requestMove(me, detail.id, await publishSlot(doctorA)).expect(201));

    const second = await requestMove(me, detail.id, await publishSlot(doctorA));
    expect(second.status).toBe(409);
    expect(errorBody(second).code).toBe('reschedule_request_pending');

    const withdrawn = await request(harness.server)
      .post(`${PREFIX}/me/reschedule-requests/${first.id}/withdraw`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(200);
    expect(dataOf<RequestView>(withdrawn).status).toBe('withdrawn');

    await request(harness.server)
      .post(`${PREFIX}/me/reschedule-requests/${first.id}/withdraw`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(409);
  });

  it('approve answers 409 when the requested slot was taken, and the request stays pending', async () => {
    const me = await patient(1);
    const other = await patient(2);
    const { detail } = await confirmedAppointment(me);
    const target = await publishSlot(doctorA);
    const view = dataOf<RequestView>(await requestMove(me, detail.id, target).expect(201));

    // The requested slot is not reserved: someone else books it meanwhile.
    await booked(other, target);

    const approve = await request(harness.server)
      .post(`${STAFF}/reschedule-requests/${view.id}/approve`)
      .set('Authorization', `Bearer ${doctorA.token}`);
    expect(approve.status).toBe(409);
    expect(errorBody(approve).code).toBe('slot_taken');

    const stored = await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id: view.id } });
    expect(stored.status).toBe('pending');
    const row = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: detail.id } });
    expect(row.status).toBe('CONFIRMED');
  });

  it('refuses a slot at another hospital or of another doctor', async () => {
    const me = await patient(1);
    const { detail } = await confirmedAppointment(me);

    const response = await requestMove(me, detail.id, await publishSlot(doctorB));
    expect(response.status).toBe(422);
    expect(errorBody(response).code).toBe('slot_not_eligible');
  });

  it('refuses a request on a pending appointment and on another patient’s appointment', async () => {
    const me = await patient(1);
    const other = await patient(2);
    const pending = await booked(me, await publishSlot(doctorA));

    expect((await requestMove(me, pending.id, await publishSlot(doctorA))).status).toBe(409);

    const theirs = await confirmedAppointment(other);
    expect((await requestMove(me, theirs.detail.id, await publishSlot(doctorA))).status).toBe(404);
    await request(harness.server)
      .get(`${ME_APPOINTMENTS}/${theirs.detail.id}/reschedule-requests`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(404);
  });

  it('supersedes a pending request when the patient cancels', async () => {
    const me = await patient(1);
    const { detail } = await confirmedAppointment(me);
    const view = dataOf<RequestView>(await requestMove(me, detail.id, await publishSlot(doctorA)).expect(201));

    await cancel(me, detail.id).expect(200);

    const stored = await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id: view.id } });
    expect(stored.status).toBe('superseded');
  });

  it('serves the staff queue as a page of StaffRescheduleRequestView, not the patient view (#83)', async () => {
    const me = await patient(1);
    const { detail } = await confirmedAppointment(me);
    const created = dataOf<RequestView>(
      await requestMove(me, detail.id, await publishSlot(doctorA)).expect(201),
    );
    // The patient's own view stays narrow: nothing of the staff shape leaks onto /me/*.
    expect(Object.keys(created)).not.toContain('patient');
    expect(Object.keys(created)).not.toContain('hospital');

    const queue = dataOf<StaffQueue>(
      await request(harness.server)
        .get(`${STAFF}/reschedule-requests?status=pending&page=1`)
        .set('Authorization', `Bearer ${doctorA.token}`)
        .expect(200),
    );
    expect(queue).toMatchObject({ page: 1, pageSize: 20 });
    expect(queue.totalItems).toBeGreaterThanOrEqual(1);
    const item = queue.items.find((candidate) => candidate.id === created.id)!;
    const hospital = await harness.prisma.hospital.findUniqueOrThrow({
      where: { id: doctorA.hospitalId },
    });
    const patientRow = await harness.prisma.patient.findUniqueOrThrow({
      where: { id: records[1]!.id },
    });
    expect(item).toMatchObject({
      id: created.id,
      appointmentId: detail.id,
      status: 'pending',
      requestedSlot: created.requestedSlot,
      appointment: { startsAt: detail.startsAt, durationMin: detail.durationMin },
      doctor: { id: doctorA.doctorId },
      hospital: { id: doctorA.hospitalId, name: hospital.name },
      patient: { id: patientRow.publicId, name: patientRow.fullName, mrn: patientRow.mrn },
    });
    expect(item.appointment.status).toBe('confirmed');
    expect(typeof item.patient.age).toBe('number');
    expect(typeof item.doctor.name).toBe('string');
  });

  it('paginates the staff queue (page, pageSize, totalItems, totalPages) and validates bounds', async () => {
    const get = (query: string) =>
      request(harness.server)
        .get(`${STAFF}/reschedule-requests?${query}`)
        .set('Authorization', `Bearer ${doctorA.token}`);
    // Earlier cases leave their own pending requests; count from here.
    const baseline = dataOf<StaffQueue>(await get('pageSize=1').expect(200)).totalItems;

    const first = await confirmedAppointment(await patient(1));
    const second = await confirmedAppointment(await patient(2));
    const ids: string[] = [];
    for (const [session, appt] of [
      [await patient(1), first.detail],
      [await patient(2), second.detail],
    ] as const) {
      ids.push(
        dataOf<RequestView>(await requestMove(session, appt.id, await publishSlot(doctorA)).expect(201))
          .id,
      );
    }

    const total = baseline + 2;
    // Newest first: the two requests just made lead the first two pages.
    const one = dataOf<StaffQueue>(await get('pageSize=1&page=1').expect(200));
    const two = dataOf<StaffQueue>(await get('pageSize=1&page=2').expect(200));
    expect(one).toMatchObject({ page: 1, pageSize: 1, totalItems: total, totalPages: total });
    expect(two).toMatchObject({ page: 2, pageSize: 1, totalItems: total, totalPages: total });
    expect([one.items[0]!.id, two.items[0]!.id].sort()).toEqual([...ids].sort());
    expect(
      dataOf<StaffQueue>(await get(`pageSize=1&page=${String(total + 1)}`).expect(200)).items,
    ).toEqual([]);
    await get('pageSize=101').expect(422);
    await get('page=0').expect(422);
  });

  it('shows pendingRescheduleRequest on the doctor’s appointment detail, and null without one (#83)', async () => {
    const me = await patient(1);
    const { detail } = await confirmedAppointment(me);
    const read = async () =>
      dataOf<{ pendingRescheduleRequest: RequestView | null }>(
        await request(harness.server)
          .get(`${STAFF}/${detail.id}`)
          .set('Authorization', `Bearer ${doctorA.token}`)
          .expect(200),
      );
    expect((await read()).pendingRescheduleRequest).toBeNull();

    const created = dataOf<RequestView>(
      await requestMove(me, detail.id, await publishSlot(doctorA)).expect(201),
    );
    const pending = (await read()).pendingRescheduleRequest;
    expect(pending).toMatchObject({ id: created.id, status: 'pending', appointmentId: detail.id });
    expect(pending?.requestedSlot).toEqual(created.requestedSlot);
  });

  it('keeps another doctor and another hospital out of the queue and the detail (#83)', async () => {
    const me = await patient(1);
    const { detail } = await confirmedAppointment(me);
    const created = dataOf<RequestView>(
      await requestMove(me, detail.id, await publishSlot(doctorA)).expect(201),
    );

    const asB = (path: string) =>
      request(harness.server).get(`${STAFF}${path}`).set('Authorization', `Bearer ${doctorB.token}`);
    const queue = dataOf<StaffQueue>(await asB('/reschedule-requests?status=pending&page=1').expect(200));
    expect(queue.totalItems).toBe(0);
    expect(queue.items).toEqual([]);
    await asB(`/${detail.id}`).expect(404);
    await request(harness.server)
      .post(`${STAFF}/reschedule-requests/${created.id}/approve`)
      .set('Authorization', `Bearer ${doctorB.token}`)
      .expect(404);

    // Still pending for its own doctor.
    const own = dataOf<StaffQueue>(
      await request(harness.server)
        .get(`${STAFF}/reschedule-requests?page=1`)
        .set('Authorization', `Bearer ${doctorA.token}`)
        .expect(200),
    );
    expect(own.items.map((item) => item.id)).toContain(created.id);
  });

  it('keeps the staff queue behind the appointments capability', async () => {
    const me = await patient(1);
    await request(harness.server)
      .get(`${STAFF}/reschedule-requests`)
      .set('Authorization', `Bearer ${me.token}`)
      .expect(403);
  });
});
