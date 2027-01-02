import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PATIENT_REMOVAL_POLICY } from '../src/modules/patients/services/patient-removal.policy';
import { TransactionalAuditWriter } from '../src/shared/audit';
import { JOB_QUEUE, type JobQueuePort } from '../src/shared/jobs';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  patientRegistrationBody,
  purgeHospitalRecords,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createGate, waitUntil } from './support/barrier';
import { makeHospital, seedAdminToken } from './support/hospital-admin-fixture';
import { orderTest } from './support/lab-fixture';
import { raceOnRow } from './support/row-race';

/**
 * ADR-065, D-065-05 — a Hospital Admin gives a patient another treating doctor
 * of their own hospital, and ends that.
 *
 * Who may, who can be chosen, that it stays within one hospital, that an ended
 * assignment gives nothing from the next request on, and what happens when two
 * changes meet. That the doctor then hears of critical results, and no longer
 * once it ended, is in `critical-lab-alerts.e2e-spec.ts`. The file runs as the
 * owner, whom Row-Level Security does not bind, and as the restricted runtime
 * role; what the database refuses by itself is in `rls-hospital-isolation`.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const API = '/api/v1';
const PASSWORD = 'Medora123!';
const REASON = 'The primary doctor is away for two weeks';
const ASSIGNED = 'patient.treating_doctor_assigned';
const ENDED = 'patient.treating_doctor_ended';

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
}
interface View {
  id: string;
  doctorId: string;
  role: string;
  availability: string;
}

let harness: AuthHarness;
let A = '';
let B = '';
let adminA: Session;
let adminB: Session;
let platform: Session;
/** Treats every patient of these cases at A, and nobody else does. */
let primary: Doctor;
let doctorB: Doctor;
let enqueued: ReturnType<typeof vi.fn>;
const patients: string[] = [];
let sequence = 0;

const as = (session: { readonly token: string }) => ({ Authorization: `Bearer ${session.token}` });
const get = (session: Session, path: string, query: Record<string, string> = {}) =>
  request(harness.server).get(`${API}${path}`).query(query).set(as(session));
const post = (session: Session, path: string, body: object = {}) =>
  request(harness.server).post(`${API}${path}`).set(as(session)).set('Idempotency-Key', randomUUID()).send(body);

async function read<T>(call: request.Test): Promise<T> {
  const response = await call;
  expect(response.status, `${call.method} ${call.url}: ${JSON.stringify(response.body)}`).toBeLessThan(300);
  return dataOf<T>(response);
}

async function signIn(email: string): Promise<Session> {
  const { accessToken } = await read<{ accessToken: string }>(
    request(harness.server).post(`${API}/auth/login`).send({ email, password: PASSWORD, rememberMe: false }),
  );
  const { id } = await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } });
  return { token: accessToken, userId: id, email };
}

async function register(patient = false): Promise<string> {
  sequence += 1;
  const email = testEmail(`person-${String(sequence)}`);
  await read(
    request(harness.server)
      .post(`${API}/auth/register`)
      .send(patient ? patientRegistrationBody({ email }) : registrationBody({ email })),
  );
  await markVerified(harness.prisma, email);
  return email;
}

async function doctorAt(hospitalId: string): Promise<Doctor> {
  const email = await register();
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  return { ...(await signIn(email)), doctorId };
}

async function staffAt(role: string, hospitalId: string): Promise<Session> {
  const email = await register();
  const { id } = await harness.prisma.role.findUniqueOrThrow({ where: { code: role }, select: { id: true } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: id } });
  await makeClinicalStaff(harness.prisma, email, hospitalId);
  return signIn(email);
}

async function patientOf(doctor: Doctor): Promise<TestPatient> {
  const { id: publicId } = await read<{ id: string }>(
    post(doctor, '/patients', {
      fullName: `Treated ${randomUUID().slice(0, 8)}`,
      dateOfBirth: '1971-03-09',
      gender: 'female',
      bloodType: 'AB-',
      phone: '+20 100 214 3387',
      allergies: [],
      chronicConditions: [],
    }),
  );
  const { id } = await harness.prisma.patient.findUniqueOrThrow({ where: { publicId }, select: { id: true } });
  patients.push(id);
  return { id, publicId };
}

