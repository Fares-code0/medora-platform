import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  purgeHospitalRecords,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { makeHospital } from './support/hospital-admin-fixture';

/**
 * The corrections after #563, over HTTP: a risk level somebody assessed, notes
 * that are one hospital's, a removal that is switched off, and conversations
 * between colleagues about a patient that close when the care ends.
 *
 * The application is as the product ships it: nothing is switched on here. The
 * file runs as the owner and as the restricted runtime role. What the removal
 * does when it is on is in `hospital-isolation.e2e-spec.ts`, and a critical
 * result that waits in `critical-lab-alerts.e2e-spec.ts`.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const API = '/api/v1';
const PASSWORD = 'Medora123!';
const RUN = randomUUID().slice(0, 8);

interface Session {
  readonly token: string;
  readonly userId: string;
  readonly email: string;
}
interface Doctor extends Session {
  readonly doctorId: string;
}
interface TestPatient {
  readonly id: string;
  readonly publicId: string;
  readonly name: string;
}
interface PatientView {
  id: string;
  status: string;
  riskLevel: string;
  riskAssessedAt: string | null;
}
let harness: AuthHarness;
let A = '';
let B = '';
/** Two doctors who stay at A, and the one who practises at B. */
let doctorA: Doctor;
let colleagueA: Doctor;
let doctorB: Doctor;
const patients: string[] = [];

const as = (session: { readonly token: string }) => ({ Authorization: `Bearer ${session.token}` });
const get = (session: Session, path: string, query: Record<string, string> = {}) =>
  request(harness.server).get(`${API}${path}`).query(query).set(as(session));
const post = (session: Session, path: string, body: object = {}) =>
  request(harness.server).post(`${API}${path}`).set(as(session)).set('Idempotency-Key', randomUUID()).send(body);
const patch = (session: Session, path: string, body: object, headers: Record<string, string> = {}) =>
  request(harness.server).patch(`${API}${path}`).set(as(session)).set(headers).send(body);
const remove = (session: Session, path: string) => request(harness.server).delete(`${API}${path}`).set(as(session));

