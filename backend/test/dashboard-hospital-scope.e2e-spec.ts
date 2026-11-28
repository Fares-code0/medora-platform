/**
 * #56, the `/dashboard/*` row: the doctor Overview shows the doctor's own
 * work at the hospital they practise at now, and nothing of a former one.
 *
 * Most widgets already scope through `atPractice` (audit F-01): the patient's
 * Hospital Medical Record must be at a hospital where the doctor holds an
 * active employment. Three sources did not, and after a transfer they kept
 * showing the former hospital's data:
 *
 * - `trends`        — a raw query keyed on `doctor_id` alone;
 * - `satisfaction`  — the survey histogram, keyed on `doctor_id` alone;
 * - `action-queue`  — unsigned notes, keyed on authorship alone, which put
 *                     the former hospital's patient name and `PT-…` id on
 *                     the new hospital's dashboard.
 *
 * Fixture: hospitals A and B. The doctor practises at A, registers a patient
 * there through the API, and has at A a completed appointment yesterday, its
 * satisfaction survey, and a consultation note left unsigned. The doctor is
 * then transferred to B. A peer at B with no rows of their own sees nothing
 * from A at any point.
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HospitalStaffingRepository } from '../src/modules/hospitals/repositories/hospital-staffing.repository';
import {
  type AuthHarness,
  asJob,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { destroyLabFixtures } from './support/lab-fixture';

const PASSWORD = 'Medora123!';
const DASH = '/api/v1/dashboard/doctor';
const TAG = 'dhs';

let harness: AuthHarness;
let hospitalB = '';
const tokens: Record<string, string> = {};
let doctorId = '';
let userId = '';
let patientPublicId = '';
let patientId = '';
let recordPublicId = '';
const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
const YESTERDAY = yesterday.toISOString().slice(0, 10);

const as = (who: string) => ({ Authorization: `Bearer ${tokens[who] ?? ''}` });
const get = (path: string, who: string) => request(harness.server).get(`${DASH}${path}`).set(as(who));

async function login(local: string): Promise<void> {
  const response = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email: testEmail(local), password: PASSWORD, rememberMe: false });
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  tokens[local] = dataOf<{ accessToken: string }>(response).accessToken;
}

async function doctor(local: string, hospitalId: string): Promise<void> {
  const email = testEmail(local);
  expect((await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }))).status).toBe(
    201,
  );
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await login(local);
}

interface Trend {
  day: string;
  completed: number;
  cancelled: number;
}
interface Satisfaction {
  total: number;
}
interface Queue {
  items: { id: string; kind: string; patient: { id: string; name: string } | null }[];
  counts: { unsignedNotes: number };
}

/** Everything of hospital A the three formerly unscoped sources can show. */
async function seenFromA(who: string) {
  const trends = await get('/trends', who);
  const satisfaction = await get('/satisfaction', who);
  const queue = await get('/action-queue', who);
  const composite = await get('', who);
  for (const response of [trends, satisfaction, queue, composite]) {
    expect(response.status, response.text).toBe(200);
  }
  const queueBody = dataOf<Queue>(queue);
  return {
    completedYesterday: dataOf<Trend[]>(trends).find((point) => point.day === YESTERDAY)?.completed ?? 0,
    surveys: dataOf<Satisfaction>(satisfaction).total,
    unsignedNotes: queueBody.items.filter((item) => item.kind === 'unsigned-note').map((item) => item.id),
    unsignedNoteCount: queueBody.counts.unsignedNotes,
    // The serialized composite, searched for hospital A's patient.
    compositeNamesPatient: composite.text.includes(patientPublicId),
    queueNamesPatient: queue.text.includes(patientPublicId),
  };
}