/** Written straight to the database: how it came about is not what the case is about. */
async function liveRow(patient: TestPatient, doctor: Doctor, hospitalId: string): Promise<string> {
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, hospitalId },
    select: { id: true },
  });
  const { id } = await harness.prisma.patientDoctorAssignment.create({
    data: {
      patientId: patient.id,
      doctorId: doctor.doctorId,
      hospitalId,
      hospitalMedicalRecordId: await recordPatientAt(harness.prisma, patient.id, hospitalId),
      doctorEmploymentId: employment.id,
    },
    select: { id: true },
  });
  return id;
}

/** An order with a critical value. The value itself is the subject of another file. */
async function criticalOrder(patient: TestPatient): Promise<void> {
  const { id } = await orderTest(harness, primary.token, patient.publicId);
  await harness.prisma.labOrder.update({ where: { publicId: id }, data: { hasCriticalResult: true } });
}

const team = (patient: TestPatient) => `/patients/${patient.publicId}/treating-doctors`;
const assign = (session: Session, patient: TestPatient, doctor: { readonly doctorId: string }) =>
  post(session, team(patient), { doctorId: doctor.doctorId, reason: REASON });
const end = (session: Session, patient: TestPatient, assignmentId: string) =>
  post(session, `${team(patient)}/${assignmentId}/end`, { reason: REASON });
const listed = async (session: Session, patient: TestPatient) =>
  (await read<View[]>(get(session, team(patient)))).map(({ doctorId }) => doctorId);

const rows = (patient: TestPatient) =>
  harness.prisma.patientDoctorAssignment.findMany({
    where: { patientId: patient.id },
    orderBy: [{ assignedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true, doctorId: true, hospitalId: true, role: true, grantedBy: true, assignedAt: true, revokedAt: true,
      doctorEmploymentId: true, hospitalMedicalRecordId: true,
    },
  });
const live = async (patient: TestPatient) =>
  (await rows(patient)).filter(({ revokedAt }) => revokedAt === null).map(({ doctorId }) => doctorId).sort();
const audited = (patient: TestPatient, eventType: string) =>
  harness.prisma.auditEvent.findMany({
    where: { eventType, target: `patient:${patient.publicId}` },
    orderBy: { occurredAt: 'asc' },
    select: { actorId: true, hospitalId: true, occurredAt: true, payload: true },
  });

const employmentOf = (doctor: Doctor, hospitalId: string) =>
  harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId: doctor.doctorId, hospitalId, endedAt: null },
    select: { id: true },
  });
async function leaves(doctor: Doctor, hospitalId: string): Promise<request.Response> {
  const { id } = await employmentOf(doctor, hospitalId);
  return post(platform, `/hospitals/${hospitalId}/doctor-employments/${id}/end`, { reason: 'Contract ended' });
}

beforeAll(async () => {
  harness = await createAuthHarness('treatdoc', { overrides: [{ token: PATIENT_REMOVAL_POLICY, value: { available: true } }] });
  // The job reads the results of every file that runs now; here it is enough that it is asked for.
  enqueued = vi.fn(() => Promise.resolve());
  vi.spyOn(harness.app.get<JobQueuePort>(JOB_QUEUE), 'enqueue').mockImplementation(enqueued as never);
  A = await makeHospital(harness, 'Treating A');
  B = await makeHospital(harness, 'Treating B');
  adminA = await seedAdminToken(harness, 'admin-a', { hospitalId: A });
  adminB = await seedAdminToken(harness, 'admin-b', { hospitalId: B });
  platform = await seedAdminToken(harness, 'platform', { platform: true });
  primary = await doctorAt(A);
  doctorB = await doctorAt(B);
});

beforeEach(() => {
  enqueued.mockClear();
});

