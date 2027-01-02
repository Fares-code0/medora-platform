import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { NotificationDispatchService } from '../src/modules/notifications/services/notification-dispatch.service';
import { PATIENT_REMOVAL_POLICY } from '../src/modules/patients/services/patient-removal.policy';
import { FILE_STORAGE, type FileStoragePort, type FileUpload, type StoredFile } from '../src/shared/files';
import {
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  patientRegistrationBody,
  purgeHospitalRecords,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { makeHospital, seedAdminToken } from './support/hospital-admin-fixture';

/**
 * DR-03 and OD-12 — what one hospital decides about a patient is that
 * hospital's, and its staff conversations are its current staff's.
 *
 * Every case has a patient who is treated at two hospitals, or a member of
 * staff who has left one. Each says both halves: the other hospital is not
 * touched, and the work that is allowed still works. All of it goes over HTTP,
 * and the file runs as the owner and as the restricted runtime role, so
 * neither the application nor Row-Level Security carries a rule alone.
 * `rls-hospital-isolation.e2e-spec.ts` asks the database directly.
 */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

const API = '/api/v1';
const PASSWORD = 'Medora123!';
const RUN = randomUUID().slice(0, 8);
const FILE_PREFIX = `HISO ${RUN} `;
const PDF = Buffer.from('%PDF-1.7\nhospital isolation\n');

class InMemoryStorage implements FileStoragePort {
  readonly objects = new Map<string, Buffer>();

  put(upload: FileUpload): Promise<StoredFile> {
    const key = `${upload.kind}/hiso-${RUN}-${String(this.objects.size)}`;
    this.objects.set(key, upload.content);
    return Promise.resolve({
      id: key,
      key,
      name: upload.name,
      mimeType: upload.mimeType,
      sizeBytes: upload.content.byteLength,
      scanStatus: 'pending',
    });
  }

  signedDownloadUrl(key: string, ttlSeconds: number): Promise<string> {
    return Promise.resolve(`https://objects.test/${key}?ttl=${String(ttlSeconds)}`);
  }

  get(key: string): Promise<Buffer> {
    const object = this.objects.get(key);
    return object === undefined ? Promise.reject(new Error(`no object at ${key}`)) : Promise.resolve(object);
  }

  remove(key: string): Promise<void> {
    this.objects.delete(key);
    return Promise.resolve();
  }
}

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
  phone: string;
}
interface Page<T> {
  items: T[];
  totalItems: number;
}

let harness: AuthHarness;
let A = '';
let B = '';
/** Two doctors who stay at A, and the one who practises at B. */
let doctorA: Doctor;
let colleagueA: Doctor;
let doctorB: Doctor;
let platform: Session;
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

