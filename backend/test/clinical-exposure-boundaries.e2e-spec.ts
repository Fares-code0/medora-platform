import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { createTestDoctor, destroyTestDoctor, type DoctorRecord } from './support/doctor-fixture';
import {
  createPatientRecords,
  destroyPatientRecords,
  type PatientRecord,
} from './support/patient-fixture';
import {
  APPOINTMENT_DETAIL_ENVELOPE_FIELDS,
  APPOINTMENT_DETAIL_EXTRA_FIELDS,
  APPOINTMENT_SUMMARY_FIELDS,
  PROFILE_ACCOUNT_FIELDS,
  PROFILE_PATIENT_FIELDS,
} from './support/patient-exposure.contract';
import { body as mailBody } from './support/smtp-sink';

/**
 * ADR-054 — live check of the patient-visible projection contract: patient
 * A reads only A's records, the bodies carry exactly the allowlisted keys,
 * and internal clinician fields never appear. The pure half is
 * `patient-exposure-contract.e2e-spec.ts`.
 */
let harness: AuthHarness;
let records: PatientRecord[];
let doctor: DoctorRecord;

const API = '/api/v1';
const PASSWORD = 'Medora123!';
const TAG = 'cex';
const PREFIX = 'APT-Tcex-';
const SECRET = 'INTERNAL-CLINICIAN-SENTINEL';

interface Session {
  readonly token: string;
  readonly userId: string;
}

beforeAll(async () => {
  harness = await createAuthHarness('cex');
  records = await createPatientRecords(harness.prisma, TAG, 2);
  doctor = await createTestDoctor(harness.prisma, TAG);
});

afterAll(async () => {
  await clear();
  await destroyPatientRecords(harness.prisma, TAG);
  await destroyTestDoctor(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
});

beforeEach(async () => {
  await harness.reset();
  await clear();
});

async function clear(): Promise<void> {
  await harness.prisma.appointment.deleteMany({ where: { publicId: { startsWith: PREFIX } } });
}

async function signUp(local: string): Promise<Session> {
  const email = testEmail(local);
  await request(harness.server)
    .post(`${API}/auth/register`)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await request(harness.server)
    .post(`${API}/auth/verify-email`)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  const login = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: PASSWORD })
    .expect(200);
  const row = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, userId: row.id };
}

async function linkTo(session: Session, index: number): Promise<string> {
  const record = records[index]!;
  await harness.prisma.db.patient.update({
    where: { id: record.id },
    data: { userId: session.userId },
  });
  return record.publicId;
}

async function seed(patientPublicId: string, suffix: string, notes: string): Promise<string> {
  const patient = await harness.prisma.db.patient.findUniqueOrThrow({
    where: { publicId: patientPublicId },
  });
  const visitType = await harness.prisma.db.visitType.findFirstOrThrow();
  const publicId = `${PREFIX}${suffix}`;
  await harness.prisma.db.appointment.create({
    data: {
      publicId,
      patientId: patient.id,
      doctorId: doctor.id,
      visitTypeId: visitType.id,
      startsAt: new Date(Date.now() + (7 + (suffix.startsWith('B') ? 1 : 0)) * 86_400_000),
      durationMin: 30,
      status: 'CONFIRMED',
      reason: 'Follow-up',
      notes,
    },
  });
  return publicId;
}

const as = (s: Session) => ({ Authorization: `Bearer ${s.token}` });

describe('patient-visible projection (ADR-054)', () => {
  it('lists and reads only the caller’s own appointments, with exactly the allowlisted keys', async () => {
    const a = await signUp('cex-a');
    const b = await signUp('cex-b');
    const aPatient = await linkTo(a, 0);
    const bPatient = await linkTo(b, 1);
    const aAppt = await seed(aPatient, 'A1', 'note on A');
    const bAppt = await seed(bPatient, 'B1', `${SECRET}-B`);

    const list = dataOf<{ items: Record<string, unknown>[] }>(
      await request(harness.server).get(`${API}/me/appointments`).set(as(a)).expect(200),
    );
    expect(list.items.map((item) => item.id)).toEqual([aAppt]);
    for (const item of list.items) {
      expect(Object.keys(item).sort()).toEqual([...APPOINTMENT_SUMMARY_FIELDS].sort());
      expect(item).not.toHaveProperty('notes');
    }

    const detail = dataOf<Record<string, unknown>>(
      await request(harness.server).get(`${API}/me/appointments/${aAppt}`).set(as(a)).expect(200),
    );
    expect(Object.keys(detail).sort()).toEqual(
      [
        ...APPOINTMENT_SUMMARY_FIELDS,
        ...APPOINTMENT_DETAIL_EXTRA_FIELDS,
        ...APPOINTMENT_DETAIL_ENVELOPE_FIELDS,
      ].sort(),
    );

    // Another patient's appointment is indistinguishable from an unknown one.
    const other = await request(harness.server).get(`${API}/me/appointments/${bAppt}`).set(as(a));
    const unknown = await request(harness.server)
      .get(`${API}/me/appointments/${PREFIX}NOPE`)
      .set(as(a));
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(JSON.stringify(list)).not.toContain(SECRET);
    expect(JSON.stringify(other.body)).not.toContain(SECRET);
  });

  it('keeps the shipped behaviour for appointments.notes (ADR-054 row 1: owner confirmation pending)', async () => {
    const a = await signUp('cex-n');
    const id = await seed(await linkTo(a, 0), 'N1', 'visible-today');
    const detail = dataOf<{ notes: string | null }>(
      await request(harness.server).get(`${API}/me/appointments/${id}`).set(as(a)).expect(200),
    );
    expect(detail.notes).toBe('visible-today');
  });

  it('/me/profile carries exactly the allowlisted patient fields and no clinician-only column', async () => {
    const a = await signUp('cex-p');
    await linkTo(a, 0);
    await harness.prisma.db.patient.update({
      where: { id: records[0]!.id },
      data: { medicalNotes: SECRET },
    });
    const response = await request(harness.server).get(`${API}/me/profile`).set(as(a)).expect(200);
    const profile = dataOf<{ account: object; patient: Record<string, unknown>; doctor: unknown }>(
      response,
    );
    expect(Object.keys(profile.patient).sort()).toEqual([...PROFILE_PATIENT_FIELDS].sort());
    expect(Object.keys(profile.account).sort()).toEqual([...PROFILE_ACCOUNT_FIELDS].sort());
    expect(JSON.stringify(response.body)).not.toContain(SECRET);
    for (const key of ['medicalNotes', 'riskLevel', 'status', 'mrn', 'assignedDoctorId']) {
      expect(profile.patient).not.toHaveProperty(key);
    }
  });

  it('a patient reaches no clinical route', async () => {
    const a = await signUp('cex-c');
    await linkTo(a, 0);
    for (const path of [
      '/medical-records',
      `/patients/${records[0]!.publicId}/notes`,
      '/prescriptions',
    ]) {
      const status = (await request(harness.server).get(`${API}${path}`).set(as(a))).status;
      expect([401, 403, 404], path).toContain(status);
    }
  });
});
