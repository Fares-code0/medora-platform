/**
 * D-11 at the API: the chart's `assignedDoctor` is the primary doctor at the
 * viewer's hospital, not the global `patients.assigned_doctor_id` shortcut.
 *
 * Before this change a doctor at a second hospital opening the chart saw the
 * registering hospital's doctor named as the patient's doctor — another
 * hospital's care relationship (negative control: the first `null`
 * expectation below fails on the old code).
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
  purgeHospitalRecords,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';

let harness: AuthHarness;
const PASSWORD = 'Medora123!';
const PATIENTS = '/api/v1/patients';
const charts: string[] = [];

interface PatientView {
  id: string;
  assignedDoctor: { id: string; fullName: string; specialty: string } | null;
}

async function seedDoctor(local: string, hospitalKey: string): Promise<{ token: string; doctorId: string; hospitalId: string }> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const hospitalId = await fixtureHospital(harness.prisma, hospitalKey);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const login = await request(harness.server).post('/api/v1/auth/login').send({ email, password: PASSWORD, rememberMe: false });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, doctorId, hospitalId };
}

async function view(token: string, publicId: string): Promise<PatientView> {
  const response = await request(harness.server).get(`${PATIENTS}/${publicId}`).set('Authorization', `Bearer ${token}`);
  expect(response.status).toBe(200);
  return dataOf<PatientView>(response);
}

beforeAll(async () => {
  harness = await createAuthHarness('db-clinical-primary-doctor-api');
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  const ids = (
    await harness.prisma.patient.findMany({ where: { publicId: { in: charts } }, select: { id: true } })
  ).map((row) => row.id);
  await harness.prisma.patientDoctorAssignment.deleteMany({ where: { patientId: { in: ids } } });
  await purgeHospitalRecords(harness.prisma, ids);
  await harness.prisma.patient.deleteMany({ where: { id: { in: ids } } });
  await harness.reset();
  await harness.close();
});

describe('D-11 — the chart names the primary doctor of the viewer’s hospital', () => {
  it('never names another hospital’s doctor, and names each hospital’s own primary', async () => {
    const first = await seedDoctor('wsd-primary-a', 'a');
    const second = await seedDoctor('wsd-primary-b', 'wsdb');

    const created = await request(harness.server)
      .post(PATIENTS)
      .set('Authorization', `Bearer ${first.token}`)
      .send({
        fullName: 'Primary Probe',
        dateOfBirth: '1979-02-03',
        gender: 'female',
        bloodType: 'A+',
        phone: '+20 100 777 4321',
        allergies: [],
        chronicConditions: [],
      });
    expect(created.status).toBe(201);
    const chart = dataOf<PatientView>(created);
    charts.push(chart.id);
    expect(chart.assignedDoctor?.id).toBe(first.doctorId);

    // The patient is also seen at the second hospital, which has no primary yet.
    const patient = await harness.prisma.patient.findUniqueOrThrow({ where: { publicId: chart.id }, select: { id: true } });
    const recordB = await recordPatientAt(harness.prisma, patient.id, second.hospitalId);

    expect((await view(second.token, chart.id)).assignedDoctor).toBeNull();
    expect((await view(first.token, chart.id)).assignedDoctor?.id).toBe(first.doctorId);

    // The second hospital appoints its own primary — allowed by D-11.
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
      where: { doctorId: second.doctorId, hospitalId: second.hospitalId, endedAt: null },
      select: { id: true },
    });
    await harness.prisma.patientDoctorAssignment.create({
      data: {
        patientId: patient.id,
        doctorId: second.doctorId,
        role: 'primary',
        hospitalId: second.hospitalId,
        hospitalMedicalRecordId: recordB,
        doctorEmploymentId: employment.id,
      },
    });

    expect((await view(second.token, chart.id)).assignedDoctor?.id).toBe(second.doctorId);
    expect((await view(first.token, chart.id)).assignedDoctor?.id).toBe(first.doctorId);
  });
});