async function register(local: string, patient = false): Promise<string> {
  const email = testEmail(local);
  const body = patient ? patientRegistrationBody({ email }) : registrationBody({ email });
  await read(request(harness.server).post(`${API}/auth/register`).send(body));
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

/** What a booking by the patient does to the record of a hospital that removed them. */
async function reopened(patient: TestPatient, hospitalId: string): Promise<void> {
  await harness.prisma.hospitalMedicalRecord.update({
    where: { patientId_hospitalId: { patientId: patient.id, hospitalId } },
    data: { deletedAt: null },
  });
}

/** A signed prescription of the patient, `RX-…`. */
async function prescribe(doctor: Doctor, patient: TestPatient): Promise<string> {
  const { id: medicationId } = await harness.prisma.medication.findFirstOrThrow({ where: { name: 'Amoxil' }, select: { id: true } });
  const draft = await read<{ id: string }>(
    post(doctor, '/prescriptions', {
      patientId: patient.publicId,
      medicationId,
      strength: '500 mg',
      dosage: '500 mg',
      frequency: 'Three times daily',
      durationDays: 7,
      quantity: 21,
      refillsAllowed: 0,
      instructions: 'Isolation',
      startDate: new Date().toISOString(),
    }),
  );
  await read(post(doctor, `/prescriptions/${draft.id}/sign`));
  return draft.id;
}

/** A patient at both hospitals: registered at A, then treated at B as well. */
async function sharedPatient(over: Record<string, unknown> = {}): Promise<TestPatient> {
  const patient = await patientOf(doctorA, over);
  await alsoTreatedBy(patient, doctorB);
  return patient;
}

const chart = (session: Session, patient: TestPatient) => get(session, `/patients/${patient.publicId}`);
const view = (session: Session, patient: TestPatient) => read<PatientView>(chart(session, patient));
const found = async (session: Session, patient: TestPatient, filter: Record<string, string> = {}): Promise<boolean> => {
  const page = await read<Page<PatientView>>(get(session, '/patients', { q: patient.name, ...filter }));
  return page.items.some((item) => item.id === patient.publicId);
};

beforeAll(async () => {
  harness = await createAuthHarness(`hiso-${RUN}`, {
    overrides: [
      { token: FILE_STORAGE, value: new InMemoryStorage() },
      // Off in the product (`post-563-corrections.e2e-spec.ts`); what it does is held here.
      { token: PATIENT_REMOVAL_POLICY, value: { available: true } },
    ],
  });
  A = await makeHospital(harness, 'Isolation A');
  B = await makeHospital(harness, 'Isolation B');
  doctorA = await doctorAt('stays-a', A);
  colleagueA = await doctorAt('colleague-a', A);
  doctorB = await doctorAt('works-b', B);
  platform = await seedAdminToken(harness, 'platform', { platform: true });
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
  await prisma.file.deleteMany({ where: { originalName: { startsWith: FILE_PREFIX } } });
  await prisma.patient.deleteMany({ where: { id: { in: patients } } });
  await prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await prisma.hospitalStaffAffiliation.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.reset();
  await harness.close();
});

describe('removing a patient belongs to one hospital', () => {
  it('leaves the patient, the care and the bookings of the other hospital as they were', async () => {
    const patient = await sharedPatient();
    const account = await signIn(await register('removed-at-a', true));
    await harness.prisma.patient.update({ where: { id: patient.id }, data: { userId: account.userId } });
    const note = await read<{ id: string }>(
      post(doctorB, `/patients/${patient.publicId}/notes`, { title: 'Kept at B', body: 'Written at B' }),
    );
    const thread = await read<{ id: string }>(
      post(doctorB, `/patients/${patient.publicId}/conversations`, { topic: 'B follow-up', body: 'How are you?' }),
    );
    await read(post(account, `/me/conversations/${thread.id}/messages`, { body: 'Better, thank you' }));
    const before = await view(doctorB, patient);
    const badge = await read<{ messages: number }>(get(doctorB, '/notifications/badge-counts'));
    expect(badge.messages).toBeGreaterThan(0);

    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(204);

    // Gone at A, for every doctor there and on every road to the chart.
    for (const session of [doctorA, colleagueA]) {
      expect((await chart(session, patient)).status).toBe(404);
      expect((await get(session, `/patients/${patient.publicId}/notes`)).status).toBe(404);
      expect(await found(session, patient)).toBe(false);
      expect((await get(session, '/patients/export', { q: patient.name })).text).not.toContain(patient.name);
      expect((await get(session, '/search', { q: patient.name })).text).not.toContain(patient.publicId);
    }
    // Exactly as it was at B.
    expect(await view(doctorB, patient)).toEqual(before);
    expect(await found(doctorB, patient)).toBe(true);
    expect((await get(doctorB, '/patients/export', { q: patient.name })).text).toContain(patient.name);
    expect((await get(doctorB, `/patients/${patient.publicId}/notes`)).text).toContain(note.id);
    expect((await get(doctorB, `/conversations/${thread.id}/messages`)).text).toContain('Better, thank you');
    await read(post(doctorB, `/conversations/${thread.id}/messages`, { body: 'Good to hear' }));
    expect(await read<{ messages: number }>(get(doctorB, '/notifications/badge-counts'))).toEqual(
      expect.objectContaining({ messages: badge.messages }),
    );
    expect(
      await harness.prisma.patientDoctorAssignment.findMany({
        where: { patientId: patient.id },
        select: { hospitalId: true, revokedAt: true },
      }),
    ).toEqual(expect.arrayContaining([{ hospitalId: B, revokedAt: null }]));
    // The patient still has their account, and the doctor at B.
    expect((await get(account, `/me/conversations/${thread.id}/messages`)).text).toContain('Good to hear');
    expect((await get(account, '/me/profile')).status).toBe(200);
  });

  it('closes the medical records of that hospital, for their author too, and none of the other', async () => {
    const patient = await sharedPatient();
    const written = (doctor: Doctor, complaint: string) =>
      read<{ id: string }>(
        post(doctor, '/medical-records', {
          patientId: patient.publicId,
          visitDate: new Date().toISOString(),
          visitType: 'Consultation',
          chiefComplaint: complaint,
          historyOfPresentIllness: 'Isolation',
          physicalExamination: 'Isolation',
        }),
      );
    const atA = await written(doctorA, `A ${RUN}`);
    const atB = await written(doctorB, `B ${RUN}`);
    expect((await get(colleagueA, `/medical-records/${atA.id}`)).status).toBe(200);
    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(204);

    for (const session of [doctorA, colleagueA, doctorB]) {
      for (const road of ['', '/versions', '/export']) {
        const response = await get(session, `/medical-records/${atA.id}${road}`);
        expect(response.status, road).toBe(404);
        expect(response.text).not.toContain(patient.name);
      }
      expect((await patch(session, `/medical-records/${atA.id}`, { chiefComplaint: 'changed after' })).status).toBe(404);
      expect((await post(session, `/medical-records/${atA.id}/notes`, { title: 'Late', body: 'Late' })).status).toBe(404);
      expect((await post(session, `/medical-records/${atA.id}/status`, { status: 'completed' })).status).toBeGreaterThanOrEqual(400);
    }
    expect((await get(doctorA, '/medical-records', { q: patient.name })).text).not.toContain(atA.id);
    // Kept, not deleted or changed; and B works on.
    expect(await harness.prisma.medicalRecord.findUniqueOrThrow({ where: { publicId: atA.id }, select: { chiefComplaint: true, deletedAt: true } }))
      .toEqual({ chiefComplaint: `A ${RUN}`, deletedAt: null });
    expect((await get(doctorB, `/medical-records/${atB.id}`)).text).toContain(`B ${RUN}`);
    await read(post(doctorB, `/medical-records/${atB.id}/notes`, { title: 'Next', body: 'Still open at B' }));
  });

  it('takes the patient’s prescriptions off the prescriber’s list, export and counts there, and not at the other', async () => {
    const patient = await sharedPatient();
    const shown = async (doctor: Doctor) => {
      const list = await get(doctor, '/prescriptions', { pageSize: '100' });
      const file = await get(doctor, '/prescriptions/export');
      expect([list.status, file.status]).toEqual([200, 200]);
      const { total, active } = await read<{ total: number; active: number }>(get(doctor, '/prescriptions/summary'));
      return { text: list.text + file.text, total, active };
    };
    const atA = await prescribe(doctorA, patient);
    const atB = await prescribe(doctorB, patient);
    const [before, other] = [await shown(doctorA), await shown(doctorB)];
    expect(before.text).toContain(atA);

    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(204);
    const after = await shown(doctorA);
    expect(after.text).not.toContain(atA);
    expect(after.text).not.toContain(patient.name);
    expect(after).toMatchObject({ total: before.total - 1, active: before.active - 1 });
    expect((await get(doctorA, `/prescriptions/${atA}`)).status).toBe(404);
    expect(await shown(doctorB)).toEqual(other);
    expect((await get(doctorB, `/prescriptions/${atB}`)).status).toBe(200);

    // A booking at A opens the record again, and the prescriptions come back with it.
    await reopened(patient, A);
    expect(await shown(doctorA)).toEqual(before);
    expect((await get(doctorA, `/prescriptions/${atA}`)).status).toBe(200);
  });

  it('takes the patient’s chart off the doctor’s overview, and leaves what still waits for the doctor', async () => {
    // A doctor of their own: the feed is short, and the other cases fill it.
    const doctor = await doctorAt('overview-a', A);
    const patient = await patientOf(doctor);
    const { id: reference } = await read<{ id: string }>(
      post(doctor, '/medical-records', {
        patientId: patient.publicId,
        visitDate: new Date().toISOString(),
        visitType: 'Consultation',
        chiefComplaint: 'Isolation',
        historyOfPresentIllness: 'Isolation',
        physicalExamination: 'Isolation',
      }),
    );
    await read(post(doctor, `/medical-records/${reference}/notes`, { title: 'Signed', body: 'Signed' }));
    const { notes } = await read<{ notes: { id: string }[] }>(get(doctor, `/medical-records/${reference}`));
    await read(post(doctor, `/medical-records/${reference}/notes/${notes[0]?.id ?? ''}/sign`));
    await read(post(doctor, `/medical-records/${reference}/notes`, { title: 'Unsigned', body: 'Unsigned' }));
    await prescribe(doctor, patient);
    const [test, visitType] = await Promise.all([
      harness.prisma.labTestCatalogue.findFirstOrThrow({ select: { id: true } }),
      harness.prisma.visitType.findFirstOrThrow({ select: { id: true } }),
    ]);
    const own = { ...(await clinicalStampFor(harness.prisma, doctor.doctorId, patient.id)), patientId: patient.id };
    const order = (id: string, hasCriticalResult: boolean, reviewed: boolean) => ({
      ...own,
      publicId: `LAB-HI${RUN}${id}`,
      testId: test.id,
      orderedBy: doctor.doctorId,
      clinicalIndication: 'Isolation',
      status: 'COMPLETED' as const,
      completedAt: new Date(),
      hasCriticalResult,
      ...(reviewed && { reviewedAt: new Date(), reviewedBy: doctor.userId }),
    });
    await harness.prisma.labOrder.createMany({ data: [order('1', true, true), order('2', true, false), order('3', false, false)] });
    await harness.prisma.appointment.create({
      data: {
        ...own,
        publicId: `APT-HI${RUN}`,
        doctorId: doctor.doctorId,
        visitTypeId: visitType.id,
        startsAt: new Date(Date.now() + 3 * 86_400_000),
        reason: 'Isolation',
        status: 'PENDING',
      },
    });

    const overview = async () => {
      const queue = await read<{ items: { kind: string }[]; counts: { unsignedNotes: number } }>(
        get(doctor, '/dashboard/doctor/action-queue'),
      );
      const activity = await read<{ kind: string; patientName: string }[]>(get(doctor, '/dashboard/doctor/recent-activity'));
      return {
        queue: queue.items.map(({ kind }) => kind).sort(),
        unsignedNotes: queue.counts.unsignedNotes,
        activity: activity.map(({ kind }) => kind).sort(),
      };
    };
    const open = {
      queue: ['appointment-request', 'critical-lab', 'unsigned-note'],
      unsignedNotes: 1,
      activity: ['lab-released', 'lab-released', 'lab-released', 'note-signed', 'prescription-issued'],
    };
    expect(await overview()).toEqual(open);

    // The critical result nobody reviewed holds the removal back, and nothing changes.
    const refused = await remove(doctor, `/patients/${patient.publicId}`);
    expect([refused.status, (refused.body as { code: string }).code]).toEqual([409, 'critical_result_waits']);
    expect(await overview()).toEqual(open);
    // One from before that rule: as such a removal left the record.
    await harness.prisma.hospitalMedicalRecord.update({
      where: { patientId_hospitalId: { patientId: patient.id, hospitalId: A } },
      data: { deletedAt: new Date() },
    });
    // The request and the results nobody reviewed still wait for an answer, each in its own list.
    const removed = { queue: ['appointment-request', 'critical-lab'], unsignedNotes: 0, activity: [] };
    expect(await overview()).toEqual(removed);
    const worklist = await get(doctor, '/lab-orders', { pageSize: '100' });
    for (const id of ['2', '3']) expect(worklist.text).toContain(`LAB-HI${RUN}${id}`);

    await reopened(patient, A);
    expect(await overview()).toEqual(open);
  });

  it('is decided at each hospital, in either order', async () => {
    const patient = await sharedPatient();
    expect((await remove(doctorB, `/patients/${patient.publicId}`)).status).toBe(204);
    expect((await chart(doctorB, patient)).status).toBe(404);
    expect((await chart(doctorA, patient)).status).toBe(200);
    // A second removal at B finds nothing; the one at A is A's own.
    expect((await remove(doctorB, `/patients/${patient.publicId}`)).status).toBe(404);
    expect((await chart(doctorA, patient)).status).toBe(200);
    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(204);
    expect((await chart(doctorA, patient)).status).toBe(404);
  });

  it('answers 404 to a hospital the patient has never been at, whatever hospital the request names', async () => {
    const patient = await patientOf(doctorB);
    for (const headers of [{}, { 'X-Hospital-Id': B }, { 'X-Tenant-Id': B }]) {
      const response = await request(harness.server)
        .delete(`${API}/patients/${patient.publicId}`)
        .query({ hospitalId: B })
        .set(as(doctorA))
        .set(headers)
        .send({ hospitalId: B });
      expect(response.status, JSON.stringify(headers)).toBe(404);
    }
    expect((await chart(doctorB, patient)).status).toBe(200);
  });

  it('does not disturb what the other hospital is writing at the same moment', async () => {
    for (let round = 0; round < 3; round += 1) {
      const patient = await sharedPatient();
      const [removal, change] = await Promise.all([
        remove(doctorA, `/patients/${patient.publicId}`),
        patch(doctorB, `/patients/${patient.publicId}`, { riskLevel: 'critical' }),
      ]);
      expect([removal.status, change.status]).toEqual([204, 200]);
      expect((await chart(doctorA, patient)).status).toBe(404);
      expect(await view(doctorB, patient)).toMatchObject({ riskLevel: 'critical', status: 'active' });
    }
  });

  it('lets both hospitals remove at once, each its own', async () => {
    const patient = await sharedPatient();
    const answers = await Promise.all([
      remove(doctorA, `/patients/${patient.publicId}`),
      remove(doctorB, `/patients/${patient.publicId}`),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([204, 204]);
    expect((await chart(doctorA, patient)).status).toBe(404);
    expect((await chart(doctorB, patient)).status).toBe(404);
  });
});

describe('risk level and status belong to one hospital', () => {
  it('keeps what each hospital decides away from the other, on every read', async () => {
    const patient = await sharedPatient();
    const before = await view(doctorB, patient);
    const version = (await chart(doctorB, patient)).headers['etag'] as string;

    const changed = await patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'critical', status: 'follow-up' });
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(dataOf<PatientView>(changed)).toMatchObject({ riskLevel: 'critical', status: 'follow-up' });

    expect(await view(doctorA, patient)).toMatchObject({ riskLevel: 'critical', status: 'follow-up' });
    expect(await view(colleagueA, patient)).toMatchObject({ riskLevel: 'critical', status: 'follow-up' });
    expect(await view(doctorB, patient)).toEqual(before);
    expect((await get(doctorB, `/patients/${patient.publicId}/profile`)).text).not.toContain('"critical"');
    // The audit trail says whose decision it was.
    expect(
      await harness.prisma.auditEvent.findMany({
        where: { eventType: 'patient.update', target: { contains: patient.publicId } },
        select: { hospitalId: true },
      }),
    ).toEqual([{ hospitalId: A }]);
    // Filters are reads too: an answer to "is this patient critical" is A's grading.
    for (const filter of [{ riskLevel: 'critical' }, { status: 'follow-up' }]) {
      expect(await found(doctorA, patient, filter)).toBe(true);
      expect(await found(doctorB, patient, filter)).toBe(false);
      expect((await get(doctorB, '/patients/export', { q: patient.name, ...filter })).text).not.toContain(patient.name);
    }
    expect(await found(doctorB, patient, { status: before.status, riskLevel: before.riskLevel })).toBe(true);

    // Not even as "somebody changed this": B's version of the chart still holds.
    expect((await chart(doctorB, patient)).headers['etag']).toBe(version);
    const mine = await patch(doctorB, `/patients/${patient.publicId}`, { riskLevel: 'medium' }, { 'If-Match': version });
    expect(mine.status, JSON.stringify(mine.body)).toBe(200);
    expect(await view(doctorB, patient)).toMatchObject({ riskLevel: 'medium', status: before.status });
    expect(await view(doctorA, patient)).toMatchObject({ riskLevel: 'critical', status: 'follow-up' });
  });

  it('does not show what the other hospital has booked', async () => {
    const patient = await sharedPatient();
    const { id: visitTypeId } = await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } });
    const book = async (doctor: Doctor, startsAt: string): Promise<void> => {
      const employment = await employmentOf(doctor);
      const record = await harness.prisma.hospitalMedicalRecord.findFirstOrThrow({
        where: { patientId: patient.id, hospitalId: employment.hospitalId },
        select: { id: true },
      });
      await harness.prisma.appointment.create({
        data: {
          publicId: `APT-${randomUUID().slice(0, 12)}`,
          patientId: patient.id,
          doctorId: doctor.doctorId,
          visitTypeId,
          startsAt: new Date(startsAt),
          durationMin: 30,
          status: 'CONFIRMED',
          reason: 'Isolation',
          hospitalId: employment.hospitalId,
          hospitalMedicalRecordId: record.id,
          doctorEmploymentId: employment.id,
        },
      });
    };
    await book(doctorB, '2035-05-05T09:00:00Z');
    const roads = [`/patients/${patient.publicId}`, `/patients/${patient.publicId}/profile`, `/patients?q=${encodeURIComponent(patient.name)}`, `/patients/export?q=${encodeURIComponent(patient.name)}`];
    for (const road of roads) {
      expect((await get(doctorB, road)).text, road).toContain('2035-05-05');
      expect((await get(doctorA, road)).text, road).not.toContain('2035-05-05');
    }
    await book(doctorA, '2035-06-06T09:00:00Z');
    for (const road of roads) expect((await get(doctorA, road)).text, road).toContain('2035-06-06');
  });

  it('still refuses a stale version within the hospital', async () => {
    const patient = await sharedPatient();
    const version = (await chart(doctorA, patient)).headers['etag'] as string;
    expect((await patch(colleagueA, `/patients/${patient.publicId}`, { riskLevel: 'high' })).status).toBe(200);
    const stale = await patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'low' }, { 'If-Match': version });
    expect(stale.status).toBe(412);
    expect(await view(doctorA, patient)).toMatchObject({ riskLevel: 'high' });
  });

  it('keeps both when the two hospitals decide at the same moment', async () => {
    const patient = await sharedPatient();
    for (const [atA, atB] of [['critical', 'low'], ['low', 'high'], ['medium', 'critical']] as const) {
      const answers = await Promise.all([
        patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: atA }),
        patch(doctorB, `/patients/${patient.publicId}`, { riskLevel: atB }),
      ]);
      expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
      expect((await view(doctorA, patient)).riskLevel).toBe(atA);
      expect((await view(doctorB, patient)).riskLevel).toBe(atB);
    }
  });

  it('starts a new hospital with its own defaults, not with what another decided', async () => {
    const patient = await patientOf(doctorA);
    expect((await patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'critical', status: 'follow-up' })).status).toBe(200);
    await alsoTreatedBy(patient, doctorB);
    expect(await view(doctorA, patient)).toMatchObject({ riskLevel: 'critical', status: 'follow-up' });
    expect(await view(doctorB, patient)).toMatchObject({ riskLevel: 'not-assessed', status: 'active' });
  });

  it('answers 404 to a hospital the patient has never been at, whatever hospital the request names', async () => {
    const patient = await patientOf(doctorB);
    for (const headers of [{}, { 'X-Hospital-Id': B }]) {
      expect((await patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'critical' }, headers)).status).toBe(404);
    }
    const named = await patch(doctorA, `/patients/${patient.publicId}`, { riskLevel: 'critical', hospitalId: B });
    expect([404, 422]).toContain(named.status);
    expect((await get(doctorA, `/patients/${patient.publicId}`).set('X-Hospital-Id', B)).status).toBe(404);
    expect(await view(doctorB, patient)).toMatchObject({ riskLevel: 'not-assessed' });
  });

  it('still shares what is about the person: a corrected phone number is seen at both', async () => {
    const patient = await sharedPatient();
    expect((await patch(doctorA, `/patients/${patient.publicId}`, { phone: '+20 122 000 1111' })).status).toBe(200);
    expect(await view(doctorB, patient)).toMatchObject({ phone: '+20 122 000 1111' });
  });
});

