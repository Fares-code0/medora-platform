import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { AppointmentStatus } from '../src/generated/prisma/enums';
import {
  AppointmentRepository,
  CrossHospitalReassignment,
} from '../src/modules/appointments/repositories/appointment.repository';
import { runAsSystem } from '../src/shared/database';

import {
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { FUTURE_MONDAY } from './support/future-dates';
import { as, cleanupAdmins, PASSWORD, seedAdminToken, seedPatientToken } from './support/hospital-admin-fixture';

/**
 * Who an appointment may be reassigned to (#309 — API §5.10).
 *
 * Reception and Hospital Admins hold `appointments.reassign`, and the only
 * doctor list was the Platform Admin's. The list must be the hospital's own
 * and must not offer a doctor `reassign` would refuse, so the suite ends by
 * reassigning to every doctor it was given.
 */
let harness: AuthHarness;

const API = '/api/v1';
const BOOK = `${API}/admin/appointments`;
/** The suite's own specialty, so other suites' doctors never match. */
const SPECIALTY = 'Reassignment Candidates';
const MISSING = 'APT-999999999';

interface Candidate {
  doctorId: string;
  displayName: string;
  department: { id: string; name: string } | null;
  availability: string;
}
interface Page {
  items: Candidate[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}
interface Doctor {
  email: string;
  id: string;
  token: string;
}

const doctors: Record<string, Doctor> = {};
const tokens: Record<string, string> = {};
let hospitalA = '';
let hospitalB = '';
let chart = '';
let chartElsewhere = '';
let reference = '';
let elsewhere = '';
let day = 0;

let statements = 0;
const originalQuery = pg.Client.prototype.query;

const path = (id: string): string => `${BOOK}/${id}/reassignment-candidates`;
const read = (token: string, id = reference, query = '') =>
  request(harness.server).get(`${path(id)}${query}`).set(as(token));
const names = (page: Page): string[] => page.items.map((item) => nameOf(item.doctorId)).sort();
const nameOf = (id: string): string =>
  Object.entries(doctors).find(([, doctor]) => doctor.id === id)?.[0] ?? `unknown:${id}`;

async function signIn(email: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(response).accessToken;
}

async function seedDoctor(name: string, hospitalId = hospitalA, specialty = SPECIALTY): Promise<void> {
  const email = testEmail(`cand-${name}`);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await harness.prisma.doctor.update({
    where: { id: doctorId },
    data: { specialty, fullName: `Dr Candidate ${name}` },
  });
  doctors[name] = { email, id: doctorId, token: await signIn(email) };
}

async function openWeek(name: string): Promise<void> {
  const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  await request(harness.server)
    .put(`${API}/me/availability`)
    .set(as(doctors[name]!.token))
    .send({
      week: days.map((weekday) => ({
        weekday,
        open: true,
        windows: [{ start: '09:00', end: '17:00' }],
        breaks: [],
      })),
      defaultDurationMin: 30,
      bufferMin: 0,
    })
    .expect(200);
}

async function staffToken(role: 'reception' | 'laboratory' | 'pharmacy' | 'nurse'): Promise<string> {
  const email = testEmail(`cand-${role}`);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const row = await harness.prisma.role.findUniqueOrThrow({ where: { code: role } });
  const user = await harness.prisma.user.update({
    where: { email },
    data: { roleId: row.id },
    select: { id: true },
  });
  // Registration only offers doctor and patient; real staff have no practitioner profile.
  await harness.prisma.doctor.deleteMany({ where: { userId: user.id } });
  await makeClinicalStaff(harness.prisma, email, hospitalA);
  return signIn(email);
}

async function seedChart(token: string, fullName: string): Promise<string> {
  const response = await request(harness.server).post(`${API}/patients`).set(as(token)).send({
    fullName,
    dateOfBirth: '1988-04-12',
    gender: 'female',
    bloodType: 'A+',
    phone: '+20 100 777 4321',
    allergies: [],
    chronicConditions: [],
  });
  expect(response.status).toBe(201);
  return dataOf<{ id: string }>(response).id;
}

/** An appointment written directly, so any status can be staged. Each takes its own day. */
async function seedAppointment(
  name: string,
  patientPublicId: string,
  status: AppointmentStatus = 'SCHEDULED',
): Promise<string> {
  const { prisma } = harness;
  const patient = await prisma.patient.findUniqueOrThrow({
    where: { publicId: patientPublicId },
    select: { id: true },
  });
  const doctor = await prisma.doctor.findUniqueOrThrow({
    where: { id: doctors[name]!.id },
    select: { id: true, departmentId: true },
  });
  const visitType = await prisma.visitType.findUniqueOrThrow({
    where: { name: 'Consultation' },
    select: { id: true },
  });
  const [sequence] = await prisma.$queryRaw<{ value: bigint }[]>`
    SELECT nextval('appointment_reference_seq') AS value
  `;
  const publicId = `APT-${String(sequence?.value)}`;
  const startsAt = new Date(`${FUTURE_MONDAY}T10:00:00.000Z`);
  startsAt.setUTCDate(startsAt.getUTCDate() + day++);
  await prisma.appointment.create({
    data: {
      ...(await clinicalStampFor(prisma, doctor.id, patient.id)),
      publicId,
      patientId: patient.id,
      doctorId: doctor.id,
      departmentId: doctor.departmentId,
      visitTypeId: visitType.id,
      startsAt,
      durationMin: 30,
      status,
      ...(status === 'CANCELLED' ? { cancelledReason: 'Fixture' } : {}),
      reason: 'Candidate list fixture',
    },
  });
  return publicId;
}

beforeAll(async () => {
  harness = await createAuthHarness('reassignment-candidates');
  const { prisma } = harness;
  hospitalA = await fixtureHospital(prisma, 'cand_a');
  hospitalB = await fixtureHospital(prisma, 'cand_b');

  for (const name of ['current', 'open', 'second', 'vacation']) await seedDoctor(name);
  // One reason each, and nothing else wrong with them.
  for (const name of ['unverified', 'rejected', 'suspended', 'deleted', 'ended', 'inactive', 'locked', 'unconfirmed-email', 'deleted-account']) {
    await seedDoctor(name);
  }
  await seedDoctor('elsewhere', hospitalB);
  await seedDoctor('other-specialty', hospitalA, 'Another Specialty');

  const set = (name: string, data: Parameters<typeof prisma.doctor.update>[0]['data']) =>
    prisma.doctor.update({ where: { id: doctors[name]!.id }, data });
  await set('vacation', { practiceStatus: 'VACATION' });
  await set('unverified', { verificationStatus: 'PENDING' });
  await set('rejected', { verificationStatus: 'REJECTED' });
  await set('suspended', { practiceStatus: 'SUSPENDED' });
  await set('deleted', { deletedAt: new Date() });
  await prisma.doctorEmployment.updateMany({
    where: { doctorId: doctors['ended']!.id },
    data: { endedAt: new Date() },
  });
  await prisma.user.update({ where: { email: doctors['inactive']!.email }, data: { status: 'INACTIVE' } });
  await prisma.user.update({ where: { email: doctors['locked']!.email }, data: { status: 'LOCKED' } });
  await prisma.user.update({
    where: { email: doctors['unconfirmed-email']!.email },
    data: { emailVerifiedAt: null },
  });

  await prisma.user.update({
    where: { email: doctors['deleted-account']!.email },
    data: { deletedAt: new Date() },
  });

  chart = await seedChart(doctors['current']!.token, 'Layla Candidate Morsi');
  chartElsewhere = await seedChart(doctors['elsewhere']!.token, 'Hana Elsewhere Nour');
  reference = await seedAppointment('current', chart);
  elsewhere = await seedAppointment('elsewhere', chartElsewhere);

  for (const role of ['reception', 'laboratory', 'pharmacy', 'nurse'] as const) {
    tokens[role] = await staffToken(role);
  }
  tokens['doctor'] = doctors['current']!.token;
  tokens['patient'] = await seedPatientToken(harness, 'cand-patient');
  tokens['hospitalAdmin'] = (await seedAdminToken(harness, 'cand-hadmin', { hospitalId: hospitalA })).token;
  tokens['otherAdmin'] = (await seedAdminToken(harness, 'cand-badmin', { hospitalId: hospitalB })).token;
  tokens['platformAdmin'] = (await seedAdminToken(harness, 'cand-padmin', { platform: true })).token;

  pg.Client.prototype.query = function counted(this: pg.Client, ...args: unknown[]) {
    statements += 1;
    return (originalQuery as (...inner: unknown[]) => unknown).apply(this, args);
  } as typeof originalQuery;
}, 120_000);

afterAll(async () => {
  pg.Client.prototype.query = originalQuery;
  if (harness === undefined) return;

  const publicIds = [chart, chartElsewhere].filter((id) => id !== '');
  await harness.prisma.appointment.deleteMany({ where: { patient: { publicId: { in: publicIds } } } });
  const patients = await harness.prisma.patient.findMany({
    where: { publicId: { in: publicIds } },
    select: { id: true },
  });
  await purgeHospitalRecords(harness.prisma, patients.map((row) => row.id));
  await harness.prisma.patient.deleteMany({ where: { publicId: { in: publicIds } } });
  await harness.prisma.doctorEmployment.updateMany({
    where: { doctorId: { in: Object.values(doctors).map((doctor) => doctor.id) } },
    data: { hospitalDepartmentId: null },
  });
  await harness.prisma.hospitalDepartment.deleteMany({ where: { hospitalId: { in: [hospitalA, hospitalB] } } });
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('who may read it', () => {
  it('gives reception and the Hospital Admin the same list', async () => {
    const reception = await read(tokens['reception']!).expect(200);
    const admin = await read(tokens['hospitalAdmin']!).expect(200);

    expect(names(dataOf<Page>(reception))).toEqual(['open', 'second', 'vacation']);
    expect(dataOf<Page>(admin)).toEqual(dataOf<Page>(reception));
  });

  it.each(['doctor', 'laboratory', 'pharmacy', 'nurse', 'patient'])('refuses a %s', async (role) => {
    await read(tokens[role]!).expect(403);
  });

  it('refuses a Platform Admin, as the appointment book does', async () => {
    const list = await read(tokens['platformAdmin']!).expect(403);
    const book = await request(harness.server).get(BOOK).set(as(tokens['platformAdmin']!)).expect(403);

    expect(errorBody(list).code).toBe('hospital_scope_required');
    expect(errorBody(list).code).toBe(errorBody(book).code);
  });

  it('refuses an anonymous caller', async () => {
    await request(harness.server).get(path(reference)).expect(401);
  });
});

describe('whose appointment', () => {
  it('answers another hospital’s appointment exactly as an unknown one', async () => {
    // RLS alone would admit the other hospital's row under a controlled-access
    // grant, so the hospital is in the query; the owner-connection run of this
    // case, where RLS does not apply, is what proves that.
    const foreign = await read(tokens['reception']!, elsewhere).expect(404);
    const unknown = await read(tokens['reception']!, MISSING).expect(404);

    expect({ ...errorBody(foreign), instance: '', traceId: '', requestId: '' }).toEqual({
      ...errorBody(unknown),
      instance: '',
      traceId: '',
      requestId: '',
    });
    await read(tokens['otherAdmin']!).expect(404);
  });

  it('gives an empty list, not an error, when no doctor qualifies', async () => {
    const response = await read(tokens['otherAdmin']!, elsewhere).expect(200);

    expect(dataOf<Page>(response)).toEqual({ items: [], page: 1, pageSize: 20, totalItems: 0, totalPages: 0 });
  });

  it.each(['COMPLETED', 'CANCELLED', 'NO_SHOW'] as const)(
    'refuses a %s appointment with the code reassign gives',
    async (status) => {
      const finished = await seedAppointment('current', chart, status);

      const list = await read(tokens['reception']!, finished).expect(409);
      const move = await request(harness.server)
        .post(`${BOOK}/${finished}/reassign`)
        .set(as(tokens['reception']!))
        .send({ doctorId: doctors['open']!.id, reason: 'Finished already' })
        .expect(409);

      expect(errorBody(list).code).toBe('invalid_status_transition');
      expect(errorBody(move).code).toBe('invalid_status_transition');
    },
  );
});

describe('what a row carries', () => {
  it('is an id, a name, a department and a vacation flag, and nothing about the patient or the account', async () => {
    const response = await read(tokens['reception']!).expect(200);
    const body = JSON.stringify(response.body);

    for (const item of dataOf<Page>(response).items) {
      expect(Object.keys(item).sort()).toEqual(['availability', 'department', 'displayName', 'doctorId']);
    }
    expect(body).not.toMatch(/Layla|PT-|@|\+20|license|licence|userId|status/i);
  });

  it('says which doctors are on vacation, and follows a change', async () => {
    const availability = async (token: string) =>
      Object.fromEntries(
        dataOf<Page>(await read(token).expect(200)).items.map((item) => [nameOf(item.doctorId), item.availability]),
      );
    const before = { open: 'active', second: 'active', vacation: 'vacation' };
    expect(await availability(tokens['reception']!)).toEqual(before);
    expect(await availability(tokens['hospitalAdmin']!)).toEqual(before);

    const set = (practiceStatus: 'ACTIVE' | 'VACATION' | 'SUSPENDED') =>
      harness.prisma.doctor.update({ where: { id: doctors['second']!.id }, data: { practiceStatus } });
    try {
      await set('VACATION');
      expect(await availability(tokens['reception']!)).toEqual({ ...before, second: 'vacation' });
      // A suspended doctor is left out, never labelled.
      await set('SUSPENDED');
      expect(await availability(tokens['reception']!)).toEqual({ open: 'active', vacation: 'vacation' });
    } finally {
      await set('ACTIVE');
    }
  });

  it('names the hospital’s own department, and none once it is deleted', async () => {
    const { prisma } = harness;
    const department = await prisma.hospitalDepartment.create({
      data: { hospitalId: hospitalA, name: 'Candidate Department' },
      select: { id: true, name: true },
    });
    await prisma.doctorEmployment.updateMany({
      where: { doctorId: doctors['open']!.id, endedAt: null },
      data: { hospitalDepartmentId: department.id },
    });
    const departmentOf = async (name: string) =>
      dataOf<Page>(await read(tokens['reception']!).expect(200)).items.find(
        (item) => item.doctorId === doctors[name]!.id,
      )?.department;

    expect(await departmentOf('open')).toEqual(department);
    expect(await departmentOf('second')).toBeNull();

    await prisma.hospitalDepartment.update({ where: { id: department.id }, data: { deletedAt: new Date() } });
    expect(await departmentOf('open')).toBeNull();
  });

  it('pages without repeating or losing a doctor, equal names included', async () => {
    await harness.prisma.doctor.updateMany({
      where: { id: { in: [doctors['open']!.id, doctors['second']!.id] } },
      data: { fullName: 'Dr Candidate Same' },
    });
    const pages: Page[] = [];
    for (const page of [1, 2, 3, 4]) {
      pages.push(dataOf<Page>(await read(tokens['reception']!, reference, `?page=${page}&pageSize=1`).expect(200)));
    }

    expect(pages.map((page) => page.items.length)).toEqual([1, 1, 1, 0]);
    expect(pages.flatMap(names).sort()).toEqual(['open', 'second', 'vacation']);
    expect(pages[0]).toMatchObject({ page: 1, pageSize: 1, totalItems: 3, totalPages: 3 });
  });

  it.each(['?page=0', '?pageSize=0', '?pageSize=101', '?page=x'])('refuses %s', async (query) => {
    await read(tokens['reception']!, reference, query).expect(422);
  });

  it('sends the same number of statements for one row and for three', async () => {
    const count = async (query: string) => {
      await read(tokens['reception']!, reference, query).expect(200);
      statements = 0;
      const rows = dataOf<Page>(await read(tokens['reception']!, reference, query).expect(200)).items.length;
      return { rows, statements };
    };
    const one = await count('?pageSize=1');
    const all = await count('?pageSize=20');

    expect([one.rows, all.rows]).toEqual([1, 3]);
    expect(all.statements).toBe(one.statements);
  });
});

describe('the routes around it', () => {
  it('leaves GET /doctors with the Platform Admin alone', async () => {
    const roster = (token: string) => request(harness.server).get(`${API}/doctors`).set(as(token));

    await roster(tokens['reception']!).expect(403);
    await roster(tokens['hospitalAdmin']!).expect(403);
    await roster(tokens['platformAdmin']!).expect(200);
  });

  it('lists only doctors reassign accepts, and reassign still decides the slot', async () => {
    const listed = dataOf<Page>(await read(tokens['reception']!).expect(200)).items;
    expect(listed).toHaveLength(3);

    for (const { doctorId } of listed) {
      const id = await seedAppointment('current', chart);
      const move = () =>
        request(harness.server)
          .post(`${BOOK}/${id}/reassign`)
          .set(as(tokens['reception']!))
          .send({ doctorId, reason: 'Covering for a colleague' });

      // No working hours yet: eligible, but the slot is not free.
      expect(errorBody(await move().expect(409)).code).toBe('slot_conflict');
      await openWeek(nameOf(doctorId));
      await move().expect(200);

      // The doctor who now holds it is no longer offered; the previous one is.
      const after = names(dataOf<Page>(await read(tokens['reception']!, id).expect(200)));
      expect(after).not.toContain(nameOf(doctorId));
      expect(after).toContain('current');
    }
    // Three reassignments with their rosters, more than the 5 s default allows on a busy runner.
  }, 30_000);

  it('refuses a doctor whose account cannot sign in, as it refuses any other who is not eligible (#408)', async () => {
    const id = await seedAppointment('current', chart);
    const refusal = async (name: string) => {
      const response = await request(harness.server)
        .post(`${BOOK}/${id}/reassign`)
        .set(as(tokens['reception']!))
        .send({ doctorId: doctors[name]!.id, reason: 'Covering for a colleague' });
      const { code, message, fieldErrors } = errorBody(response);
      return { status: response.status, code, message, fieldErrors };
    };

    const ended = await refusal('ended');
    expect(ended).toMatchObject({ status: 422, code: 'cross_hospital_reassignment' });
    for (const name of ['inactive', 'locked', 'unconfirmed-email', 'deleted-account']) {
      expect({ name, ...(await refusal(name)) }).toEqual({ name, ...ended });
    }
    const row = await harness.prisma.appointment.findUniqueOrThrow({
      where: { publicId: id },
      select: { doctorId: true },
    });
    expect(row.doctorId).toBe(doctors['current']!.id);
  });

  it('checks the account again inside the move (#408)', async () => {
    const id = await seedAppointment('current', chart);
    const row = await harness.prisma.appointment.findUniqueOrThrow({ where: { publicId: id }, select: { id: true } });
    const move = runAsSystem(() =>
      harness.app.get(AppointmentRepository).reassignTo({
        appointmentId: row.id,
        fromDoctorId: doctors['current']!.id,
        toDoctorId: doctors['inactive']!.id,
        actorId: 'test',
        actorName: 'Test',
        reason: 'The account was closed after the first check',
      }),
    );
    await expect(move).rejects.toBeInstanceOf(CrossHospitalReassignment);
  });

  it('stops answering when the reader’s affiliation ends', async () => {
    const { prisma } = harness;
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: testEmail('cand-reception') },
      select: { id: true },
    });
    await prisma.hospitalStaffAffiliation.updateMany({
      where: { staff: { userId: user.id }, endedAt: null },
      data: { endedAt: new Date() },
    });
    await prisma.user.update({ where: { id: user.id }, data: { authzVersion: { increment: 1 } } });

    const response = await read(tokens['reception']!).expect(403);
    expect(errorBody(response).code).toBe('clinical_standing_required');
  });
});
