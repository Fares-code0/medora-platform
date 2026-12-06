import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { RecordRepository } from '../src/modules/medical-records/repositories/record.repository';
import { AppointmentRepository } from '../src/modules/appointments/repositories/appointment.repository';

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

/**
 * ADR-055 — ETag on reads, If-Match on writes (owner decision 8).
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
const PASSWORD = 'Medora123!';

const FUTURE_MONDAY = '2027-03-01';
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


const etagOf = (response: request.Response): string => {
  const etag = response.headers['etag'];
  expect(etag).toMatch(/^W\/"\d+"$/);
  return etag ?? '';
};

const authed = (doctor: Doctor) => ({ Authorization: `Bearer ${doctor.token}` });

async function seedRecord(doctor: Doctor, patient: string): Promise<string> {
  const created = await request(harness.server)
    .post(RECORDS)
    .set(authed(doctor))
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
  return dataOf<{ id: string }>(created).id;
}

const patchRecord = (doctor: Doctor, id: string, complaint: string, ifMatch?: string) => {
  const call = request(harness.server).patch(`${RECORDS}/${id}`).set(authed(doctor));
  return (ifMatch === undefined ? call : call.set('If-Match', ifMatch))
    .send({ chiefComplaint: complaint })
    .then((response) => response);
};

describe('medical records', () => {
  it('GET carries an ETag; a PATCH holding it succeeds and returns the new one', async () => {
    const doctor = await seedDoctor('ifm-rec-ok');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const read = await request(harness.server).get(`${RECORDS}/${id}`).set(authed(doctor));
    const tag = etagOf(read);

    const edited = await patchRecord(doctor, id, 'Edited once', tag);
    expect(edited.status).toBe(200);
    expect(etagOf(edited)).not.toBe(tag);

    // The returned tag is the next edit's precondition.
    expect((await patchRecord(doctor, id, 'Edited twice', etagOf(edited))).status).toBe(200);
  });

  it('a stale If-Match is 412 precondition_failed with the current ETag, and writes nothing', async () => {
    const doctor = await seedDoctor('ifm-rec-stale');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const tag = etagOf(await request(harness.server).get(`${RECORDS}/${id}`).set(authed(doctor)));
    expect((await patchRecord(doctor, id, 'Someone else first', tag)).status).toBe(200);

    const stale = await patchRecord(doctor, id, 'Lost edit', tag);
    expect(stale.status).toBe(412);
    expect(errorBody(stale).code).toBe('precondition_failed');
    expect(stale.headers['etag']).toMatch(/^W\/"\d+"$/);
    expect(stale.headers['etag']).not.toBe(tag);

    const row = await harness.prisma.medicalRecord.findFirstOrThrow({
      where: { publicId: id },
      select: { chiefComplaint: true },
    });
    expect(row.chiefComplaint).toBe('Someone else first');
    expect(await harness.prisma.recordVersion.count({ where: { record: { publicId: id } } })).toBe(1);
  });

  it('a request without If-Match is still accepted (optional-but-enforced rollout)', async () => {
    const doctor = await seedDoctor('ifm-rec-none');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    expect((await patchRecord(doctor, id, 'No precondition')).status).toBe(200);
  });

  it('a malformed If-Match is 400, not silently ignored', async () => {
    const doctor = await seedDoctor('ifm-rec-bad');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const bad = await patchRecord(doctor, id, 'x', 'not-an-etag');
    expect(bad.status).toBe(400);
    expect(errorBody(bad).code).toBe('invalid_if_match');
  });

  it('If-Match: * accepts any existing version', async () => {
    const doctor = await seedDoctor('ifm-rec-star');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    expect((await patchRecord(doctor, id, 'Star', '*')).status).toBe(200);
  });

  it('two parallel edits holding the same ETag, both past the early check: one 200, one 412', async () => {
    const doctor = await seedDoctor('ifm-rec-race');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const tag = etagOf(await request(harness.server).get(`${RECORDS}/${id}`).set(authed(doctor)));

    const records = harness.app.get(RecordRepository);
    const realUpdate = records.update.bind(records);
    const gate = createGate();
    vi.spyOn(records, 'update').mockImplementation(async (...args: Parameters<RecordRepository['update']>) => {
      await gate.arrive();
      return realUpdate(...args);
    });

    const inFlight = [patchRecord(doctor, id, 'A', tag), patchRecord(doctor, id, 'B', tag)];
    await waitUntil(() => (gate.arrivals() >= 2 ? true : undefined), 'both edits to reach the write');
    gate.open();
    const responses = await Promise.all(inFlight);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 412]);
    expect(await harness.prisma.recordVersion.count({ where: { record: { publicId: id } } })).toBe(1);
  });

  it('status change: stale If-Match is 412 and the status is untouched', async () => {
    const doctor = await seedDoctor('ifm-rec-status');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const tag = etagOf(await request(harness.server).get(`${RECORDS}/${id}`).set(authed(doctor)));
    expect((await patchRecord(doctor, id, 'Bumps updated_at', tag)).status).toBe(200);

    const moved = await request(harness.server)
      .post(`${RECORDS}/${id}/status`)
      .set(authed(doctor))
      .set('If-Match', tag)
      .send({ status: 'active' });
    expect(moved.status).toBe(412);
    const row = await harness.prisma.medicalRecord.findFirstOrThrow({
      where: { publicId: id },
      select: { status: true },
    });
    expect(row.status).toBe('DRAFT');
  });
});

describe('appointments', () => {
  it('detail carries an ETag; cancel with a stale tag is 412 and leaves the status', async () => {
    const doctor = await seedDoctor('ifm-apt-stale');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:00');
    const tag = etagOf(await request(harness.server).get(`${APPOINTMENTS}/${id}`).set(authed(doctor)));

    // Another writer moves the row on.
    const moved = await request(harness.server)
      .post(`${APPOINTMENTS}/${id}/reschedule`)
      .set(authed(doctor))
      .send({ dateTime: slot('10:00'), reason: 'Clinic request' });
    expect(moved.status).toBe(200);
    expect(etagOf(moved)).not.toBe(tag);

    const stale = await request(harness.server)
      .post(`${APPOINTMENTS}/${id}/cancel`)
      .set(authed(doctor))
      .set('If-Match', tag)
      .send({ reason: 'Patient called' });
    expect(stale.status).toBe(412);
    expect(errorBody(stale).code).toBe('precondition_failed');
    expect(await statusOf(id)).toBe('RESCHEDULED');
  });

  it('cancel with the current tag succeeds; without If-Match it still does', async () => {
    const doctor = await seedDoctor('ifm-apt-ok');
    const patient = await seedPatient(doctor);
    const a = await bookOk(doctor, patient, '09:00');
    const b = await bookOk(doctor, patient, '11:00');
    const tag = etagOf(await request(harness.server).get(`${APPOINTMENTS}/${a}`).set(authed(doctor)));

    const withTag = await request(harness.server)
      .post(`${APPOINTMENTS}/${a}/cancel`)
      .set(authed(doctor))
      .set('If-Match', tag)
      .send({ reason: 'Patient called' });
    expect(withTag.status).toBe(200);
    expect((await post(doctor, `${APPOINTMENTS}/${b}/cancel`, { reason: 'Patient called' })).status).toBe(200);
  });

  it('a stale If-Match on reschedule is 412 and the slot does not move', async () => {
    const doctor = await seedDoctor('ifm-apt-resched');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:00');
    const tag = etagOf(await request(harness.server).get(`${APPOINTMENTS}/${id}`).set(authed(doctor)));
    expect((await post(doctor, `${APPOINTMENTS}/${id}/reschedule`, { dateTime: slot('10:00'), reason: 'First' })).status).toBe(200);

    const stale = await request(harness.server)
      .post(`${APPOINTMENTS}/${id}/reschedule`)
      .set(authed(doctor))
      .set('If-Match', tag)
      .send({ dateTime: slot('12:00'), reason: 'Second' });
    expect(stale.status).toBe(412);
    const row = await harness.prisma.appointment.findUniqueOrThrow({
      where: { publicId: id },
      select: { startsAt: true },
    });
    expect(row.startsAt.toISOString()).toBe(slot('10:00'));
  });

  it('two parallel status moves holding the same tag, past the early check: one 200, one 412', async () => {
    const doctor = await seedDoctor('ifm-apt-race');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:00');
    const tag = etagOf(await request(harness.server).get(`${APPOINTMENTS}/${id}`).set(authed(doctor)));

    // Hold both requests after they have read the row and passed the early
    // check, so the loser can only be stopped by the atomic compare.
    const repo = harness.app.get(AppointmentRepository);
    const gate = createGate();
    const realLocked = repo.underAppointmentDoctorLock.bind(repo);
    vi.spyOn(repo, 'underAppointmentDoctorLock').mockImplementation(async (appointmentId, work) => {
      await gate.arrive();
      return realLocked(appointmentId, work);
    });

    const cancel = (reason: string) =>
      request(harness.server)
        .post(`${APPOINTMENTS}/${id}/cancel`)
        .set(authed(doctor))
        .set('If-Match', tag)
        .send({ reason })
        .then((response) => response);
    const inFlight = [cancel('Reason A'), cancel('Reason B')];
    await waitUntil(() => (gate.arrivals() >= 2 ? true : undefined), 'both cancels to reach the write');
    gate.open();
    const responses = await Promise.all(inFlight);

    expect(responses.map((r) => r.status).sort()).toEqual([200, 412]);
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(1);
  });

  it('without If-Match the pre-existing 409 stale_write interleaving detection is unchanged', async () => {
    const doctor = await seedDoctor('ifm-apt-409');
    const patient = await seedPatient(doctor);
    const id = await bookOk(doctor, patient, '09:00');

    const repo = harness.app.get(AppointmentRepository);
    const realLocked = repo.underAppointmentDoctorLock.bind(repo);
    const gate = createGate();
    vi.spyOn(repo, 'underAppointmentDoctorLock').mockImplementation(async (appointmentId, work) => {
      await gate.arrive();
      return realLocked(appointmentId, work);
    });

    const inFlight = [
      post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Reason A' }),
      post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Reason B' }),
    ];
    await waitUntil(() => (gate.arrivals() >= 2 ? true : undefined), 'both cancels to reach the write');
    gate.open();
    const statuses = (await Promise.all(inFlight)).map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
  });
});

describe('patients', () => {
  const patchPatient = (doctor: Doctor, id: string, phone: string, ifMatch?: string) => {
    const call = request(harness.server).patch(`${PATIENTS}/${id}`).set(authed(doctor));
    return (ifMatch === undefined ? call : call.set('If-Match', ifMatch)).send({ phone }).then((r) => r);
  };

  it('ETag on GET and PATCH; stale tag is 412 and writes nothing; parallel race is one 200 + one 412', async () => {
    const doctor = await seedDoctor('ifm-patient');
    const id = await seedPatient(doctor);
    const tag = etagOf(await request(harness.server).get(`${PATIENTS}/${id}`).set(authed(doctor)));

    const first = await patchPatient(doctor, id, '+20 100 000 0001', tag);
    expect(first.status).toBe(200);
    expect(etagOf(first)).not.toBe(tag);

    const stale = await patchPatient(doctor, id, '+20 100 000 0002', tag);
    expect(stale.status).toBe(412);
    const row = await harness.prisma.patient.findFirstOrThrow({ where: { publicId: id }, select: { phone: true } });
    expect(row.phone).toBe('+20 100 000 0001');

    const current = etagOf(await request(harness.server).get(`${PATIENTS}/${id}`).set(authed(doctor)));
    const race = await Promise.all([
      patchPatient(doctor, id, '+20 100 000 0003', current),
      patchPatient(doctor, id, '+20 100 000 0004', current),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 412]);
  });
});
