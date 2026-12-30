/**
 * #289 — the administrator reports, `GET /admin/reports/hospital` and
 * `GET /admin/reports/platform` (ADR-061 §9 D8, D9).
 *
 * The fixture is a June 2003 no other suite writes to, so the platform-wide
 * figures are exact too. Hospital A keeps Cairo time (UTC+3 that June), B UTC.
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  makeClinicalStaff,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as, cleanupAdmins, PASSWORD, seedAdminToken, seedPatientToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

const HOSPITAL = '/api/v1/admin/reports/hospital';
const PLATFORM = '/api/v1/admin/reports/platform';
const JUNE = { from: '2003-06-01', to: '2003-06-30' };
const TAG = 'ar289';

interface Counts {
  total: number;
  completed: number;
  cancelled: number;
  noShow: number;
  started: number;
  noShowRate: number | null;
}
interface Report {
  range: { from: string; to: string; timezone: string; bucket: string };
  generatedAt: string;
  patients: { total: number; newRegistrations: number };
  appointments: Counts;
  trend: { bucket: string; appointments: number; completed: number; cancelled: number; noShow: number; newPatients: number }[];
  departments: { items: (Counts & { department: string | null })[]; totalItems: number };
}
interface HospitalReport extends Report {
  doctorWorkload: { items: { doctorId: string; doctorName: string; appointments: number; completed: number }[]; totalItems: number };
}
interface PlatformReport extends Report {
  doctorWorkload: { doctorsWithAppointments: number; averageAppointmentsPerDoctor: number | null };
}
interface Doctor {
  id: string;
  employmentId: string;
  hospitalId: string;
}

let harness: AuthHarness;
let hospitalA = '';
let hospitalB = '';
let hospitalC = '';
let adminA = { token: '', userId: '' };
let adminB = { token: '', userId: '' };
let adminC = { token: '', userId: '' };
let platform = { token: '', userId: '' };
let patients: PatientRecord[] = [];
let d1: Doctor;
let d2: Doctor;
let d3: Doctor;
let cardiology = '';
let visitTypeId = '';

const get = (path: string, token: string, query: Record<string, string> = JUNE) =>
  request(harness.server).get(path).query(query).set(as(token));

async function report<T>(path: string, token: string, query?: Record<string, string>): Promise<T> {
  const response = await get(path, token, query);
  expect(response.status, response.text).toBe(200);
  return dataOf<T>(response);
}

async function doctorAt(local: string, fullName: string, hospitalId: string): Promise<Doctor> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await harness.prisma.doctor.update({ where: { id: doctorId }, data: { fullName } });
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({ where: { doctorId, endedAt: null } });
  return { id: doctorId, employmentId: employment.id, hospitalId };
}

async function openRecord(patient: PatientRecord, hospitalId: string, createdAt: string): Promise<void> {
  await harness.prisma.hospitalMedicalRecord.create({
    data: { patientId: patient.id, hospitalId, createdAt: new Date(createdAt) },
  });
}

async function appointment(
  doctor: Doctor,
  patient: PatientRecord,
  startsAt: string,
  status: 'COMPLETED' | 'CANCELLED' | 'NO_SHOW' | 'RESCHEDULED' | 'SCHEDULED',
  extra: { departmentId?: string | null; deletedAt?: Date; legacy?: true } = {},
): Promise<string> {
  const record = extra.legacy
    ? null
    : await harness.prisma.hospitalMedicalRecord.findUniqueOrThrow({
        where: { patientId_hospitalId: { patientId: patient.id, hospitalId: doctor.hospitalId } },
      });
  const row = await harness.prisma.appointment.create({
    data: {
      publicId: `APT-${randomUUID().slice(0, 12)}`,
      patientId: patient.id,
      doctorId: doctor.id,
      visitTypeId,
      departmentId: extra.departmentId === undefined ? cardiology : extra.departmentId,
      startsAt: new Date(startsAt),
      status,
      reason: 'Fixture reason text',
      cancelledReason: status === 'CANCELLED' ? 'Fixture cancellation text' : null,
      deletedAt: extra.deletedAt ?? null,
      ...(record === null
        ? {}
        : { hospitalId: doctor.hospitalId, hospitalMedicalRecordId: record.id, doctorEmploymentId: doctor.employmentId }),
    },
    select: { id: true },
  });
  return row.id;
}

const viewsBy = (actorId: string) =>
  harness.prisma.auditEvent.findMany({
    where: { actorId, eventType: 'hospital.operations_view' },
    select: { actorRole: true, hospitalId: true, target: true, payload: true },
  });

beforeAll(async () => {
  harness = await createAuthHarness('admin-reports');
  await destroyPatientRecords(harness.prisma, TAG);
  hospitalA = await fixtureHospital(harness.prisma, 'ar289a');
  hospitalB = await fixtureHospital(harness.prisma, 'ar289b');
  hospitalC = await fixtureHospital(harness.prisma, 'ar289c');
  await harness.prisma.hospital.update({ where: { id: hospitalA }, data: { timezone: 'Africa/Cairo' } });

  adminA = await seedAdminToken(harness, 'ar-admin-a', { hospitalId: hospitalA });
  adminB = await seedAdminToken(harness, 'ar-admin-b', { hospitalId: hospitalB });
  adminC = await seedAdminToken(harness, 'ar-admin-c', { hospitalId: hospitalC });
  platform = await seedAdminToken(harness, 'ar-platform', { platform: true });

  cardiology = (await harness.prisma.department.findUniqueOrThrow({ where: { name: 'Cardiology' } })).id;
  visitTypeId = (await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } })).id;
  d1 = await doctorAt('ar-d1', 'Dr. Report One', hospitalA);
  d2 = await doctorAt('ar-d2', 'Dr. Report Two', hospitalA);
  d3 = await doctorAt('ar-d3', 'Dr. Report Three', hospitalB);

  // P0 at A; P1 at A and B; P2 at B; P3 at A but removed; P4 at A, opened outside June.
  patients = await createPatientRecords(harness.prisma, TAG, 5);
  const [p0, p1, p2, p3, p4] = patients as [PatientRecord, PatientRecord, PatientRecord, PatientRecord, PatientRecord];
  const registered = async (patient: PatientRecord, at: string, deletedAt: Date | null = null) =>
    harness.prisma.patient.update({ where: { id: patient.id }, data: { registeredAt: new Date(at), deletedAt } });
  await registered(p0, '2003-06-02T08:00:00Z');
  await registered(p1, '2003-06-03T08:00:00Z');
  await registered(p2, '2003-06-03T09:00:00Z');
  await registered(p3, '2003-06-04T08:00:00Z', new Date('2003-07-01T00:00:00Z'));
  await registered(p4, '2003-05-02T08:00:00Z');
  await openRecord(p0, hospitalA, '2003-06-02T08:00:00Z');
  await openRecord(p1, hospitalA, '2003-06-02T21:30:00Z'); // 3 June in Cairo
  await openRecord(p1, hospitalB, '2003-06-20T08:00:00Z');
  await openRecord(p2, hospitalB, '2003-06-03T09:00:00Z');
  await openRecord(p3, hospitalA, '2003-06-04T08:00:00Z');
  await openRecord(p4, hospitalA, '2003-05-02T08:00:00Z');

  // Hospital A: seven in June by Cairo days.
  await appointment(d1, p0, '2003-05-31T20:59:00Z', 'COMPLETED'); // 23:59 on 31 May in Cairo: outside
  await appointment(d1, p0, '2003-05-31T21:00:00Z', 'COMPLETED'); // 00:00 on 1 June in Cairo: inside
  await appointment(d1, p0, '2003-06-05T09:00:00Z', 'COMPLETED');
  await appointment(d1, p1, '2003-06-05T10:00:00Z', 'CANCELLED');
  await appointment(d1, p0, '2003-06-09T21:30:00Z', 'NO_SHOW'); // 10 June in Cairo
  const moved = await appointment(d1, p4, '2003-06-11T09:00:00Z', 'SCHEDULED');
  await appointment(d2, p0, '2003-06-12T09:00:00Z', 'COMPLETED', { departmentId: null });
  await appointment(d2, p0, '2003-06-12T11:00:00Z', 'COMPLETED', { deletedAt: new Date() });
  await appointment(d2, p1, '2003-06-13T09:00:00Z', 'RESCHEDULED');
  await appointment(d2, p1, '2003-06-30T21:00:00Z', 'COMPLETED'); // 00:00 on 1 July in Cairo: outside
  // Reassigned from D1 to D2.
  await harness.prisma.appointment.update({
    where: { id: moved },
    data: { doctorId: d2.id, doctorEmploymentId: d2.employmentId },
  });

  // Hospital B, and a legacy row of no hospital.
  await appointment(d3, p1, '2003-06-05T09:00:00Z', 'COMPLETED');
  await appointment(d3, p2, '2003-06-06T09:00:00Z', 'NO_SHOW');
  await appointment(d3, p2, '2003-06-07T09:00:00Z', 'COMPLETED', { legacy: true });
  // A booking still to come.
  await appointment(d1, p0, '2091-03-05T09:00:00Z', 'SCHEDULED');
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('GET /admin/reports/hospital', () => {
  it("counts the admin's own hospital, on its own days", async () => {
    const body = await report<HospitalReport>(HOSPITAL, adminA.token);

    expect(body.range).toEqual({ ...JUNE, timezone: 'Africa/Cairo', bucket: 'day' });
    // P0, P1, P4; the removed P3 is in neither figure and P4 registered in May.
    expect(body.patients).toEqual({ total: 3, newRegistrations: 2 });
    expect(body.appointments).toEqual({
      total: 7,
      completed: 3,
      cancelled: 1,
      noShow: 1,
      started: 7,
      noShowRate: 0.1429,
    });

    expect(body.trend).toHaveLength(30);
    expect(body.trend.filter((point) => point.appointments + point.newPatients > 0)).toEqual([
      { bucket: '2003-06-01', appointments: 1, completed: 1, cancelled: 0, noShow: 0, newPatients: 0 },
      { bucket: '2003-06-02', appointments: 0, completed: 0, cancelled: 0, noShow: 0, newPatients: 1 },
      { bucket: '2003-06-03', appointments: 0, completed: 0, cancelled: 0, noShow: 0, newPatients: 1 },
      { bucket: '2003-06-05', appointments: 2, completed: 1, cancelled: 1, noShow: 0, newPatients: 0 },
      { bucket: '2003-06-10', appointments: 1, completed: 0, cancelled: 0, noShow: 1, newPatients: 0 },
      { bucket: '2003-06-11', appointments: 1, completed: 0, cancelled: 0, noShow: 0, newPatients: 0 },
      { bucket: '2003-06-12', appointments: 1, completed: 1, cancelled: 0, noShow: 0, newPatients: 0 },
      { bucket: '2003-06-13', appointments: 1, completed: 0, cancelled: 0, noShow: 0, newPatients: 0 },
    ]);

    expect(body.departments).toEqual({
      items: [
        { department: 'Cardiology', total: 6, completed: 2, cancelled: 1, noShow: 1, started: 6, noShowRate: 0.1667 },
        { department: null, total: 1, completed: 1, cancelled: 0, noShow: 0, started: 1, noShowRate: 0 },
      ],
      totalItems: 2,
    });
    // The reassigned appointment is D2's.
    expect(body.doctorWorkload).toEqual({
      items: [
        { doctorId: d1.id, doctorName: 'Dr. Report One', appointments: 4, completed: 2 },
        { doctorId: d2.id, doctorName: 'Dr. Report Two', appointments: 3, completed: 1 },
      ],
      totalItems: 2,
    });
  });

  it('never shows one hospital the numbers of another, whatever hospitalId the client sends', async () => {
    const b = await report<HospitalReport>(HOSPITAL, adminB.token);
    expect(b.patients).toEqual({ total: 2, newRegistrations: 2 });
    // The legacy row of no hospital is not B's, although its doctor is.
    expect(b.appointments).toEqual({ total: 2, completed: 1, cancelled: 0, noShow: 1, started: 2, noShowRate: 0.5 });
    expect(b.doctorWorkload.items.map((row) => row.doctorId)).toEqual([d3.id]);

    const own = await report<HospitalReport>(HOSPITAL, adminA.token);
    const widened = await report<HospitalReport>(HOSPITAL, adminA.token, { ...JUNE, hospitalId: hospitalB });
    expect({ ...widened, generatedAt: '' }).toEqual({ ...own, generatedAt: '' });
  });

  it('has no no-show rate where nothing has started, and month buckets on a long range', async () => {
    const future = await report<HospitalReport>(HOSPITAL, adminA.token, { from: '2091-01-01', to: '2091-12-31' });
    expect(future.appointments).toEqual({ total: 1, completed: 0, cancelled: 0, noShow: 0, started: 0, noShowRate: null });
    expect(future.range.bucket).toBe('month');
    expect(future.trend).toHaveLength(12);
    expect(future.trend.filter((point) => point.appointments > 0).map((point) => point.bucket)).toEqual(['2091-03']);

    const empty = await report<HospitalReport>(HOSPITAL, adminC.token);
    expect(empty.appointments).toEqual({ total: 0, completed: 0, cancelled: 0, noShow: 0, started: 0, noShowRate: null });
    expect(empty.departments).toEqual({ items: [], totalItems: 0 });
    expect(empty.doctorWorkload).toEqual({ items: [], totalItems: 0 });
  });

  it('lists at most 100 doctors, in a fixed order, and says how many there are', async () => {
    const prisma = harness.prisma;
    const patient = patients[0] as PatientRecord;
    await openRecord(patient, hospitalC, '2004-01-01T00:00:00Z');
    const roleId = (await prisma.role.findUniqueOrThrow({ where: { code: 'doctor' } })).id;
    const rows = Array.from({ length: 101 }, (_, index) => ({
      index,
      userId: randomUUID(),
      doctor: { id: randomUUID(), employmentId: randomUUID(), hospitalId: hospitalC },
    }));
    await prisma.user.createMany({
      data: rows.map(({ index, userId }) => ({
        id: userId,
        publicId: `usr_${TAG}_${index}`,
        firstName: 'Cap',
        lastName: 'Doctor',
        displayName: 'Cap Doctor',
        email: testEmail(`ar-cap-${index}`),
        phone: '+1 555 012 8891',
        roleId,
        termsAcceptedAt: new Date(),
        privacyAcceptedAt: new Date(),
      })),
    });
    await prisma.doctor.createMany({
      data: rows.map(({ index, userId, doctor }) => ({
        id: doctor.id,
        userId,
        fullName: `Cap ${String(index).padStart(3, '0')}`,
        specialty: 'Internal Medicine',
        licenseNumber: `MED-T${TAG}${index}`,
        contactEmail: testEmail(`ar-cap-${index}`),
        contactPhone: '+1 555 012 8891',
      })),
    });
    await prisma.doctorEmployment.createMany({
      data: rows.map(({ doctor }) => ({ id: doctor.employmentId, doctorId: doctor.id, hospitalId: hospitalC })),
    });
    for (const { doctor } of rows) await appointment(doctor, patient, '2004-02-02T09:00:00Z', 'COMPLETED');

    const body = await report<HospitalReport>(HOSPITAL, adminC.token, { from: '2004-02-01', to: '2004-02-29' });
    expect(body.appointments.total).toBe(101);
    expect(body.doctorWorkload.totalItems).toBe(101);
    expect(body.doctorWorkload.items.map((row) => row.doctorName)).toEqual(
      rows.slice(0, 100).map(({ index }) => `Cap ${String(index).padStart(3, '0')}`),
    );
  });

  it('leaves a no-show recorded before its start out of the rate, not out of the count', async () => {
    const doctor = await doctorAt('ar-d4', 'Dr. Report Four', hospitalC);
    const patient = patients[1] as PatientRecord;
    await openRecord(patient, hospitalC, '2004-01-01T00:00:00Z');
    const HOUR = 3_600_000;
    const now = Date.now();
    const at = (hours: number) => new Date(now + hours * HOUR).toISOString();
    await appointment(doctor, patient, at(1), 'NO_SHOW');
    await appointment(doctor, patient, at(2), 'NO_SHOW');
    const range = { from: at(-24).slice(0, 10), to: at(24).slice(0, 10) };

    const none = await report<HospitalReport>(HOSPITAL, adminC.token, range);
    expect(none.appointments).toMatchObject({ total: 2, noShow: 2, started: 0, noShowRate: null });

    await appointment(doctor, patient, at(-1), 'NO_SHOW');
    await appointment(doctor, patient, at(-2), 'COMPLETED');
    const some = await report<HospitalReport>(HOSPITAL, adminC.token, range);
    const expected = { total: 4, completed: 1, cancelled: 0, noShow: 3, started: 2, noShowRate: 0.5 };
    expect(some.appointments).toEqual(expected);
    expect(some.departments.items).toEqual([{ department: 'Cardiology', ...expected }]);
  });
});

describe('GET /admin/reports/platform', () => {
  it('counts the whole platform in UTC, legacy rows included, one person once', async () => {
    const body = await report<PlatformReport>(PLATFORM, platform.token);

    expect(body.range).toEqual({ ...JUNE, timezone: 'UTC', bucket: 'day' });
    // P0, P1 (two hospitals, one person), P2.
    expect(body.patients.newRegistrations).toBe(3);
    expect(body.patients.total).toBeGreaterThanOrEqual(4);
    // A's 31 May 21:00Z row is May here; its 30 June 21:00Z row is June.
    expect(body.appointments).toEqual({
      total: 10,
      completed: 5,
      cancelled: 1,
      noShow: 2,
      started: 10,
      noShowRate: 0.2,
    });
    expect(body.trend.find((point) => point.bucket === '2003-06-09')?.noShow).toBe(1);
    expect(body.trend.find((point) => point.bucket === '2003-06-07')?.completed).toBe(1);
    expect(body.departments.items.map((row) => [row.department, row.total])).toEqual([
      ['Cardiology', 9],
      [null, 1],
    ]);
    expect(body.doctorWorkload).toEqual({ doctorsWithAppointments: 3, averageAppointmentsPerDoctor: 3.33 });
  });

  it('names no hospital and no doctor', async () => {
    const response = await get(PLATFORM, platform.token);
    expect(response.status).toBe(200);
    for (const secret of [hospitalA, hospitalB, d1.id, d2.id, d3.id, 'Dr. Report', 'Fixture Hospital']) {
      expect(response.text).not.toContain(secret);
    }
  });

  it('writes one all-hospitals audit row per read, and the hospital report none', async () => {
    const before = await viewsBy(platform.userId);
    await report(PLATFORM, platform.token);
    const after = await viewsBy(platform.userId);
    expect(after).toHaveLength(before.length + 1);
    for (const row of after) {
      expect(row).toEqual({
        actorRole: 'admin',
        hospitalId: null,
        target: 'operations_report:all',
        payload: { resource: 'operations_report', scope: 'all_hospitals' },
      });
    }

    await report(HOSPITAL, adminA.token);
    expect(await viewsBy(adminA.userId)).toEqual([]);
  });
});

describe('both reports', () => {
  it('refuse the other tier, an unassigned administrator and every other role', async () => {
    const none = await seedAdminToken(harness, 'ar-none', 'none');
    const staff: Record<string, string> = { patient: await seedPatientToken(harness, 'ar-patient') };
    for (const role of ['doctor', 'reception', 'laboratory', 'pharmacy', 'nurse']) {
      const email = testEmail(`ar-role-${role}`);
      await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
      await markVerified(harness.prisma, email);
      if (role === 'doctor') await makeClinicalDoctor(harness.prisma, email, hospitalA);
      else {
        const { id: roleId } = await harness.prisma.role.findUniqueOrThrow({ where: { code: role } });
        await harness.prisma.user.update({ where: { email }, data: { roleId } });
        await makeClinicalStaff(harness.prisma, email, hospitalA);
      }
      const login = await request(harness.server)
        .post('/api/v1/auth/login')
        .send({ email, password: PASSWORD, rememberMe: false });
      staff[role] = dataOf<{ accessToken: string }>(login).accessToken;
    }

    const before = (await viewsBy(platform.userId)).length;
    const refused: [string, string, string][] = [
      ['platform admin on the hospital report', HOSPITAL, platform.token],
      ['hospital admin on the platform report', PLATFORM, adminA.token],
      ...[HOSPITAL, PLATFORM].flatMap((path): [string, string, string][] => [
        ['unassigned admin', path, none.token],
        ...Object.entries(staff).map(([role, token]): [string, string, string] => [role, path, token]),
      ]),
    ];
    for (const [who, path, token] of refused) {
      expect((await get(path, token)).status, `${who} ${path}`).toBe(403);
    }
    expect((await request(harness.server).get(HOSPITAL).query(JUNE)).status).toBe(401);
    expect(await viewsBy(platform.userId)).toHaveLength(before);
    expect(await viewsBy(none.userId)).toEqual([]);
  });

  it('answer 422 to a missing, reversed, impossible or over-long range', async () => {
    const bad: [Record<string, string>, string][] = [
      [{}, 'from'],
      [{ from: '2025-01-01' }, 'to'],
      [{ from: '2025-02-02', to: '2025-02-01' }, 'from'],
      [{ from: '2026-02-30', to: '2026-03-01' }, 'from'],
      [{ from: '0000-01-01', to: '0000-01-02' }, 'from'],
      [{ from: '2025-01-01', to: '2026-01-02' }, 'to'],
    ];
    for (const [path, token] of [
      [HOSPITAL, adminA.token],
      [PLATFORM, platform.token],
    ] as const) {
      for (const [query, field] of bad) {
        const response = await get(path, token, query);
        expect(response.status, `${path} ${JSON.stringify(query)}`).toBe(422);
        expect(errorBody(response).fieldErrors).toHaveProperty([field]);
      }
      expect((await get(path, token, { from: '2025-01-01', to: '2026-01-01' })).status).toBe(200);
      expect((await get(path, token, { from: '0001-01-01', to: '0001-01-31' })).status).toBe(200);
      expect((await get(path, token, { from: '9999-12-01', to: '9999-12-31' })).status).toBe(200);
    }
  });

  it('carry no patient-level field, name, identifier or free text', async () => {
    const rows = await harness.prisma.patient.findMany({
      where: { id: { in: patients.map((patient) => patient.id) } },
      select: { id: true, publicId: true, mrn: true, fullName: true },
    });
    for (const [path, token] of [
      [HOSPITAL, adminA.token],
      [PLATFORM, platform.token],
    ] as const) {
      const response = await get(path, token);
      expect(response.status).toBe(200);
      for (const row of rows) {
        for (const value of Object.values(row)) expect(response.text).not.toContain(value);
      }
      expect(response.text).not.toMatch(/patientId|mrn|dateOfBirth|gender|diagnos|Fixture (reason|cancellation)|APT-/i);
    }
  });
});