describe('chronic conditions belong to one hospital', () => {
  const conditionsOf = async (session: Session, patient: TestPatient) =>
    (await read<{ chronicConditions: string[] }>(get(session, `/patients/${patient.publicId}/profile`))).chronicConditions;

  /** There is no route that adds a condition after registration, so B's is written to B's record. */
  async function recordAtB(patient: TestPatient, name: string): Promise<void> {
    const { id: conditionId } = await harness.prisma.chronicCondition.findFirstOrThrow({ where: { name }, select: { id: true } });
    const record = await harness.prisma.hospitalMedicalRecord.findFirstOrThrow({
      where: { patientId: patient.id, hospitalId: B },
      select: { id: true },
    });
    await harness.prisma.hospitalMedicalRecordCondition.create({
      data: { patientId: patient.id, hospitalId: B, hospitalMedicalRecordId: record.id, conditionId, recordedBy: doctorB.userId },
    });
  }

  it('shows each hospital the ones it recorded, in the chart, the list, the filter and the export', async () => {
    const patient = await sharedPatient({ chronicConditions: ['COPD'] });
    await recordAtB(patient, 'Epilepsy');

    expect(await conditionsOf(doctorA, patient)).toEqual(['COPD']);
    expect(await conditionsOf(colleagueA, patient)).toEqual(['COPD']);
    expect(await conditionsOf(doctorB, patient)).toEqual(['Epilepsy']);
    for (const [doctor, own, others] of [
      [doctorA, 'COPD', 'Epilepsy'],
      [doctorB, 'Epilepsy', 'COPD'],
    ] as const) {
      expect(await found(doctor, patient, { condition: own })).toBe(true);
      expect(await found(doctor, patient, { condition: others })).toBe(false);
      expect((await get(doctor, '/patients/export', { q: patient.name, condition: others })).text).not.toContain(patient.name);
    }
  });

  it('keeps the other hospital’s when one hospital removes the patient', async () => {
    const patient = await sharedPatient({ chronicConditions: ['COPD'] });
    await recordAtB(patient, 'Epilepsy');
    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(204);
    expect(await conditionsOf(doctorB, patient)).toEqual(['Epilepsy']);
    expect((await get(doctorA, `/patients/${patient.publicId}/profile`)).status).toBe(404);
  });
});