async function read<T>(call: request.Test): Promise<T> {
  const response = await call;
  expect(response.status, `${call.method} ${call.url}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
  return dataOf<T>(response);
}

async function signIn(email: string): Promise<Session> {
  const session = await read<{ accessToken: string }>(
    request(harness.server).post(`${API}/auth/login`).send({ email, password: PASSWORD, rememberMe: false }),
  );
  const { id } = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { token: session.accessToken, userId: id, email };
}

async function register(local: string): Promise<string> {
  const email = testEmail(local);
  await read(request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email })));
  await markVerified(harness.prisma, email);
  return email;
}

async function doctorAt(local: string, hospitalId: string): Promise<Doctor> {
  const email = await register(local);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  return { ...(await signIn(email)), doctorId };
}

async function staffAt(local: string, role: string, hospitalId: string): Promise<Session> {
  const email = await register(local);
  const { id } = await harness.prisma.role.findUniqueOrThrow({ where: { code: role }, select: { id: true } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: id } });
  await makeClinicalStaff(harness.prisma, email, hospitalId);
  return signIn(email);
}

/** Registered over HTTP by `doctor`, so at the doctor's hospital only. */
async function patientOf(doctor: Doctor, over: Record<string, unknown> = {}): Promise<TestPatient> {
  const name = `Isolation ${randomUUID().slice(0, 8)}`;
  const created = await read<{ id: string }>(
    post(doctor, '/patients', {
      fullName: name,
      dateOfBirth: '1971-03-09',
      gender: 'female',
      bloodType: 'AB-',
      phone: '+20 100 214 3387',
      allergies: [],
      chronicConditions: [],
      ...over,
    }),
  );
  const { id } = await harness.prisma.patient.findUniqueOrThrow({ where: { publicId: created.id }, select: { id: true } });
  patients.push(id);
  return { id, publicId: created.id, name };
}

async function employmentOf(doctor: Doctor) {
  return harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, endedAt: null },
    select: { id: true, hospitalId: true },
  });
}

/** The patient becomes a patient of `doctor`'s hospital too, in the doctor's care. */
async function alsoTreatedBy(patient: TestPatient, doctor: Doctor): Promise<void> {
  const employment = await employmentOf(doctor);
  const hospitalMedicalRecordId = await recordPatientAt(harness.prisma, patient.id, employment.hospitalId);
  await harness.prisma.patientDoctorAssignment.create({
    data: {
      patientId: patient.id,
      doctorId: doctor.doctorId,
      hospitalId: employment.hospitalId,
      hospitalMedicalRecordId,
      doctorEmploymentId: employment.id,
    },
  });
}

/** A patient at both hospitals: registered at A, then treated at B as well. */
async function sharedPatient(over: Record<string, unknown> = {}): Promise<TestPatient> {
  const patient = await patientOf(doctorA, over);
  await alsoTreatedBy(patient, doctorB);
  return patient;
}

const chart = (session: Session, patient: TestPatient) => get(session, `/patients/${patient.publicId}`);
const view = (session: Session, patient: TestPatient) => read<PatientView>(chart(session, patient));
beforeAll(async () => {
  harness = await createAuthHarness(`p563-${RUN}`);
  A = await makeHospital(harness, 'Isolation A');
  B = await makeHospital(harness, 'Isolation B');
  doctorA = await doctorAt('stays-a', A);
  colleagueA = await doctorAt('colleague-a', A);
  doctorB = await doctorAt('works-b', B);
});

afterAll(async () => {
  if (harness === undefined) return;
  const { prisma } = harness;
  const hospitals = [A, B].filter((id) => id !== '');
  const people = (
    await prisma.user.findMany({ where: { email: { endsWith: testEmail('x').slice(1) } }, select: { id: true } })
  ).map(({ id }) => id);
  await prisma.conversation.deleteMany({
    where: { OR: [{ patientId: { in: patients } }, { participants: { some: { userId: { in: people } } } }] },
  });
  await purgeHospitalRecords(prisma, patients);
  await prisma.patient.deleteMany({ where: { id: { in: patients } } });
  await prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await prisma.hospitalStaffAffiliation.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.reset();
  await harness.close();
});


const stateOf = (patient: TestPatient, hospitalId: string) =>
  harness.prisma.hospitalPatientState.findFirstOrThrow({
    where: { patientId: patient.id, hospitalId },
    select: { riskLevel: true, riskAssessedAt: true, riskAssessedBy: true, medicalNotes: true },
  });
const codeOf = (response: request.Response) => [response.status, (response.body as { code?: string }).code];

describe('a risk level is somebody’s assessment', () => {
  it('is not assessed until a doctor of the hospital assesses it, at each hospital', async () => {
    const patient = await sharedPatient();
    for (const session of [doctorA, doctorB]) {
      expect(await view(session, patient)).toMatchObject({ riskLevel: 'not-assessed', riskAssessedAt: null });
    }
    const before = Date.now();
    await read(patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'low' }));

    const assessed = await view(colleagueA, patient);
    expect(assessed.riskLevel).toBe('low');
    expect(Date.parse(assessed.riskAssessedAt ?? '')).toBeGreaterThanOrEqual(before - 1_000);
    expect(await stateOf(patient, A)).toMatchObject({ riskLevel: 'LOW', riskAssessedBy: doctorA.userId });
    expect(await view(doctorB, patient)).toMatchObject({ riskLevel: 'not-assessed', riskAssessedAt: null });

    // Assessed again, by somebody else: their name and time. Anything else leaves it.
    await read(patch(colleagueA, `/patients/${patient.publicId}`, { riskLevel: 'high' }));
    const second = await stateOf(patient, A);
    expect(second).toMatchObject({ riskLevel: 'HIGH', riskAssessedBy: colleagueA.userId });
    await read(patch(doctorA, `/patients/${patient.publicId}`, { status: 'follow-up' }));
    expect(await stateOf(patient, A)).toEqual(second);
  });

  it('is found by its own filter, and not among the low ones', async () => {
    const patient = await patientOf(doctorA);
    const shown = async (riskLevel: string) =>
      (await get(doctorA, '/patients', { q: patient.name, riskLevel })).text.includes(patient.publicId);
    expect([await shown('not-assessed'), await shown('low')]).toEqual([true, false]);
    await read(patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'low' }));
    expect([await shown('not-assessed'), await shown('low')]).toEqual([false, true]);
  });

  it('is not taken back to not assessed, nor given by the one who registers or by reception', async () => {
    const patient = await patientOf(doctorA);
    await read(patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'medium' }));
    expect((await patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'not-assessed' })).status).toBe(422);
    const desk = await staffAt('risk-desk', 'reception', A);
    expect([403, 404]).toContain((await patch(desk, `/patients/${patient.publicId}`, { riskLevel: 'low' })).status);
    expect(await stateOf(patient, A)).toMatchObject({ riskLevel: 'MEDIUM', riskAssessedBy: doctorA.userId });
  });
});

describe('medical notes belong to one hospital', () => {
  it('are written by each for itself, and neither reads, replaces or clears the other’s', async () => {
    const patient = await sharedPatient({ medicalNotes: 'Registered at A' });
    expect([(await stateOf(patient, A)).medicalNotes, (await stateOf(patient, B)).medicalNotes]).toEqual(['Registered at A', null]);

    await Promise.all([
      read(patch(doctorA, `/patients/${patient.publicId}`, { medicalNotes: 'Changed at A' })),
      read(patch(doctorB, `/patients/${patient.publicId}`, { medicalNotes: 'Written at B' })),
    ]);
    expect([(await stateOf(patient, A)).medicalNotes, (await stateOf(patient, B)).medicalNotes]).toEqual(['Changed at A', 'Written at B']);
    // Nothing is left where every hospital had it.
    expect(await harness.prisma.$queryRaw`SELECT medical_notes AS note FROM patients WHERE id = ${patient.id}::uuid`).toEqual([{ note: null }]);
    for (const path of ['', '/profile']) {
      expect((await get(doctorB, `/patients/${patient.publicId}${path}`)).text).not.toContain('at A');
    }
    const stranger = await patientOf(doctorB, { medicalNotes: 'Only at B' });
    expect((await patch(doctorA, `/patients/${stranger.publicId}`, { medicalNotes: 'From A' })).status).toBe(404);
    expect((await stateOf(stranger, B)).medicalNotes).toBe('Only at B');
  });
});

describe('the removal of a patient, as the product ships', () => {
  it('is refused, changes nothing at either hospital, and is on the audit trail', async () => {
    const patient = await sharedPatient();
    const before = [await view(doctorA, patient), await view(doctorB, patient)];
    for (const session of [doctorA, doctorB]) {
      const answer = await remove(session, `/patients/${patient.publicId}`);
      expect(codeOf(answer)).toEqual([409, 'patient_removal_unavailable']);
      expect(answer.text).not.toContain(patient.name);
    }
    expect([await view(doctorA, patient), await view(doctorB, patient)]).toEqual(before);
    expect(await harness.prisma.patientDoctorAssignment.count({ where: { patientId: patient.id, revokedAt: null } })).toBe(2);
    expect(
      await harness.prisma.auditEvent.findMany({
        where: { eventType: 'patient.deactivate_refused', target: { contains: patient.publicId } },
        orderBy: { occurredAt: 'asc' },
        select: { actorId: true, hospitalId: true },
      }),
    ).toEqual([{ actorId: doctorA.userId, hospitalId: A }, { actorId: doctorB.userId, hospitalId: B }]);
  });

  it('tells a hospital the patient has never been at nothing more than before', async () => {
    const patient = await patientOf(doctorB);
    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(404);
  });
});

describe('a conversation between colleagues about a patient', () => {
  const endCare = (patient: TestPatient, doctor: Doctor) =>
    harness.prisma.patientDoctorAssignment.updateMany({
      where: { patientId: patient.id, doctorId: doctor.doctorId, revokedAt: null },
      data: { revokedAt: new Date() },
    });

  interface Thread {
    readonly id: string;
    readonly text: string;
  }
  async function about(patient: TestPatient, author: Doctor, ...others: Session[]): Promise<Thread> {
    const text = `case ${randomUUID().slice(0, 8)}`;
    const { id } = await read<{ id: string }>(
      post(author, '/conversations', { participantIds: others.map(({ userId }) => userId), topic: `topic ${text}`, patientId: patient.id }),
    );
    await read(post(author, `/conversations/${id}/messages`, { body: `${text} first` }));
    return { id, text };
  }
  // No file: the database takes none in a conversation about a patient (`clinical_attachment_file_hospital_check`).
  /** Every road to the conversation: all open, or all closed. */
  async function roads(session: Session, { id, text }: Thread): Promise<Record<string, boolean>> {
    return {
      list: (await get(session, '/conversations', { pageSize: '100' })).text.includes(id),
      read: (await get(session, `/conversations/${id}/messages`)).text.includes(text),
      search: (await get(session, '/messages/search', { q: text })).text.includes(id),
      write: (await post(session, `/conversations/${id}/messages`, { body: `${text} by ${session.userId}` })).status === 201,
    };
  }
  const all = (open: boolean) => ({ list: open, read: open, search: open, write: open });
  const unread = async (session: Session) => (await read<{ messages: number }>(get(session, '/notifications/badge-counts'))).messages;

  it('is open to the treating doctor and to those asked in, and closes to a doctor whose care ends', async () => {
    const [former, consultant, nurse] = [await doctorAt('care-former', A), await doctorAt('care-consultant', A), await staffAt('care-nurse', 'reception', A)];
    const patient = await patientOf(doctorA);
    await alsoTreatedBy(patient, former);
    const thread = await about(patient, doctorA, former, consultant, nurse);
    for (const session of [doctorA, former, consultant, nurse]) expect(await roads(session, thread)).toEqual(all(true));

    await endCare(patient, former);
    await read(post(doctorA, `/conversations/${thread.id}/messages`, { body: `${thread.text} after` }));
    expect(await roads(former, thread)).toEqual(all(false));
    expect(await unread(former)).toBe(0);
    expect((await get(former, '/dashboard/doctor/action-queue')).text).not.toContain(thread.id);
    for (const session of [doctorA, consultant, nurse]) expect(await roads(session, thread)).toEqual(all(true));
    // Nothing of it was lost, and nothing they tried was kept.
    const kept = (await get(doctorA, `/conversations/${thread.id}/messages`, { pageSize: '100' })).text;
    expect(kept).toContain(`${thread.text} first`);
    expect(kept.split(`by ${former.userId}`)).toHaveLength(2); // the one from before

    // Treating the patient again opens it again.
    await alsoTreatedBy(patient, former);
    expect(await roads(former, thread)).toEqual(all(true));
  });

  it('is open to a doctor asked in whose older assignment names no hospital, until somebody ends it', async () => {
    const older = await doctorAt('care-older', A);
    const patient = await patientOf(doctorA);
    const { id } = await harness.prisma.patientDoctorAssignment.create({ data: { patientId: patient.id, doctorId: older.doctorId } });
    const thread = await about(patient, older, doctorA);
    expect(await roads(older, thread)).toEqual(all(true));
    await harness.prisma.patientDoctorAssignment.update({ where: { id }, data: { revokedAt: new Date() } });
    expect(await roads(older, thread)).toEqual(all(false));
  });

  it('is in the overview of its hospital for those who may open it only', async () => {
    const asked = await staffAt('care-asked', 'reception', A);
    const outsider = await staffAt('care-outsider', 'reception', A);
    const patient = await patientOf(doctorA);
    const former = await doctorAt('care-listed', A);
    await alsoTreatedBy(patient, former);
    const thread = await about(patient, doctorA, asked, former);
    const overview = async (session: Session) => (await get(session, '/admin/conversations', { pageSize: '100' })).text.includes(thread.id);
    expect(await Promise.all([doctorA, asked, former, outsider, colleagueA, doctorB].map(overview))).toEqual([true, true, true, false, false, false]);
    await endCare(patient, former);
    expect(await overview(former)).toBe(false);
  });

  it('follows the patient when the only doctor hands over, and waits for one when nobody is left', async () => {
    const [first, next, consultant] = [await doctorAt('hand-first', A), await doctorAt('hand-next', A), await doctorAt('hand-consultant', A)];
    const patient = await patientOf(first);
    const thread = await about(patient, first, next, consultant);
    await endCare(patient, first);
    // Nobody in it treats the patient: closed to everybody, and nothing is deleted.
    for (const session of [first, next, consultant]) expect(await roads(session, thread)).toEqual(all(false));
    await alsoTreatedBy(patient, next);
    expect(await roads(first, thread)).toEqual(all(false));
    for (const session of [next, consultant]) expect(await roads(session, thread)).toEqual(all(true));
  });

  it('is started only with a doctor who treats the patient in it', async () => {
    const [outsider, patient] = [await doctorAt('start-outsider', A), await patientOf(doctorA)];
    const start = (session: Session, others: Session[]) =>
      post(session, '/conversations', { participantIds: others.map(({ userId }) => userId), topic: 'Case', patientId: patient.id });
    expect(codeOf(await start(outsider, [colleagueA]))).toEqual([422, 'treating_doctor_required']);
    expect((await start(outsider, [doctorA])).status).toBe(201);
    // Somebody of another hospital is nobody here, as everywhere.
    expect(codeOf(await start(doctorA, [doctorB]))).toEqual([422, 'validation_failed']);
  });

  it('is not written in by a doctor whose care ends at the same moment as they write', async () => {
    const [former, patient] = [await doctorAt('race-former', A), await patientOf(doctorA)];
    await alsoTreatedBy(patient, former);
    const thread = await about(patient, doctorA, former);
    const [, ...answers] = await Promise.all([
      endCare(patient, former),
      ...[1, 2, 3, 4].map((n) => post(former, `/conversations/${thread.id}/messages`, { body: `race ${String(n)}` })),
    ]);
    const accepted = answers.filter(({ status }) => status === 201).length;
    expect(await harness.prisma.message.count({ where: { conversationId: thread.id, authorId: former.userId } })).toBe(accepted);
    expect(await roads(former, thread)).toEqual(all(false));
  });

  it('one about no patient stays open to the colleagues, whoever treats whom', async () => {
    const [former, patient] = [await doctorAt('plain-former', A), await patientOf(doctorA)];
    await alsoTreatedBy(patient, former);
    const { id } = await read<{ id: string }>(post(doctorA, '/conversations', { participantIds: [former.userId], topic: 'Rota' }));
    await endCare(patient, former);
    expect((await get(former, `/conversations/${id}/messages`)).status).toBe(200);
  });
});