afterAll(async () => {
  if (harness === undefined) return;
  const { prisma } = harness;
  const hospitals = [A, B].filter((id) => id !== '');
  await prisma.conversation.deleteMany({ where: { patientId: { in: patients } } });
  await purgeHospitalRecords(prisma, patients);
  await prisma.patient.deleteMany({ where: { id: { in: patients } } });
  await prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await prisma.hospitalStaffAffiliation.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.reset();
  await harness.close();
});

describe('who decides', () => {
  it('is the Hospital Admin: the doctor joins the one who treats the patient, and it is on record', async () => {
    const [patient, second, third] = [await patientOf(primary), await doctorAt(A), await doctorAt(A)];
    await criticalOrder(patient);
    const started = new Date();
    const view = await read<View>(assign(adminA, patient, second));
    expect(view).toEqual({
      id: expect.any(String) as string,
      doctorId: second.doctorId,
      fullName: expect.any(String) as string,
      specialty: expect.any(String) as string,
      role: 'consulting',
      assignedAt: expect.any(String) as string,
      availability: 'available',
    });
    await read(assign(adminA, patient, third));

    // As many as the patient needs, the primary doctor first and unchanged.
    expect(await listed(adminA, patient)).toEqual([primary.doctorId, second.doctorId, third.doctorId]);
    const row = (await rows(patient)).find(({ id }) => id === view.id)!;
    expect(row).toMatchObject({
      hospitalId: A,
      role: 'consulting',
      grantedBy: adminA.userId,
      hospitalMedicalRecordId: await recordPatientAt(harness.prisma, patient.id, A),
      doctorEmploymentId: (await employmentOf(second, A)).id,
    });
    expect(row.assignedAt.getTime()).toBeGreaterThanOrEqual(started.getTime());

    const [filed, ...others] = await audited(patient, ASSIGNED);
    expect(filed?.payload).not.toHaveProperty('leftBehindEnded');
    expect(others).toHaveLength(1);
    expect(filed).toMatchObject({
      actorId: adminA.userId,
      hospitalId: A,
      occurredAt: row.assignedAt,
      payload: {
        assignmentId: view.id,
        doctorId: second.doctorId,
        doctorUserId: second.userId,
        effectiveAt: row.assignedAt.toISOString(),
        reason: REASON,
      },
    });
    // Open critical results are looked at again at once.
    expect(enqueued).toHaveBeenCalledTimes(2);
    expect(enqueued).toHaveBeenLastCalledWith('notifications.critical-lab-reraise', 'manual');

    const ended = await read<{ endedAt: string }>(end(adminA, patient, view.id));
    expect(await audited(patient, ENDED)).toMatchObject([
      {
        actorId: adminA.userId,
        hospitalId: A,
        payload: { assignmentId: view.id, doctorId: second.doctorId, effectiveAt: ended.endedAt, reason: REASON },
      },
    ]);
    expect(await live(patient)).toEqual([primary.doctorId, third.doctorId].sort());
    expect(enqueued).toHaveBeenCalledTimes(3);
  });

  it('is nobody else: not a doctor, other staff, the patient, another hospital or the platform', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const existing = await read<View>(assign(adminA, patient, second));
    const candidate = await doctorAt(A);
    const account = await signIn(await register(true));
    await harness.prisma.patient.update({ where: { id: patient.id }, data: { userId: account.userId } });
    const before = await rows(patient);

    const everybodyElse: [string, Session, number][] = [
      ['the primary doctor', primary, 403],
      ['the additional doctor', second, 403],
      ['the candidate', candidate, 403],
      ['reception', await staffAt('reception', A), 403],
      ['a nurse', await staffAt('nurse', A), 403],
      ['the patient', account, 403],
      ['an administrator of nothing', await seedAdminToken(harness, 'admin-none', 'none'), 403],
      ['the other hospital', adminB, 404],
      ['the platform', platform, 404],
    ];
    for (const [who, session, status] of everybodyElse) {
      for (const call of [
        get(session, team(patient)),
        assign(session, patient, candidate),
        // Their own hospital in the request does not help.
        assign(session, patient, candidate).query({ hospitalId: A }).set('X-Hospital-Id', A),
        end(session, patient, existing.id),
      ]) {
        const response = await call;
        expect(response.status, `${who}: ${call.method} ${call.url}`).toBe(status);
        expect(response.text).not.toContain(second.doctorId);
      }
    }
    expect((await request(harness.server).get(`${API}${team(patient)}`)).status).toBe(401);
    expect(await rows(patient)).toEqual(before);
    expect(await audited(patient, ASSIGNED)).toHaveLength(1);
    expect(await audited(patient, ENDED)).toHaveLength(0);
    // Who reached for a patient they do not have is on record (AZ-06), and of which hospital is not said.
    const denied = await audited(patient, 'patient_scope.denied');
    expect(new Set(denied.map(({ actorId }) => actorId))).toEqual(new Set([adminB.userId, platform.userId]));
    expect(JSON.stringify(denied)).not.toContain(A);
  });

  it('is not an administrator whose role ended, with the session they still have', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const former = await seedAdminToken(harness, 'admin-former', { hospitalId: A });
    expect(await listed(former, patient)).toEqual([primary.doctorId]);
    await harness.prisma.hospitalRoleAssignment.updateMany({
      where: { userId: former.userId },
      data: { revokedAt: new Date() },
    });
    expect((await get(former, team(patient))).status).toBe(403);
    expect((await assign(former, patient, second)).status).toBe(403);
    expect(await live(patient)).toEqual([primary.doctorId]);
  });

  it('says why: a change without a reason, or with a field it does not know, is refused', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    for (const body of [
      { doctorId: second.doctorId },
      { doctorId: second.doctorId, reason: 'short' },
      { doctorId: 'not-a-uuid', reason: REASON },
      { doctorId: second.doctorId, reason: REASON, role: 'primary' },
      { doctorId: second.doctorId, reason: REASON, hospitalId: B },
    ]) {
      expect((await post(adminA, team(patient), body)).status, JSON.stringify(body)).toBe(422);
    }
    expect(await live(patient)).toEqual([primary.doctorId]);
  });
});

