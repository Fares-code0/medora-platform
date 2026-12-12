import { randomUUID } from 'node:crypto';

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
  tokenFromLink,
} from './support/auth-app';
import { createGate, waitUntil } from './support/barrier';
import { orderTest, post as labPost, specimenBody } from './support/lab-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';
import { body as mailBody } from './support/smtp-sink';
import { FUTURE_MONDAY } from './support/future-dates';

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
  harness = await createAuthHarness('if-match-concurrency');
}, 60_000);

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  if (harness === undefined) return;
  if (charts.length > 0) {
    const owned = { patient: { publicId: { in: charts } } };
    await harness.prisma.labOrder.deleteMany({ where: owned });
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
  await destroyPatientRecords(harness.prisma, RR_TAG);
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

// ── True concurrency: no gates, no mocks ────────────────────────────────
//
// The tests above park both requests at a known step. These fire the
// requests at the live app together (`Promise.all`) and let the database
// arbitrate, once per endpoint family. The outcome is deterministic whatever
// the interleaving, because whichever write lands first moves the row's
// `updated_at`:
//
//   - the loser read the row before the winner committed -> it passes the
//     early check and is stopped by the compare inside the write (412);
//   - the loser read it after the winner committed -> early check (412).
//
// Either way it is 412 (the documented 409 `stale_write` / `conflict` is
// reserved for requests that carried no `If-Match`), and the 412 carries the
// ETag of the version that beat it — from the early check, or by a re-read
// after the write lost (`lostRace`).
//
// Every test then reads the *row*: the loser's content is nowhere, the
// winner's is, and the row sits at exactly the winner's returned version
// (one write, not two).

const statusesOf = (responses: readonly request.Response[]): number[] =>
  responses.map((response) => response.status).sort((a, b) => a - b);

/** The one 2xx among `responses`, with the 412 losers checked. */
function winnerOf(responses: readonly request.Response[], winners = 1): request.Response {
  const won = responses.filter((response) => response.status >= 200 && response.status < 300);
  const lost = responses.filter((response) => response.status === 412);
  expect(won).toHaveLength(winners);
  expect(lost).toHaveLength(responses.length - winners);
  const winner = won[0] as request.Response;
  const current = etagOf(winner);
  for (const response of lost) {
    expect(errorBody(response).code).toBe('precondition_failed');
    expect(response.headers['etag']).toBe(current);
  }
  return winner;
}

const getTag = async (doctor: Doctor, path: string): Promise<string> =>
  etagOf(await request(harness.server).get(path).set(authed(doctor)));

describe('true concurrency — simultaneous requests holding one ETag', () => {
  it('medical record PATCH: one 200, the rest 412; the row is the winner’s, one version row', async () => {
    const doctor = await seedDoctor('ifm-c-rec');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const tag = await getTag(doctor, `${RECORDS}/${id}`);

    const responses = await Promise.all(['A', 'B', 'C', 'D'].map((c) => patchRecord(doctor, id, `Edit ${c}`, tag)));
    const winner = winnerOf(responses);

    const row = await harness.prisma.medicalRecord.findFirstOrThrow({
      where: { publicId: id },
      select: { chiefComplaint: true },
    });
    expect(row.chiefComplaint).toBe(
      `Edit ${'ABCD'[responses.indexOf(winner)] as string}`,
    );
    expect(await harness.prisma.recordVersion.count({ where: { record: { publicId: id } } })).toBe(1);
    expect(await getTag(doctor, `${RECORDS}/${id}`)).toBe(etagOf(winner));
  });

  it('medical record PATCH without If-Match keeps its pre-existing behaviour (no 412, ever)', async () => {
    const doctor = await seedDoctor('ifm-c-rec-none');
    const id = await seedRecord(doctor, await seedPatient(doctor));

    const responses = await Promise.all(['A', 'B'].map((c) => patchRecord(doctor, id, `Bare ${c}`)));

    // Each request is either serialised after the other (a second, valid
    // edit: 200) or caught reading a row that moved under it (409
    // stale_write) — never a precondition failure, which needs a header.
    for (const response of responses) {
      expect([200, 409]).toContain(response.status);
      if (response.status === 409) expect(errorBody(response).code).toBe('stale_write');
    }
    expect(responses.some((r) => r.status === 200)).toBe(true);
    const versions = await harness.prisma.recordVersion.count({ where: { record: { publicId: id } } });
    expect(versions).toBe(responses.filter((r) => r.status === 200).length);
  });

  it('medical record status: one 200, one 412; the status moved once', async () => {
    const doctor = await seedDoctor('ifm-c-rec-status');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const tag = await getTag(doctor, `${RECORDS}/${id}`);

    const move = () =>
      request(harness.server)
        .post(`${RECORDS}/${id}/status`)
        .set(authed(doctor))
        .set('If-Match', tag)
        .send({ status: 'active' })
        .then((response) => response);
    const responses = await Promise.all([move(), move(), move()]);
    const winner = winnerOf(responses);

    expect(await harness.prisma.recordTimelineEvent.count({
      where: { record: { publicId: id }, kind: 'STATUS_CHANGED' },
    })).toBe(1);
    expect(await getTag(doctor, `${RECORDS}/${id}`)).toBe(etagOf(winner));
  });

  it('appointment cancel: one 200, one 412; one cancellation event; version = the winner’s', async () => {
    const doctor = await seedDoctor('ifm-c-apt-cancel');
    const id = await bookOk(doctor, await seedPatient(doctor), '09:00');
    const tag = await getTag(doctor, `${APPOINTMENTS}/${id}`);

    const cancel = (reason: string) =>
      request(harness.server)
        .post(`${APPOINTMENTS}/${id}/cancel`)
        .set(authed(doctor))
        .set('If-Match', tag)
        .send({ reason })
        .then((response) => response);
    const responses = await Promise.all([cancel('Reason A'), cancel('Reason B'), cancel('Reason C')]);
    const winner = winnerOf(responses);

    expect(await statusOf(id)).toBe('CANCELLED');
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(1);
    expect(await harness.prisma.appointmentEvent.count({
      where: { appointment: { publicId: id }, action: 'CANCEL' },
    })).toBe(1);
    expect(await getTag(doctor, `${APPOINTMENTS}/${id}`)).toBe(etagOf(winner));
  });

  it('appointment reschedule to different times: one 200, one 412; the slot is the winner’s', async () => {
    const doctor = await seedDoctor('ifm-c-apt-move');
    const id = await bookOk(doctor, await seedPatient(doctor), '09:00');
    const tag = await getTag(doctor, `${APPOINTMENTS}/${id}`);

    const times = ['10:00', '12:00', '14:00'];
    const responses = await Promise.all(
      times.map((time) =>
        request(harness.server)
          .post(`${APPOINTMENTS}/${id}/reschedule`)
          .set(authed(doctor))
          .set('If-Match', tag)
          .send({ dateTime: slot(time), reason: `Move to ${time}` })
          .then((response) => response),
      ),
    );
    const winner = winnerOf(responses);

    const row = await harness.prisma.appointment.findUniqueOrThrow({
      where: { publicId: id },
      select: { startsAt: true },
    });
    expect(row.startsAt.toISOString()).toBe(slot(times[responses.indexOf(winner)] as string));
    expect(await harness.prisma.appointmentEvent.count({
      where: { appointment: { publicId: id }, action: 'RESCHEDULE' },
    })).toBe(1);
    expect(await getTag(doctor, `${APPOINTMENTS}/${id}`)).toBe(etagOf(winner));
  });

  it('appointment cancel without If-Match: still 200 + (409 | 200 only if serialised) — never 412', async () => {
    const doctor = await seedDoctor('ifm-c-apt-none');
    const id = await bookOk(doctor, await seedPatient(doctor), '09:00');

    const responses = await Promise.all([
      post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Reason A' }),
      post(doctor, `${APPOINTMENTS}/${id}/cancel`, { reason: 'Reason B' }),
    ]);

    // The loser is either caught reading a moved row (409 stale_write) or
    // arrives after the commit and meets the state machine (409
    // invalid_status_transition). Exactly one cancellation either way.
    expect(statusesOf(responses)).toEqual([200, 409]);
    expect(await eventsFor(id, 'appointment.cancelled')).toBe(1);
  });

  it('patient PATCH: one 200, the rest 412; the row is the winner’s', async () => {
    const doctor = await seedDoctor('ifm-c-patient');
    const id = await seedPatient(doctor);
    const tag = await getTag(doctor, `${PATIENTS}/${id}`);

    const phones = ['+20 100 000 1001', '+20 100 000 1002', '+20 100 000 1003'];
    const patch = (phone: string) =>
      request(harness.server)
        .patch(`${PATIENTS}/${id}`)
        .set(authed(doctor))
        .set('If-Match', tag)
        .send({ phone })
        .then((response) => response);
    const responses = await Promise.all(phones.map(patch));
    const winner = winnerOf(responses);

    const row = await harness.prisma.patient.findFirstOrThrow({ where: { publicId: id }, select: { phone: true } });
    expect(row.phone).toBe(phones[responses.indexOf(winner)]);
    expect(await getTag(doctor, `${PATIENTS}/${id}`)).toBe(etagOf(winner));
  });

  it('patient PATCH without If-Match keeps its pre-existing behaviour (both 200, last write wins)', async () => {
    const doctor = await seedDoctor('ifm-c-patient-none');
    const id = await seedPatient(doctor);
    const responses = await Promise.all(
      ['+20 100 000 2001', '+20 100 000 2002'].map((phone) =>
        request(harness.server).patch(`${PATIENTS}/${id}`).set(authed(doctor)).send({ phone }).then((r) => r),
      ),
    );
    expect(statusesOf(responses)).toEqual([200, 200]);
  });

  describe('prescriptions', () => {
    let medicationId = '';

    const draft = async (doctor: Doctor, patient: string): Promise<string> => {
      medicationId =
        medicationId ||
        (await harness.prisma.medication.findFirstOrThrow({ where: { name: 'Amoxil' }, select: { id: true } })).id;
      const created = await post(doctor, '/api/v1/prescriptions', {
        patientId: patient,
        medicationId,
        strength: '500 mg',
        dosage: '1 capsule',
        frequency: 'Three times daily',
        durationDays: 7,
        quantity: 21,
        refillsAllowed: 0,
        instructions: 'Take with food. Complete the course.',
        startDate: '2026-09-14T00:00:00.000Z',
      });
      expect(created.status).toBe(201);
      return dataOf<{ id: string }>(created).id;
    };

    const act = (doctor: Doctor, id: string, verb: string, body: object, tag?: string) => {
      const call = request(harness.server).post(`/api/v1/prescriptions/${id}/${verb}`).set(authed(doctor));
      return (tag === undefined ? call : call.set('If-Match', tag)).send(body).then((response) => response);
    };

    it('sign: one 200, the rest 412; signed once (one prescribed event)', async () => {
      const doctor = await seedDoctor('ifm-c-rx-sign');
      const id = await draft(doctor, await seedPatient(doctor));
      const tag = await getTag(doctor, `/api/v1/prescriptions/${id}`);

      const responses = await Promise.all([act(doctor, id, 'sign', {}, tag), act(doctor, id, 'sign', {}, tag)]);
      const winner = winnerOf(responses);

      const row = await harness.prisma.prescription.findFirstOrThrow({
        where: { publicId: id },
        select: { status: true },
      });
      expect(row.status).toBe('ACTIVE');
      expect(await harness.prisma.prescriptionTimelineEvent.count({
        where: { prescription: { publicId: id } },
      })).toBe(1);
      expect(await getTag(doctor, `/api/v1/prescriptions/${id}`)).toBe(etagOf(winner));
    });

    it('discontinue: one 200, the rest 412; discontinued once', async () => {
      const doctor = await seedDoctor('ifm-c-rx-stop');
      const id = await draft(doctor, await seedPatient(doctor));
      expect((await act(doctor, id, 'sign', {})).status).toBe(200);
      const tag = await getTag(doctor, `/api/v1/prescriptions/${id}`);

      const stop = (reason: string) => act(doctor, id, 'discontinue', { reason }, tag);
      const responses = await Promise.all([stop('Reason A is long enough'), stop('Reason B is long enough')]);
      const winner = winnerOf(responses);

      const row = await harness.prisma.prescription.findFirstOrThrow({
        where: { publicId: id },
        select: { status: true, discontinuedReason: true },
      });
      expect(row.status).toBe('DISCONTINUED');
      expect(row.discontinuedReason).toBe(`Reason ${'AB'[responses.indexOf(winner)] as string} is long enough`);
      expect(await getTag(doctor, `/api/v1/prescriptions/${id}`)).toBe(etagOf(winner));
    });

    it('sign without If-Match keeps its pre-existing behaviour (one 200, one 409, never 412)', async () => {
      const doctor = await seedDoctor('ifm-c-rx-none');
      const id = await draft(doctor, await seedPatient(doctor));
      const responses = await Promise.all([act(doctor, id, 'sign', {}), act(doctor, id, 'sign', {})]);
      expect(statusesOf(responses)).toEqual([200, 409]);
    });
  });

  describe('lab orders', () => {
    it('transition: one 200, the rest 412; one collected event', async () => {
      const doctor = await seedDoctor('ifm-c-lab');
      const patient = await seedPatient(doctor);
      const order = await orderTest(harness, doctor.token, patient);
      const tag = await getTag(doctor, `/api/v1/lab-orders/${order.id}`);

      const collect = () =>
        request(harness.server)
          .post(`/api/v1/lab-orders/${order.id}/transition`)
          .set(authed(doctor))
          .set('If-Match', tag)
          .send({ to: 'collected', specimen: specimenBody() })
          .then((response) => response);
      const responses = await Promise.all([collect(), collect(), collect()]);
      const winner = winnerOf(responses);

      const row = await harness.prisma.labOrder.findFirstOrThrow({
        where: { publicId: order.id },
        select: { status: true },
      });
      expect(row.status).toBe('COLLECTED');
      expect(await harness.prisma.labTimelineEvent.count({
        where: { order: { publicId: order.id }, kind: 'COLLECTED' },
      })).toBe(1);
      expect(await getTag(doctor, `/api/v1/lab-orders/${order.id}`)).toBe(etagOf(winner));
    });

    it('transition without If-Match keeps its pre-existing behaviour (one 200, one 409, never 412)', async () => {
      const doctor = await seedDoctor('ifm-c-lab-none');
      const patient = await seedPatient(doctor);
      const order = await orderTest(harness, doctor.token, patient);
      const collect = () =>
        labPost(harness, doctor.token, `/${order.id}/transition`, { to: 'collected', specimen: specimenBody() }).then(
          (response) => response,
        );
      const responses = await Promise.all([collect(), collect()]);
      expect(statusesOf(responses)).toEqual([200, 409]);
    });
  });
});

// ── Reschedule requests (staff queue) ───────────────────────────────────

const RR_TAG = 'ifmrr';
const ME_APPOINTMENTS = '/api/v1/me/appointments';
const QUEUE = `${APPOINTMENTS}/reschedule-requests`;
const MONDAY_2029 = Date.parse('2029-03-05T00:00:00.000Z') + 86_400_000;

describe('true concurrency — reschedule requests', () => {
  let patients: PatientRecord[] = [];
  let dayOffset = 0;

  const at = (time: string): Date => {
    const [h, m] = time.split(':').map(Number);
    return new Date(MONDAY_2029 + dayOffset * 7 * 86_400_000 + ((h as number) * 60 + (m as number)) * 60_000);
  };

  async function patientAccount(index: number): Promise<string> {
    const email = testEmail(`ifm-rr-p${String(index)}-${randomUUID().slice(0, 6)}`);
    await request(harness.server).post(REGISTER).send(registrationBody({ email, role: 'patient' })).expect(201);
    await request(harness.server)
      .post('/api/v1/auth/verify-email')
      .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email) as never)) })
      .expect(204);
    const login = await request(harness.server).post(LOGIN).send({ email, password: PASSWORD }).expect(200);
    const row = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
    await harness.prisma.patient.update({
      where: { id: (patients[index] as PatientRecord).id },
      data: { userId: row.id },
    });
    return dataOf<{ accessToken: string }>(login).accessToken;
  }

  async function publishSlot(doctor: Doctor, startsAt: Date): Promise<string> {
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId: doctor.id, endedAt: null },
      select: { id: true, hospitalId: true },
    });
    return (
      await harness.prisma.publishedSlot.create({
        data: { hospitalId: employment.hospitalId, doctorEmploymentId: employment.id, startsAt, durationMinutes: 30 },
        select: { id: true },
      })
    ).id;
  }

  /** A pending reschedule request for a fresh confirmed appointment; returns its id and queue ETag. */
  async function pendingRequest(doctor: Doctor, index: number): Promise<{ id: string; tag: string }> {
    dayOffset += 1;
    const token = await patientAccount(index);
    const booked = await request(harness.server)
      .post(ME_APPOINTMENTS)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: await publishSlot(doctor, at('10:00')), reason: 'Routine check' });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);
    const reference = dataOf<{ id: string }>(booked).id;
    expect((await post(doctor, `${APPOINTMENTS}/${reference}/approve`, {})).status).toBe(200);
    const filed = await request(harness.server)
      .post(`${ME_APPOINTMENTS}/${reference}/reschedule-requests`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: await publishSlot(doctor, at('11:00')) });
    expect(filed.status, JSON.stringify(filed.body)).toBe(201);
    const id = dataOf<{ id: string }>(filed).id;
    const row = await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id } });
    return { id, tag: `W/"${String(row.updatedAt.getTime())}"` };
  }

  const decide = (doctor: Doctor, id: string, verb: 'approve' | 'reject', tag?: string) => {
    const call = request(harness.server).post(`${QUEUE}/${id}/${verb}`).set(authed(doctor));
    return (tag === undefined ? call : call.set('If-Match', tag))
      .send(verb === 'reject' ? { reason: 'The doctor is away that morning' } : {})
      .then((response) => response);
  };

  beforeAll(async () => {
    patients = await createPatientRecords(harness.prisma, RR_TAG, 4);
  }, 60_000);

  it('the queue item carries updatedAt, from which the tag is derived', async () => {
    const doctor = await seedDoctor('ifm-rr-list');
    const { id, tag } = await pendingRequest(doctor, 0);
    const list = await request(harness.server).get(`${QUEUE}?pageSize=100`).set(authed(doctor));
    expect(list.status).toBe(200);
    const item = dataOf<{ items: { id: string; updatedAt: string }[] }>(list).items.find((entry) => entry.id === id);
    expect(`W/"${String(Date.parse(item?.updatedAt ?? ''))}"`).toBe(tag);
  });

  it('approve: one 200, the rest 412; the appointment moved once', async () => {
    const doctor = await seedDoctor('ifm-rr-approve');
    const { id, tag } = await pendingRequest(doctor, 1);

    const responses = await Promise.all([decide(doctor, id, 'approve', tag), decide(doctor, id, 'approve', tag)]);

    // The request carries its version in `updatedAt`, not an ETag header,
    // on the response; the winner is the one 2xx.
    expect(statusesOf(responses)).toEqual([200, 412]);
    const loser = responses.find((r) => r.status === 412) as request.Response;
    expect(errorBody(loser).code).toBe('precondition_failed');
    const row = await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({
      where: { id },
      select: { status: true, appointment: { select: { startsAt: true, status: true } } },
    });
    expect(row.status).toBe('approved');
    expect(row.appointment.status).toBe('RESCHEDULED');
    expect(row.appointment.startsAt.toISOString()).toBe(at('11:00').toISOString());
    expect(await harness.prisma.appointmentEvent.count({
      where: { appointment: { rescheduleRequests: { some: { id } } }, action: 'RESCHEDULE' },
    })).toBe(1);
  });

  it('reject: one 200, the rest 412; rejected once', async () => {
    const doctor = await seedDoctor('ifm-rr-reject');
    const { id, tag } = await pendingRequest(doctor, 2);

    const responses = await Promise.all([decide(doctor, id, 'reject', tag), decide(doctor, id, 'reject', tag)]);

    expect(statusesOf(responses)).toEqual([200, 412]);
    expect((await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id } })).status).toBe(
      'rejected',
    );
  });

  it('approve vs reject with one tag: exactly one decision lands, the other is 412', async () => {
    const doctor = await seedDoctor('ifm-rr-mixed');
    const { id, tag } = await pendingRequest(doctor, 3);

    const responses = await Promise.all([decide(doctor, id, 'approve', tag), decide(doctor, id, 'reject', tag)]);

    expect(statusesOf(responses)).toEqual([200, 412]);
    const status = (await harness.prisma.appointmentRescheduleRequest.findUniqueOrThrow({ where: { id } })).status;
    expect(status).toBe(responses[0]?.status === 200 ? 'approved' : 'rejected');
  });

  it('without If-Match a decided request is still 409 not_pending (unchanged)', async () => {
    const doctor = await seedDoctor('ifm-rr-none');
    const { id } = await pendingRequest(doctor, 0);
    expect((await decide(doctor, id, 'reject')).status).toBe(200);
    const again = await decide(doctor, id, 'approve');
    expect(again.status).toBe(409);
  });
});