describe('emergency contacts belong to one hospital', () => {
  interface Contact {
    readonly id: string;
    readonly name: string;
    readonly phone: string;
    readonly isPrimary: boolean;
  }
  const contactsPath = (patient: TestPatient) => `/patients/${patient.publicId}/emergency-contacts`;
  const add = (session: Session, patient: TestPatient, name: string, isPrimary = true) =>
    read<Contact>(post(session, contactsPath(patient), { name, relationship: 'sister', phone: '+20 100 555 0101', isPrimary }));
  /** What the session sees, on the tab, on a page of it and in the chart: always the same. */
  async function contactsOf(session: Session, patient: TestPatient): Promise<string[]> {
    const shown = (rows: readonly Contact[]) => rows.map((row) => `${row.name}${row.isPrimary ? '*' : ''}`).sort();
    const tab = shown(await read<Contact[]>(get(session, contactsPath(patient))));
    const page = await read<{ items: Contact[]; totalItems: number }>(get(session, contactsPath(patient), { page: '1', pageSize: '50' }));
    const bundle = await read<{ emergencyContacts: Contact[] }>(get(session, `/patients/${patient.publicId}/profile`));
    expect(shown(page.items)).toEqual(tab);
    expect(page.totalItems).toBe(tab.length);
    expect(shown(bundle.emergencyContacts)).toEqual(tab);
    return tab;
  }

  it('shows each hospital its own, and each has its own primary contact', async () => {
    const patient = await sharedPatient();
    await add(doctorA, patient, 'Aya');
    await add(doctorB, patient, 'Basma'); // neither refused nor taking the place of A's
    expect(await contactsOf(doctorA, patient)).toEqual(['Aya*']);
    expect(await contactsOf(colleagueA, patient)).toEqual(['Aya*']);
    expect(await contactsOf(doctorB, patient)).toEqual(['Basma*']);

    // Within the hospital a new primary still replaces the old one.
    await add(colleagueA, patient, 'Amal');
    expect(await contactsOf(doctorA, patient)).toEqual(['Amal*', 'Aya']);
    expect(await contactsOf(doctorB, patient)).toEqual(['Basma*']);
    // The patient's own list is untouched by whose they are.
    expect(await harness.prisma.patientEmergencyContact.count({ where: { patientId: patient.id } })).toBe(3);
  });

  it('takes a new primary contact after the old one is removed, or makes another one primary (#574)', async () => {
    const patient = await sharedPatient();
    const [first] = [await add(doctorA, patient, 'Aya'), await add(doctorB, patient, 'Basma')];
    expect((await remove(doctorA, `${contactsPath(patient)}/${first.id}`)).status).toBe(204);
    const second = await add(doctorA, patient, 'Amal');
    expect(await contactsOf(doctorA, patient)).toEqual(['Amal*']);

    const third = await add(doctorA, patient, 'Azza', false);
    expect((await remove(doctorA, `${contactsPath(patient)}/${second.id}`)).status).toBe(204);
    expect((await patch(colleagueA, `${contactsPath(patient)}/${third.id}`, { isPrimary: true })).status).toBe(200);
    expect(await contactsOf(doctorA, patient)).toEqual(['Azza*']);
    expect(await contactsOf(doctorB, patient)).toEqual(['Basma*']);
    // The removed ones keep what they were.
    const kept = await harness.prisma.patientEmergencyContact.findMany({ where: { id: { in: [first.id, second.id] } } });
    expect(kept.map((row) => [row.isPrimary, row.deletedAt !== null])).toEqual([[true, true], [true, true]]);
  });

  it('has one primary contact when several are named at the same moment, at each hospital', async () => {
    const patient = await sharedPatient();
    const ordinary = await add(doctorA, patient, 'Ordinary', false);
    await add(doctorB, patient, 'Basma');
    const names = ['Aya', 'Amal', 'Azza', 'Asma', 'Abla'];
    const answers = await Promise.all([
      ...names.map((name, i) =>
        post(i % 2 === 0 ? doctorA : colleagueA, contactsPath(patient), { name, relationship: 'sister', phone: '+20 100 555 0101', isPrimary: true })),
      patch(doctorA, `${contactsPath(patient)}/${ordinary.id}`, { isPrimary: true }),
    ]);
    expect(answers.map((answer) => answer.status)).toEqual([201, 201, 201, 201, 201, 200]);
    const shown = await contactsOf(doctorA, patient);
    expect(shown).toHaveLength(names.length + 1);
    expect(shown.filter((name) => name.endsWith('*'))).toHaveLength(1);
    expect(await contactsOf(doctorB, patient)).toEqual(['Basma*']);
  });

  it('answers 404 to the other hospital that edits or removes one by its id, and changes nothing', async () => {
    const patient = await sharedPatient();
    const [ofA, ofB] = [await add(doctorA, patient, 'Aya'), await add(doctorB, patient, 'Basma')];
    const rowOf = (id: string) => harness.prisma.patientEmergencyContact.findUniqueOrThrow({ where: { id } });
    const [before, own] = [await rowOf(ofA.id), await rowOf(ofB.id)];
    expect((await patch(doctorB, `${contactsPath(patient)}/${ofA.id}`, { phone: '+20 100 555 0999' })).status).toBe(404);
    expect((await patch(doctorB, `${contactsPath(patient)}/${ofA.id}`, { isPrimary: true })).status).toBe(404);
    expect((await remove(doctorB, `${contactsPath(patient)}/${ofA.id}`)).status).toBe(404);
    expect(await rowOf(ofA.id)).toEqual(before);
    expect(await rowOf(ofB.id)).toEqual(own); // a refused edit takes nobody's primary place

    // Its own hospital still does both.
    expect((await patch(colleagueA, `${contactsPath(patient)}/${ofA.id}`, { phone: '+20 100 555 0999' })).status).toBe(200);
    expect((await remove(doctorA, `${contactsPath(patient)}/${ofA.id}`)).status).toBe(204);
    expect(await contactsOf(doctorA, patient)).toEqual([]);
    expect(await contactsOf(doctorB, patient)).toEqual(['Basma*']);
  });

  it('shows no hospital a contact from before whose hospital is not known', async () => {
    const patient = await sharedPatient();
    const old = await harness.prisma.patientEmergencyContact.create({
      data: { patientId: patient.id, name: 'Old', relationship: 'aunt', phone: '+20 100 555 0102' },
    });
    for (const doctor of [doctorA, doctorB]) {
      expect(await contactsOf(doctor, patient)).toEqual([]);
      expect((await patch(doctor, `${contactsPath(patient)}/${old.id}`, { phone: '1234567' })).status).toBe(404);
      expect((await remove(doctor, `${contactsPath(patient)}/${old.id}`)).status).toBe(404);
    }
  });

  it('keeps the other hospital’s when one hospital removes the patient', async () => {
    const patient = await sharedPatient();
    await add(doctorA, patient, 'Aya');
    await add(doctorB, patient, 'Basma');
    expect((await remove(doctorA, `/patients/${patient.publicId}`)).status).toBe(204);
    expect((await get(doctorA, contactsPath(patient))).status).toBe(404);
    expect(await contactsOf(doctorB, patient)).toEqual(['Basma*']);
  });

  it('answers 404 to a hospital the patient has never been at', async () => {
    const patient = await patientOf(doctorA);
    const contact = await add(doctorA, patient, 'Aya');
    expect((await get(doctorB, contactsPath(patient))).status).toBe(404);
    expect((await post(doctorB, contactsPath(patient), { name: 'x', relationship: 'x', phone: '+20 100 555 0101' })).status).toBe(404);
    expect((await patch(doctorB, `${contactsPath(patient)}/${contact.id}`, { phone: '+20 100 555 0999' })).status).toBe(404);
    expect((await remove(doctorB, `${contactsPath(patient)}/${contact.id}`)).status).toBe(404);
  });
});