describe('who can be chosen', () => {
  it('is a doctor who may treat at this hospital today, with one answer for everybody else', async () => {
    const patient = await patientOf(primary);
    const change = async (doctor: Doctor, data: object) => {
      await harness.prisma.doctor.update({ where: { id: doctor.doctorId }, data });
      return doctor;
    };
    const account = async (doctor: Doctor, data: object) => {
      await harness.prisma.user.update({ where: { id: doctor.userId }, data });
      return doctor;
    };
    const without = async (code: string) => {
      const doctor = await doctorAt(A);
      const permission = await harness.prisma.permission.findUniqueOrThrow({ where: { code }, select: { id: true } });
      await harness.prisma.userPermission.create({ data: { userId: doctor.userId, permissionId: permission.id, allowed: false } });
      return account(doctor, { authzVersion: { increment: 1 } });
    };
    const left = await doctorAt(A);
    expect((await leaves(left, A)).status).toBe(200);

    const refused: [string, { readonly doctorId: string }][] = [
      ['a doctor of the other hospital', doctorB],
      ['one who left', left],
      ['one who is not verified', await change(await doctorAt(A), { verificationStatus: 'PENDING' })],
      ['one who does not practise', await change(await doctorAt(A), { practiceStatus: 'SUSPENDED' })],
      ['a suspended account', await account(await doctorAt(A), { status: 'SUSPENDED' })],
      ['one who may not open records', await without('records.view')],
      ['one who may not review results', await without('labs.review')],
      ['nobody', { doctorId: randomUUID() }],
    ];
    const answers = new Set<string>();
    for (const [who, doctor] of refused) {
      const response = await assign(adminA, patient, doctor);
      expect(response.status, who).toBe(422);
      const { code, message, fieldErrors } = errorBody(response);
      expect(code, who).toBe('doctor_not_eligible');
      answers.add(JSON.stringify([message, fieldErrors]));
    }
    expect(answers.size, 'the answer does not say which it was').toBe(1);
    expect(await live(patient)).toEqual([primary.doctorId]);
    expect(await audited(patient, ASSIGNED)).toEqual([]);
    expect(enqueued).not.toHaveBeenCalled();
  });

  it('may be away: the list says so, and says when somebody on it can no longer treat', async () => {
    const [patient, away, later] = [await patientOf(primary), await doctorAt(A), await doctorAt(A)];
    await harness.prisma.doctor.update({ where: { id: away.doctorId }, data: { practiceStatus: 'VACATION' } });
    expect((await read<View>(assign(adminA, patient, away))).availability).toBe('on_vacation');
    await read(assign(adminA, patient, later));
    await harness.prisma.user.update({ where: { id: later.userId }, data: { status: 'SUSPENDED' } });
    expect((await read<View[]>(get(adminA, team(patient)))).map(({ availability }) => availability)).toEqual([
      'available', 'on_vacation', 'unavailable',
    ]);
  });

  it('is not somebody who treats the patient already, and the primary doctor is not ended here', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    await read(assign(adminA, patient, second));
    for (const doctor of [second, primary]) {
      const response = await assign(adminA, patient, doctor);
      expect(response.status).toBe(409);
      expect(errorBody(response).code).toBe('already_assigned');
    }
    const first = (await rows(patient)).find(({ role }) => role === 'primary')!;
    const response = await end(adminA, patient, first.id);
    expect(response.status).toBe(409);
    expect(errorBody(response).code).toBe('primary_doctor');
    expect(await live(patient)).toEqual([primary.doctorId, second.doctorId].sort());
  });
});

