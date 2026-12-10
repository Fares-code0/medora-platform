/**
 * #199 — `GET /patient/doctors?hospitalDepartmentId=`.
 *
 * A hospital's own department (`GET /patient/hospitals/:id` →
 * `departments[].id`) is a `hospital_departments` row, not a catalogue
 * `departments` row, so `departmentId` (the catalogue filter) cannot select
 * by it. `hospitalDepartmentId` filters on the doctor's **active**
 * employment in that department, the department being active; with
 * `hospitalId` both must hold on the same employment, so a department of
 * another hospital returns an empty page and never that hospital's doctors.
 *
 * Fixture:
 *   hospital A: `Cardiology` (active) · `Old Wing` (inactive)
 *   hospital B: `Cardiology` (active)
 *   inA         — active employment at A in A/Cardiology, holds `specialty`
 *   inB         — active employment at B in B/Cardiology
 *   endedInA    — an ENDED employment in A/Cardiology, and a current one at A with no department
 *   inOldWing   — active employment at A in A/Old Wing (inactive department)
 */

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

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
import { body as mailBody } from './support/smtp-sink';

const PREFIX = '/api/v1';
const PASSWORD = 'Medora123!';

let harness: AuthHarness;
let patient: string;
let hospitalA: string;
let hospitalB: string;
let cardiologyA: string;
let oldWingA: string;
let cardiologyB: string;
let specialtyId: string;
let otherSpecialtyId: string;
const doctors: Record<'inA' | 'inB' | 'endedInA' | 'inOldWing', { id: string; fullName: string }> = {
  inA: { id: '', fullName: '' },
  inB: { id: '', fullName: '' },
  endedInA: { id: '', fullName: '' },
  inOldWing: { id: '', fullName: '' },
};

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<string> {
  const response = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(response).accessToken;
}

/** A verified, active doctor whose only active employment is at `hospitalId` in `departmentId`. */
async function doctorAt(
  local: string,
  hospitalId: string,
  departmentId: string | null,
): Promise<{ id: string; fullName: string }> {
  const email = testEmail(local);
  await request(harness.server).post(`${PREFIX}/auth/register`).send(registrationBody({ email })).expect(201);
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  await harness.prisma.doctorEmployment.updateMany({
    where: { doctorId, endedAt: null },
    data: { hospitalDepartmentId: departmentId },
  });
  // Registration gives every doctor the same default name; `q` needs them distinct.
  return harness.prisma.doctor.update({
    where: { id: doctorId },
    data: { fullName: `Dr HDP ${local}` },
    select: { id: true, fullName: true },
  });
}

async function ids(query: string): Promise<string[]> {
  const response = await request(harness.server)
    .get(`${PREFIX}/patient/doctors?${query}&pageSize=100`)
    .set(as(patient));
  expect(response.status, JSON.stringify(response.body)).toBe(200);
  return dataOf<{ items: { id: string }[] }>(response)
    .items.map((item) => item.id)
    .sort();
}

async function clearOrg(): Promise<void> {
  await harness.prisma.hospitalDepartment.deleteMany({ where: { hospitalId: { in: [hospitalA, hospitalB] } } });
}

beforeAll(async () => {
  harness = await createAuthHarness('patient-doctors-hospital-department');
  hospitalA = await fixtureHospital(harness.prisma, 'hdpa');
  hospitalB = await fixtureHospital(harness.prisma, 'hdpb');
  await clearOrg();

  cardiologyA = (
    await harness.prisma.hospitalDepartment.create({
      data: { hospitalId: hospitalA, name: 'Cardiology' },
      select: { id: true },
    })
  ).id;
  oldWingA = (
    await harness.prisma.hospitalDepartment.create({
      data: { hospitalId: hospitalA, name: 'Old Wing', status: 'INACTIVE' },
      select: { id: true },
    })
  ).id;
  cardiologyB = (
    await harness.prisma.hospitalDepartment.create({
      data: { hospitalId: hospitalB, name: 'Cardiology' },
      select: { id: true },
    })
  ).id;

  doctors.inA = await doctorAt('hdp-in-a', hospitalA, cardiologyA);
  doctors.inB = await doctorAt('hdp-in-b', hospitalB, cardiologyB);
  doctors.inOldWing = await doctorAt('hdp-old-wing', hospitalA, oldWingA);

  // Employed in A/Cardiology once; that employment ended, and the current one has no department.
  doctors.endedInA = await doctorAt('hdp-ended', hospitalA, cardiologyA);
  await harness.prisma.doctorEmployment.updateMany({
    where: { doctorId: doctors.endedInA.id, endedAt: null },
    data: { startedAt: new Date(Date.now() - 2 * 86_400_000), endedAt: new Date(Date.now() - 86_400_000) },
  });
  await harness.prisma.doctorEmployment.create({
    data: { doctorId: doctors.endedInA.id, hospitalId: hospitalA },
  });

  const specialties = await harness.prisma.specialty.findMany({
    where: { active: true },
    select: { id: true },
    orderBy: { name: 'asc' },
    take: 2,
  });
  specialtyId = specialties[0]!.id;
  otherSpecialtyId = specialties[1]!.id;
  await harness.prisma.doctorSpecialty.create({ data: { doctorId: doctors.inA.id, specialtyId } });

  const patientEmail = testEmail('hdp-patient');
  await request(harness.server)
    .post(`${PREFIX}/auth/register`)
    .send(registrationBody({ email: patientEmail, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(`${PREFIX}/auth/verify-email`)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(patientEmail)!)) })
    .expect(204);
  patient = await login(patientEmail);
}, 180_000);