describe('a hospital’s conversations belong to whoever works there now', () => {
  interface Setting {
    readonly thread: string;
    /** The same colleagues, in a conversation tagged with a patient. */
    readonly about: string;
    readonly care: string | null;
    readonly attachment: string;
    readonly file: string;
    readonly own: string;
    readonly messageId: string;
    readonly text: string;
  }

  async function upload(session: Session, kind = 'message_attachment'): Promise<string> {
    const response = await request(harness.server)
      .post(`${API}/files`)
      .set(as(session))
      .field('kind', kind)
      .attach('file', PDF, { filename: `${FILE_PREFIX}${randomUUID()}.pdf`, contentType: 'application/pdf' });
    expect(response.status, JSON.stringify(response.body)).toBe(201);
    const { id } = dataOf<{ id: string }>(response);
    await harness.prisma.file.update({ where: { id }, data: { scannedAt: new Date(), scanResult: 'clean' } });
    return id;
  }

  /** What `leaver` took part in at A: colleagues talking about a patient, files both ways, and a patient’s thread. */
  async function atWork(leaver: Session & { readonly doctorId?: string }): Promise<Setting> {
    const text = `discussion ${randomUUID().slice(0, 8)}`;
    const patient = await patientOf(doctorA);
    const { id: thread } = await read<{ id: string }>(
      post(doctorA, '/conversations', {
        participantIds: [leaver.userId, colleagueA.userId],
        topic: `topic ${text}`,
      }),
    );
    const { id: about } = await read<{ id: string }>(
      post(doctorA, '/conversations', {
        participantIds: [leaver.userId, colleagueA.userId],
        topic: `about ${text}`,
        patientId: patient.id,
      }),
    );
    await read(post(doctorA, `/conversations/${about}/messages`, { body: `${text} about the patient` }));
    const file = await upload(doctorA);
    const sent = await read<{ attachments: { id: string }[] }>(
      post(doctorA, `/conversations/${thread}/messages`, { body: `${text} from A`, attachmentIds: [file] }),
    );
    const own = await upload(leaver);
    const mine = await read<{ id: string }>(
      post(leaver, `/conversations/${thread}/messages`, { body: `${text} reply`, attachmentIds: [own] }),
    );
    await read(post(doctorA, `/conversations/${thread}/messages`, { body: `${text} unread` }));

    let care: string | null = null;
    if (leaver.doctorId !== undefined) {
      const account = await signIn(await register(`pat-${text.slice(-8)}`, true));
      await harness.prisma.patient.update({ where: { id: patient.id }, data: { userId: account.userId } });
      await alsoTreatedBy(patient, leaver as Doctor);
      care = (
        await read<{ id: string }>(
          post(leaver, `/patients/${patient.publicId}/conversations`, { topic: `care ${text}`, body: `${text} care` }),
        )
      ).id;
    }
    return { thread, about, care, attachment: sent.attachments[0]!.id, file, own, messageId: mine.id, text };
  }

  /** The allowed half: before leaving, every one of these roads is open. */
  async function reachesAll(session: Session, at: Setting, aboutPatient = true): Promise<void> {
    expect((await get(session, '/conversations', { pageSize: '100' })).text).toContain(at.text);
    expect((await get(session, `/conversations/${at.thread}/messages`)).text).toContain(`${at.text} from A`);
    const about = await get(session, `/conversations/${at.about}/messages`);
    if (aboutPatient) expect(about.text).toContain(`${at.text} about the patient`);
    else expect(about.status).toBe(404);
    expect((await get(session, '/messages/search', { q: at.text })).text).toContain(`${at.text} from A`);
    expect((await get(session, `/attachments/${at.attachment}/download`)).status).toBe(200);
    expect((await get(session, `/files/${at.file}`)).status).toBe(200);
    expect((await get(session, `/files/${at.own}/download`)).status).toBe(200);
    expect((await get(session, '/admin/conversations', { pageSize: '100' })).text).toContain(at.thread);
  }

  async function reachesNothing(session: Session, at: Setting): Promise<void> {
    const refused = [403, 404];
    for (const folder of ['inbox', 'archived', 'starred', 'unread']) {
      const listed = await get(session, '/conversations', { folder, pageSize: '100' });
      expect(listed.text, `folder ${folder}`).not.toContain(at.text);
      expect(listed.text, `folder ${folder}`).not.toContain(at.thread);
    }
    expect((await get(session, '/conversations', { q: at.text })).text).not.toContain(at.thread);
    expect((await get(session, '/messages/search', { q: at.text })).text).not.toContain(at.text);
    expect((await get(session, '/search', { q: at.text })).text).not.toContain(at.thread);
    // The overview of a hospital's conversations is of the hospital where one works now.
    const overview = (await get(session, '/admin/conversations', { pageSize: '100' })).text;
    for (const part of [at.text, at.thread, at.about]) expect(overview).not.toContain(part);
    for (const thread of [at.thread, at.about, at.care].filter((id) => id !== null)) {
      const read_ = await get(session, `/conversations/${thread}/messages`);
      expect(refused).toContain(read_.status);
      expect(read_.text).not.toContain(at.text);
      // Naming the old hospital changes nothing.
      const named = await get(session, `/conversations/${thread}/messages`, { hospitalId: A }).set('X-Hospital-Id', A);
      expect([...refused, 422]).toContain(named.status);
      expect(refused).toContain((await post(session, `/conversations/${thread}/messages`, { body: 'still here' })).status);
      expect(refused).toContain((await post(session, `/conversations/${thread}/read`, { messageId: at.messageId })).status);
      expect(refused).toContain((await patch(session, `/conversations/${thread}`, { pinned: true })).status);
      expect(refused).toContain(
        (await patch(session, `/conversations/${thread}/messages/${at.messageId}`, { body: 'rewritten' })).status,
      );
      expect(refused).toContain((await remove(session, `/conversations/${thread}/messages/${at.messageId}`)).status);
    }
    expect(refused).toContain((await get(session, `/attachments/${at.attachment}/download`)).status);
    // Both files: the one received, and the one this person sent.
    for (const file of [at.file, at.own]) {
      expect(refused).toContain((await get(session, `/files/${file}`)).status);
      expect(refused).toContain((await get(session, `/files/${file}/download`)).status);
      expect(refused).toContain((await remove(session, `/files/${file}`)).status);
    }
    const badge = await get(session, '/notifications/badge-counts');
    if (badge.status === 200) expect(dataOf<{ messages: number }>(badge).messages).toBe(0);
    expect((await get(session, '/notifications', { pageSize: '100' })).text).not.toContain(at.text);
    expect((await get(session, '/dashboard/doctor/action-queue')).text).not.toContain(at.thread);

    // Nothing of the attempts was kept, and the colleagues still have all of it.
    const kept = await get(colleagueA, `/conversations/${at.thread}/messages`);
    expect(kept.status).toBe(200);
    for (const part of [`${at.text} from A`, `${at.text} reply`, `${at.text} unread`]) expect(kept.text).toContain(part);
    expect(kept.text).not.toContain('still here');
    expect(kept.text).not.toContain('rewritten');
    expect((await get(colleagueA, `/files/${at.own}/download`)).status).toBe(200);
  }

  /** Nobody who works nowhere signs in, and the session from before is over at once. */
  async function shutOut(leaver: Session, at: Setting): Promise<void> {
    for (const path of ['/conversations', `/conversations/${at.thread}/messages`, `/files/${at.own}`, `/attachments/${at.attachment}/download`]) {
      expect((await get(leaver, path)).status, path).toBe(401);
    }
    const again = await request(harness.server)
      .post(`${API}/auth/login`)
      .send({ email: leaver.email, password: PASSWORD, rememberMe: false });
    expect(again.status).toBe(403);
    expect(JSON.stringify(again.body)).not.toContain('accessToken');
  }

  it('a doctor transferred to another hospital keeps nothing of the first, and works at the second', async () => {
    const leaver = await doctorAt('transferred', A);
    const at = await atWork(leaver);
    await reachesAll(leaver, at);
    // A request that is repeated with its key gets its first answer again …
    const key = randomUUID();
    const said = (session: Session) =>
      request(harness.server)
        .post(`${API}/conversations/${at.thread}/messages`)
        .set(as(session))
        .set('Idempotency-Key', key)
        .send({ body: `${at.text} once` });
    await read(said(leaver));
    expect((await said(leaver)).text).toContain(`${at.text} once`);
    expect((await read<{ messages: number }>(get(leaver, '/notifications/badge-counts'))).messages).toBe(3);

    await read(post(platform, `/doctors/${leaver.doctorId}/transfer`, { toHospitalId: B, reason: 'Moves to hospital B' }));

    // The session from before is over at once, on every one of these roads.
    for (const path of ['/conversations', `/conversations/${at.thread}/messages`, `/files/${at.own}`, `/messages/search?q=${at.text.slice(-8)}`]) {
      expect((await get(leaver, path)).status, path).toBe(401);
    }
    const now = await signIn(leaver.email);
    await reachesNothing(now, at);
    // … but not after leaving, and it is not said a second time.
    // (The key is bound to the hospital of the tenant context, which every
    // deployment has and the owner-run tests have not.)
    const again = await said(now);
    if ((process.env['E2E_RUNTIME_DATABASE_URL'] ?? '') !== '') {
      expect(again.status).toBe(422);
      expect(again.text).not.toContain(at.text);
    }
    expect(await harness.prisma.message.count({ where: { conversationId: at.thread, body: `${at.text} once` } })).toBe(1);
    // What is said at A afterwards does not reach them either: not in the
    // application, and nothing is queued or stored to be sent to them.
    const sentTo = () => harness.prisma.notification.count({ where: { recipientId: leaver.userId } });
    const before = await sentTo();
    await read(post(doctorA, `/conversations/${at.thread}/messages`, { body: `${at.text} after` }));
    await harness.app.get(NotificationDispatchService).drain();
    expect(await sentTo()).toBe(before);
    expect(
      await harness.prisma.$queryRaw`SELECT id FROM domain_events WHERE payload::text LIKE ${`%${at.thread}%`} OR payload::text LIKE ${`%${at.text}%`}`,
    ).toEqual([]);
    expect((await read<{ messages: number }>(get(now, '/notifications/badge-counts'))).messages).toBe(0);
    await reachesNothing(now, at);

    // Hospital B is open to them, and closed to A.
    const { id: fresh } = await read<{ id: string }>(
      post(doctorB, '/conversations', { participantIds: [leaver.userId], topic: 'Welcome to B' }),
    );
    await read(post(doctorB, `/conversations/${fresh}/messages`, { body: 'Hello from B' }));
    expect((await get(now, `/conversations/${fresh}/messages`)).text).toContain('Hello from B');
    await read(post(now, `/conversations/${fresh}/messages`, { body: 'Glad to be here' }));
    expect((await read<{ messages: number }>(get(now, '/notifications/badge-counts'))).messages).toBeGreaterThanOrEqual(0);
    expect((await get(doctorA, `/conversations/${fresh}/messages`)).status).toBe(404);
    expect((await post(doctorA, '/conversations', { participantIds: [leaver.userId] })).status).toBeGreaterThanOrEqual(400);
    // A file already sent at A cannot be sent on at B.
    for (const file of [at.own, at.file]) {
      const carried = await post(now, `/conversations/${fresh}/messages`, { body: 'see attached', attachmentIds: [file] });
      expect(carried.status).toBe(422);
    }
  });

  it('a doctor who moved leaves the clinical files behind that they uploaded', async () => {
    const leaver = await doctorAt('left-files', A);
    const patient = await patientOf(leaver);
    const record = await read<{ id: string }>(
      post(leaver, '/medical-records', {
        patientId: patient.publicId,
        visitDate: new Date().toISOString(),
        visitType: 'Consultation',
        chiefComplaint: 'Isolation',
        historyOfPresentIllness: 'Isolation',
        physicalExamination: 'Isolation',
      }),
    );
    const file = await upload(leaver, 'record_attachment');
    await read(post(leaver, `/medical-records/${record.id}/attachments`, { fileId: file, kind: 'referral' }));
    const roads = [`/files/${file}`, `/files/${file}/download`];
    for (const road of roads) expect((await get(leaver, road)).status, road).toBe(200);

    await read(post(platform, `/doctors/${leaver.doctorId}/transfer`, { toHospitalId: B, reason: 'Moves to hospital B' }));
    const now = await signIn(leaver.email);
    for (const road of roads) expect((await get(now, road)).status, road).toBe(404);
    expect((await remove(now, `/files/${file}`)).status).toBe(404);
    expect((await get(colleagueA, `/files/${file}`)).status).toBe(200);
    // What they upload at the new hospital is theirs there.
    expect((await get(now, `/files/${await upload(now, 'record_attachment')}`)).status).toBe(200);
  });

  it('a doctor whose employment ended keeps nothing, and has it again on return', async () => {
    const leaver = await doctorAt('ended', A);
    const at = await atWork(leaver);
    await reachesAll(leaver, at);
    const employment = await employmentOf(leaver);
    await read(post(platform, `/hospitals/${A}/doctor-employments/${employment.id}/end`, { reason: 'Contract ended' }));

    await shutOut(leaver, at);

    // Current membership decides: employed at A again, the thread is theirs again.
    await read(post(platform, `/hospitals/${A}/doctor-employments`, { doctorId: leaver.doctorId, reason: 'Works at hospital A again' }));
    // The one about a patient only with the patient: that care ended with the employment.
    const back = { ...leaver, ...(await signIn(leaver.email)) };
    await reachesAll(back, at, false);
    const { patientId } = await harness.prisma.conversation.findUniqueOrThrow({ where: { id: at.about }, select: { patientId: true } });
    await alsoTreatedBy({ id: patientId!, publicId: '', name: '' }, back);
    await reachesAll(back, at);
  });

  it('other staff whose affiliation ended keep nothing', async () => {
    const leaver = await staffAt('reception-leaves', 'reception', A);
    const at = await atWork(leaver);
    await reachesAll(leaver, at);
    const affiliation = await harness.prisma.hospitalStaffAffiliation.findFirstOrThrow({
      where: { hospitalId: A, endedAt: null, staff: { is: { userId: leaver.userId } } },
      select: { id: true },
    });
    await read(post(platform, `/hospitals/${A}/staff-affiliations/${affiliation.id}/end`, { reason: 'Left the hospital' }));

    await shutOut(leaver, at);
  });

  it('a hospital administrator whose role was taken back cannot open the files any more', async () => {
    // An administrator has no messaging routes; a file sent in a conversation they are in is on `/files`.
    const leaver = await seedAdminToken(harness, 'admin-leaves', { hospitalId: A });
    const { id: thread } = await read<{ id: string }>(
      post(doctorA, '/conversations', { participantIds: [leaver.userId], topic: 'With the administrator' }),
    );
    const file = await upload(doctorA);
    await read(post(doctorA, `/conversations/${thread}/messages`, { body: 'see attached', attachmentIds: [file] }));
    expect((await get(leaver, `/files/${file}`)).status).toBe(200);
    await harness.prisma.hospitalRoleAssignment.updateMany({
      where: { userId: leaver.userId, hospitalId: A, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    expect([403, 404]).toContain((await get(leaver, `/files/${file}`)).status);
    expect([403, 404]).toContain((await get(leaver, `/files/${file}/download`)).status);
    expect((await get(doctorA, `/files/${file}`)).status).toBe(200);
  });

  it('a session that outlives the affiliation gets nothing from it', async () => {
    const leaver = await staffAt('old-nurse', 'reception', A);
    const at = await atWork(leaver);
    await reachesAll(leaver, at);
    await harness.prisma.hospitalStaffAffiliation.updateMany({
      where: { hospitalId: A, endedAt: null, staff: { is: { userId: leaver.userId } } },
      data: { endedAt: new Date() },
    });
    await reachesNothing(leaver, at);
  });

  it('a session that outlives the employment gets nothing from it', async () => {
    const leaver = await doctorAt('old-session', A);
    const at = await atWork(leaver);
    await reachesAll(leaver, at);
    // The rows alone, as if no session had been ended and no cache dropped.
    const employment = await employmentOf(leaver);
    await harness.prisma.doctorEmployment.update({ where: { id: employment.id }, data: { endedAt: new Date() } });
    await reachesNothing(leaver, at);
  });

  it('nobody at the other hospital reads, joins or searches it', async () => {
    const at = await atWork(colleagueA);
    await reachesAll(colleagueA, at);
    expect((await get(doctorB, `/conversations/${at.thread}/messages`)).status).toBe(404);
    expect((await get(doctorB, '/messages/search', { q: at.text })).text).not.toContain(at.text);
    expect((await get(doctorB, '/admin/conversations', { pageSize: '100' })).text).not.toContain(at.thread);
    expect((await get(doctorB, `/attachments/${at.attachment}/download`)).status).toBe(404);
    expect((await get(doctorB, `/files/${at.file}`)).status).toBe(404);
    expect((await post(doctorB, `/conversations/${at.thread}/messages`, { body: 'still here' })).status).toBe(404);
  });
});