beforeAll(async () => {
  harness = await createAuthHarness('dashboard-hospital-scope');
  const hospitalA = await fixtureHospital(harness.prisma, 'dhsa');
  hospitalB = await fixtureHospital(harness.prisma, 'dhsb');
  await doctor('dhs-doc', hospitalA);
  await doctor('dhs-peer', hospitalB);

  const doctorRow = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { is: { email: testEmail('dhs-doc') } } },
    select: { id: true, userId: true },
  });
  doctorId = doctorRow.id;
  userId = doctorRow.userId;

  const registered = await request(harness.server)
    .post('/api/v1/patients')
    .set(as('dhs-doc'))
    .send({
      fullName: 'Dashboard Scope Patient',
      dateOfBirth: '1975-05-05',
      gender: 'female',
      bloodType: 'A-',
      phone: '+20 100 555 0166',
      allergies: [],
      chronicConditions: [],
    });
  expect(registered.status, JSON.stringify(registered.body)).toBe(201);
  patientPublicId = dataOf<{ id: string }>(registered).id;
  patientId = (
    await harness.prisma.patient.findUniqueOrThrow({ where: { publicId: patientPublicId }, select: { id: true } })
  ).id;

  const record = await request(harness.server)
    .post('/api/v1/medical-records')
    .set(as('dhs-doc'))
    .send({
      patientId: patientPublicId,
      visitDate: yesterday.toISOString(),
      visitType: 'Consultation',
      priority: 'normal',
      chiefComplaint: 'Dashboard scope probe',
      historyOfPresentIllness: 'Probe.',
      physicalExamination: 'Probe.',
    });
  expect(record.status, JSON.stringify(record.body)).toBe(201);
  recordPublicId = dataOf<{ id: string }>(record).id;
  const recordRow = await harness.prisma.medicalRecord.findUniqueOrThrow({
    where: { publicId: recordPublicId },
    select: { id: true },
  });
  await harness.prisma.recordNote.create({
    data: { recordId: recordRow.id, authorId: userId, title: 'Draft consultation note', body: 'Unsigned.', signed: false },
  });

  // Rows stamped with hospital A exactly as the application stamps them.
  const stamp = await clinicalStampFor(harness.prisma, doctorId, patientId);
  const visitType = await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } });
  const appointment = await harness.prisma.appointment.create({
    data: {
      ...stamp,
      publicId: `APT-T${TAG}1`,
      patientId,
      doctorId,
      visitTypeId: visitType.id,
      startsAt: yesterday,
      reason: 'Completed at hospital A',
      status: 'COMPLETED',
    },
    select: { id: true },
  });
  await harness.prisma.satisfactionSurvey.create({
    data: { appointmentId: appointment.id, patientId, doctorId, rating: 4 },
  });
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.satisfactionSurvey.deleteMany({ where: { doctorId } }).catch(() => undefined);
  await harness.prisma.recordNote.deleteMany({ where: { authorId: userId } }).catch(() => undefined);
  await harness.prisma.appointment.deleteMany({ where: { publicId: { startsWith: `APT-T${TAG}` } } });
  await destroyLabFixtures(harness, patientPublicId === '' ? [] : [patientPublicId]);
  await harness.reset();
  await harness.close();
});

describe('the doctor dashboard is the current hospital’s (#56, F-01)', () => {
  it('shows the doctor’s own hospital-A work while they practise at A', async () => {
    const seen = await seenFromA('dhs-doc');
    expect(seen.completedYesterday).toBe(1);
    expect(seen.surveys).toBe(1);
    expect(seen.unsignedNotes).toEqual([recordPublicId]);
    expect(seen.queueNamesPatient).toBe(true);
  });

  it('a peer at hospital B sees none of it', async () => {
    const seen = await seenFromA('dhs-peer');
    expect(seen).toEqual({
      completedYesterday: 0,
      surveys: 0,
      unsignedNotes: [],
      unsignedNoteCount: 0,
      compositeNamesPatient: false,
      queueNamesPatient: false,
    });
  });

  it('after a transfer to B, nothing of hospital A remains: trends, satisfaction, unsigned notes', async () => {
    // An administrative act, run here as the trusted operation it is.
    const staffing = asJob(harness.app.get(HospitalStaffingRepository));
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId, endedAt: null },
      select: { id: true, hospitalId: true },
    });
    await staffing.transfer({
      from: { ...employment, doctorId, endedAt: null, userId },
      toHospitalId: hospitalB,
      departmentId: undefined,
      actorId: userId,
      audit: () => Promise.resolve(),
    });
    // The transfer revoked the doctor's sessions.
    await login('dhs-doc');

    expect(await seenFromA('dhs-doc')).toEqual({
      completedYesterday: 0,
      surveys: 0,
      unsignedNotes: [],
      unsignedNoteCount: 0,
      compositeNamesPatient: false,
      queueNamesPatient: false,
    });
  });
});