// ── Header grammar ──────────────────────────────────────────────────────

describe('If-Match grammar and 412 ETag', () => {
  it.each([
    ['unquoted', '12345'],
    ['empty', ''],
    ['list with garbage', 'W/"1", nonsense'],
    ['unterminated quote', 'W/"123'],
    ['star in a list', '*, W/"1"'],
  ])('%s is 400 invalid_if_match and writes nothing', async (_name, header) => {
    const doctor = await seedDoctor(`ifm-g-${_name.replace(/\W/g, '')}`);
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const bad = await patchRecord(doctor, id, 'Should not land', header);
    expect(bad.status).toBe(400);
    expect(errorBody(bad).code).toBe('invalid_if_match');
    const row = await harness.prisma.medicalRecord.findFirstOrThrow({
      where: { publicId: id },
      select: { chiefComplaint: true },
    });
    expect(row.chiefComplaint).toBe('Original complaint');
  });

  it('a strong or weak echo of the current tag matches; a list matches if any member does; a foreign tag never does', async () => {
    const doctor = await seedDoctor('ifm-g-forms');
    const id = await seedRecord(doctor, await seedPatient(doctor));
    const weak = await getTag(doctor, `${RECORDS}/${id}`);
    const strong = weak.slice(2);

    const first = await patchRecord(doctor, id, 'Strong form', strong);
    expect(first.status).toBe(200);
    const listed = await patchRecord(doctor, id, 'List form', `"nope", ${etagOf(first)}`);
    expect(listed.status).toBe(200);

    const foreign = await patchRecord(doctor, id, 'Foreign', '"not-ours"');
    expect(foreign.status).toBe(412);
    expect(foreign.headers['etag']).toBe(etagOf(listed));
  });

  it('If-Match: * on a resource that does not exist is still 404, not a pass', async () => {
    const doctor = await seedDoctor('ifm-g-404');
    const gone = await patchRecord(doctor, 'REC-NOPE-0', 'x', '*');
    expect(gone.status).toBe(404);
  });
});