describe('an assignment belongs to one hospital', () => {
  it('leaves the other hospital’s doctors as they were, and does not show them', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const atB = await liveRow(patient, doctorB, B);
    const other = (await rows(patient)).find(({ id }) => id === atB);

    const view = await read<View>(assign(adminA, patient, second));
    expect(await listed(adminA, patient)).toEqual([primary.doctorId, second.doctorId]);
    expect(await listed(adminB, patient)).toEqual([doctorB.doctorId]);

    // By its id, each other's assignments do not exist.
    expect((await end(adminA, patient, atB)).status).toBe(404);
    expect((await end(adminB, patient, view.id)).status).toBe(404);
    expect((await end(adminA, patient, 'not-an-id')).status).toBe(404);
    await read(end(adminA, patient, view.id));
    expect((await rows(patient)).find(({ id }) => id === atB)).toEqual(other);
  });

  it('can be the same doctor’s at two hospitals, and each ends its own only', async () => {
    // Worked at B, where nobody ended the care; works at A now.
    const moved = await doctorAt(B);
    const patient = await patientOf(primary);
    const atB = await liveRow(patient, moved, B);
    const other = (await rows(patient)).find(({ id }) => id === atB);
    await harness.prisma.doctorEmployment.updateMany({ where: { doctorId: moved.doctorId }, data: { endedAt: new Date() } });
    await harness.prisma.doctorEmployment.create({ data: { doctorId: moved.doctorId, hospitalId: A } });

    const atA = await read<View>(assign(adminA, patient, moved));
    expect((await rows(patient)).find(({ id }) => id === atB)).toEqual(other);
    await read(end(adminA, patient, atA.id));
    expect((await rows(patient)).find(({ id }) => id === atB)).toEqual(other);
    await read(assign(adminA, patient, moved));
    expect((await rows(patient)).find(({ id }) => id === atB)).toEqual(other);
    expect((await rows(patient)).filter(({ hospitalId }) => hospitalId === A)).toHaveLength(3);

    // What was left behind at B treats nobody: it is not on B's list, and B cannot end it.
    expect(await listed(adminB, patient)).toEqual([]);
    expect((await end(adminB, patient, atB)).status).toBe(404);
  });

  it('can be given anew to a doctor who came back, where an earlier one was left behind', async () => {
    const [returned, patient] = [await doctorAt(B), await patientOf(primary)];
    const left = await liveRow(patient, returned, B);
    await harness.prisma.patientDoctorAssignment.update({ where: { id: left }, data: { role: 'primary' } });
    const endedAt = new Date(Date.now() + 1_000);
    await harness.prisma.doctorEmployment.updateMany({ where: { doctorId: returned.doctorId }, data: { endedAt } });
    await harness.prisma.doctorEmployment.create({ data: { doctorId: returned.doctorId, hospitalId: B } });
    const atA = (await rows(patient)).filter(({ hospitalId }) => hospitalId === A);
    expect(await listed(adminB, patient)).toEqual([]);

    const view = await read<View>(assign(adminB, patient, returned));
    expect(view.availability).toBe('available');
    expect(await listed(adminB, patient)).toEqual([returned.doctorId]);
    // It ended with the employment that it was made under.
    expect((await rows(patient)).find(({ id }) => id === left)).toMatchObject({ role: 'primary', revokedAt: endedAt });
    const filed = await audited(patient, ASSIGNED);
    expect(filed.at(-1)).toMatchObject({ payload: { doctorId: returned.doctorId, leftBehindEnded: 1 } });
    expect((await rows(patient)).filter(({ hospitalId }) => hospitalId === A)).toEqual(atA);
    expect((await assign(adminB, patient, returned)).status).toBe(409);
  });

  it('does not exist for a patient whom the hospital does not have, or has removed', async () => {
    const [elsewhere, second] = [await patientOf(doctorB), await doctorAt(A)];
    expect((await get(adminA, team(elsewhere))).status).toBe(404);
    expect((await assign(adminA, elsewhere, second)).status).toBe(404);
    expect((await get(adminA, team({ id: '', publicId: 'PT-NOBODY' }))).status).toBe(404);

    const patient = await patientOf(primary);
    await liveRow(patient, doctorB, B);
    const view = await read<View>(assign(adminA, patient, second));
    expect((await request(harness.server).delete(`${API}/patients/${patient.publicId}`).set(as(primary))).status).toBe(204);
    expect((await get(adminA, team(patient))).status).toBe(404);
    expect((await assign(adminA, patient, await doctorAt(A))).status).toBe(404);
    expect((await end(adminA, patient, view.id)).status).toBe(404);
    // The removal ended A's, and nothing of B's.
    expect(await live(patient)).toEqual([doctorB.doctorId]);
    expect(await listed(adminB, patient)).toEqual([doctorB.doctorId]);
    const [filed] = await audited(patient, 'patient.deactivate');
    expect((filed?.payload as { treatingDoctorsEnded: string }).treatingDoctorsEnded.split(',').sort())
      .toEqual([primary.doctorId, second.doctorId].sort());
  });
});