afterAll(async () => {
  const doctorIds = Object.values(doctors).map((doctor) => doctor.id);
  await harness.prisma.doctorSpecialty.deleteMany({ where: { doctorId: { in: doctorIds } } });
  await harness.reset();
  await clearOrg();
  await harness.close();
});

describe('GET /patient/doctors?hospitalDepartmentId= (#199)', () => {
  it('returns only doctors actively employed in that hospital department', async () => {
    expect(await ids(`hospitalDepartmentId=${cardiologyA}`)).toEqual([doctors.inA.id]);
    expect(await ids(`hospitalDepartmentId=${cardiologyB}`)).toEqual([doctors.inB.id]);
  });

  it('combined with hospitalId, matches only when the department belongs to that hospital', async () => {
    expect(await ids(`hospitalId=${hospitalA}&hospitalDepartmentId=${cardiologyA}`)).toEqual([doctors.inA.id]);
    // B's department with hospital A: never B's doctors, and nothing else either.
    expect(await ids(`hospitalId=${hospitalA}&hospitalDepartmentId=${cardiologyB}`)).toEqual([]);
    expect(await ids(`hospitalId=${hospitalB}&hospitalDepartmentId=${cardiologyA}`)).toEqual([]);
  });

  it('excludes a doctor whose employment in the department has ended', async () => {
    expect(await ids(`hospitalDepartmentId=${cardiologyA}`)).not.toContain(doctors.endedInA.id);
    // Still offered at the hospital through the current employment.
    expect(await ids(`hospitalId=${hospitalA}`)).toContain(doctors.endedInA.id);
  });

  it('returns an empty page for an inactive or unknown department', async () => {
    expect(await ids(`hospitalDepartmentId=${oldWingA}`)).toEqual([]);
    expect(await ids(`hospitalDepartmentId=00000000-0000-4000-8000-000000000199`)).toEqual([]);
    // The doctor in the inactive department is still listed at the hospital.
    expect(await ids(`hospitalId=${hospitalA}`)).toContain(doctors.inOldWing.id);
  });

  it('excludes the department when its hospital is inactive', async () => {
    await harness.prisma.hospital.update({ where: { id: hospitalB }, data: { status: 'INACTIVE' } });
    try {
      expect(await ids(`hospitalDepartmentId=${cardiologyB}`)).toEqual([]);
    } finally {
      await harness.prisma.hospital.update({ where: { id: hospitalB }, data: { status: 'ACTIVE' } });
    }
  });

  it('combines with specialtyId and q', async () => {
    expect(await ids(`hospitalDepartmentId=${cardiologyA}&specialtyId=${specialtyId}`)).toEqual([doctors.inA.id]);
    expect(await ids(`hospitalDepartmentId=${cardiologyA}&specialtyId=${otherSpecialtyId}`)).toEqual([]);
    const q = encodeURIComponent(doctors.inA.fullName);
    expect(await ids(`hospitalDepartmentId=${cardiologyA}&q=${q}`)).toEqual([doctors.inA.id]);
    expect(await ids(`hospitalDepartmentId=${cardiologyB}&q=${q}`)).toEqual([]);
  });

  it('keeps departmentId as the catalogue filter: a hospital department id there matches nobody', async () => {
    expect(await ids(`departmentId=${cardiologyA}`)).toEqual([]);
  });

  it('counts the filtered page consistently with its items', async () => {
    const response = await request(harness.server)
      .get(`${PREFIX}/patient/doctors?hospitalId=${hospitalA}&hospitalDepartmentId=${cardiologyA}`)
      .set(as(patient));
    expect(response.status).toBe(200);
    expect(dataOf<{ totalItems: number }>(response).totalItems).toBe(1);
  });

  it('rejects a malformed hospitalDepartmentId with 422', async () => {
    const response = await request(harness.server)
      .get(`${PREFIX}/patient/doctors?hospitalDepartmentId=not-a-uuid`)
      .set(as(patient));
    expect(response.status).toBe(422);
  });

  it('names the hospital of the matching employment on each summary', async () => {
    const response = await request(harness.server)
      .get(`${PREFIX}/patient/doctors?hospitalDepartmentId=${cardiologyB}`)
      .set(as(patient));
    const items = dataOf<{ items: { id: string; hospital: { id: string } | null }[] }>(response).items;
    expect(items.map((item) => ({ id: item.id, hospitalId: item.hospital?.id }))).toEqual([
      { id: doctors.inB.id, hospitalId: hospitalB },
    ]);
  });
});