describe('what an assignment gives, and its end takes', () => {
  it('ends with the next request: the conversation, the lists and the patient’s own view of the team', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const account = await signIn(await register(true));
    await harness.prisma.patient.update({ where: { id: patient.id }, data: { userId: account.userId } });
    const { id: order } = await orderTest(harness, primary.token, patient.publicId);
    const worklist = async () =>
      (await get(second, '/lab-orders', { pageSize: '100' })).text + (await get(second, '/patients', { pageSize: '100' })).text;
    const write = () => post(second, `/patients/${patient.publicId}/conversations`, { topic: 'Cover', body: 'I am covering' });
    const teamOf = async () =>
      (await read<{ items: { doctorId?: string; id?: string }[] }>(get(account, '/me/care-team'))).items;

    expect((await write()).status, 'before').toBe(403);
    expect(await teamOf()).toHaveLength(1);
    expect(await worklist()).not.toContain(order);

    const view = await read<View>(assign(adminA, patient, second));
    const thread = await read<{ id: string }>(write());
    await read(post(account, `/me/conversations/${thread.id}/messages`, { body: 'Thank you' }));
    expect((await get(second, `/conversations/${thread.id}/messages`)).text).toContain('Thank you');
    expect((await read<{ messages: number }>(get(second, '/notifications/badge-counts'))).messages).toBe(1);
    expect(await teamOf()).toHaveLength(2);
    expect(await worklist()).toContain(order);
    expect((await get(second, '/patients', { pageSize: '100' })).text).toContain(patient.publicId);

    await read(end(adminA, patient, view.id));
    // With the very same session.
    expect([403, 404]).toContain((await get(second, `/conversations/${thread.id}/messages`)).status);
    expect([403, 404]).toContain((await post(second, `/conversations/${thread.id}/messages`, { body: 'Still here' })).status);
    expect((await get(second, '/conversations', { pageSize: '100' })).text).not.toContain(thread.id);
    expect((await write()).status).toBe(403);
    expect((await read<{ messages: number }>(get(second, '/notifications/badge-counts'))).messages).toBe(0);
    expect(await worklist()).not.toContain(order);
    expect(await worklist()).not.toContain(patient.publicId);
    expect(await teamOf()).toHaveLength(1);

    // The chart is open to every doctor who works at the hospital, treating or
    // not (ADR-054 O5). It closes when they leave.
    expect((await get(second, `/patients/${patient.publicId}`)).status).toBe(200);
    expect((await leaves(second, A)).status).toBe(200);
    expect((await get(second, `/patients/${patient.publicId}`)).status).toBe(401);
    const again = await request(harness.server)
      .post(`${API}/auth/login`)
      .send({ email: second.email, password: PASSWORD, rememberMe: false });
    expect(errorBody(again).code, 'works nowhere now').toBe('account_inactive');
  });

  it('can be given again, and every time is on record', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const first = await read<View>(assign(adminA, patient, second));
    await read(end(adminA, patient, first.id));
    expect((await end(adminA, patient, first.id)).status, 'ended already').toBe(404);
    const again = await read<View>(assign(adminA, patient, second));
    expect(again.id).not.toBe(first.id);
    expect((await rows(patient)).filter(({ doctorId }) => doctorId === second.doctorId).map(({ revokedAt }) => revokedAt === null))
      .toEqual([false, true]);
    expect(await audited(patient, ASSIGNED)).toHaveLength(2);
    expect(await audited(patient, ENDED)).toHaveLength(1);
  });

  it('is committed also when the queue does not take the job', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    await criticalOrder(patient);
    enqueued.mockRejectedValueOnce(new Error('broker down'));
    await read(assign(adminA, patient, second));
    expect(enqueued).toHaveBeenCalledOnce();
    expect(await live(patient)).toEqual([primary.doctorId, second.doctorId].sort());
  });

  it('asks for no run of the job when the patient never had a critical result', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const { id } = await read<View>(assign(adminA, patient, second));
    await read(end(adminA, patient, id));
    expect(enqueued).not.toHaveBeenCalled();
  });

  it('is not made when it cannot be filed', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const existing = await read<View>(assign(adminA, patient, second));
    const third = await doctorAt(A);
    const filing = vi.spyOn(harness.app.get(TransactionalAuditWriter), 'recordWithin').mockRejectedValue(new Error('no ledger'));
    try {
      expect((await assign(adminA, patient, third)).status).toBe(500);
      expect((await end(adminA, patient, existing.id)).status).toBe(500);
    } finally {
      filing.mockRestore();
    }
    expect(await live(patient)).toEqual([primary.doctorId, second.doctorId].sort());
  });
});

describe('two changes at the same moment', () => {
  /** Holds an assignment after its row is written and before it is committed. */
  function held() {
    const gate = createGate();
    const writer = harness.app.get(TransactionalAuditWriter);
    const real = writer.recordWithin.bind(writer);
    const spy = vi.spyOn(writer, 'recordWithin').mockImplementation(async (tx, event) => {
      if (event.action === ASSIGNED) await gate.arrive();
      return real(tx, event);
    });
    return {
      written: () => waitUntil(() => (gate.arrivals() > 0 ? true : undefined), 'the assignment to be written'),
      release: () => {
        gate.open();
        spy.mockRestore();
      },
    };
  }
  /** Until some session waits for a lock that the held assignment has. */
  const waiting = (statement: string) =>
    waitUntil(async () => {
      const [row] = await harness.prisma.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE ${statement}`;
      return (row?.n ?? 0) > 0 ? true : undefined;
    }, `a statement like ${statement} to wait`);
  const sent = async (call: PromiseLike<request.Response>) => await call;

  it('the same doctor twice: one assignment, one entry, and a plain refusal', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const hold = held();
    const first = sent(assign(adminA, patient, second));
    await hold.written();
    const late = sent(assign(adminA, patient, second));
    await waiting('%INSERT INTO%patient_doctor_assignments%');
    hold.release();
    expect([(await first).status, (await late).status]).toEqual([201, 409]);
    expect(await live(patient)).toEqual([primary.doctorId, second.doctorId].sort());
    expect(await audited(patient, ASSIGNED)).toHaveLength(1);
  });

  it('the assignment ended twice: once, with one entry', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const { id } = await read<View>(assign(adminA, patient, second));
    const answers = await raceOnRow(harness.prisma, 'patient_doctor_assignments', id, [
      () => sent(end(adminA, patient, id)),
      () => sent(end(adminA, patient, id)),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 404]);
    expect(await audited(patient, ENDED)).toHaveLength(1);
  });

  it('the doctor leaves first: nothing is assigned', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const { id } = await employmentOf(second, A);
    const [answer] = await raceOnRow(
      harness.prisma,
      'doctor_employments',
      id,
      [() => sent(assign(adminA, patient, second))],
      (tx) => tx.doctorEmployment.update({ where: { id }, data: { endedAt: new Date() } }),
    );
    expect(answer?.status).toBe(422);
    expect(await live(patient)).toEqual([primary.doctorId]);
    expect(await audited(patient, ASSIGNED)).toEqual([]);
  });

  it('the doctor leaves just after: the leave ends the new assignment too', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const hold = held();
    const assigned = sent(assign(adminA, patient, second));
    await hold.written();
    const left = leaves(second, A);
    await waiting('%doctor_employments%');
    hold.release();
    expect([(await assigned).status, (await left).status]).toEqual([201, 200]);
    expect(await live(patient)).toEqual([primary.doctorId]);
  });

  it('the patient is removed first: nothing is assigned', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const record = await recordPatientAt(harness.prisma, patient.id, A);
    const [answer] = await raceOnRow(
      harness.prisma,
      'hospital_medical_records',
      record,
      [() => sent(assign(adminA, patient, second))],
      async (tx) => {
        await tx.hospitalMedicalRecord.update({ where: { id: record }, data: { deletedAt: new Date() } });
      },
    );
    expect(answer?.status).toBe(404);
    expect(await live(patient)).toEqual([primary.doctorId]);
  });

  it('the patient is removed just after: the removal ends the new assignment too', async () => {
    const [patient, second] = [await patientOf(primary), await doctorAt(A)];
    const hold = held();
    const assigned = sent(assign(adminA, patient, second));
    await hold.written();
    const removed = sent(request(harness.server).delete(`${API}/patients/${patient.publicId}`).set(as(primary)));
    await waiting('%hospital_medical_records%');
    hold.release();
    expect([(await assigned).status, (await removed).status]).toEqual([201, 204]);
    expect(await live(patient)).toEqual([]);
  });

  it('both hospitals assign to their shared patient: each has its own', async () => {
    const patient = await patientOf(primary);
    await liveRow(patient, doctorB, B);
    const [second, other] = [await doctorAt(A), await doctorAt(B)];
    const answers = await Promise.all([sent(assign(adminA, patient, second)), sent(assign(adminB, patient, other))]);
    expect(answers.map(({ status }) => status)).toEqual([201, 201]);
    expect(await listed(adminA, patient)).toEqual([primary.doctorId, second.doctorId]);
    expect(await listed(adminB, patient)).toEqual([doctorB.doctorId, other.doctorId]);
  });
});
