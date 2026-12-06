import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalStaff,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { as, cleanupAdmins, PASSWORD, seedAdminToken } from './support/hospital-admin-fixture';
import { seedDoctor } from './support/lab-fixture';
import { STAFF_FORBIDDEN_CLINICAL_KEYS } from './support/patient-exposure.contract';
import {
  createPatientRecords,
  destroyPatientRecords,
  type PatientRecord,
} from './support/patient-fixture';

/**
 * ADR-054 §8 — per-role clinical exposure boundaries, over HTTP as the
 * restricted runtime role. "Working for a hospital never by itself grants
 * clinical access": every staff role other than a doctor with clinical
 * standing at the patient's hospital is refused every chart route, and the
 * non-clinical routes they do reach carry no visit reason, no event reason
 * and no clinical note.
 */
let harness: AuthHarness;
let patient: PatientRecord;
let hospitalA: string;
const tokens: Record<string, string> = {};

const API = '/api/v1';
const TAG = 'crb';
const SECRET = 'INTERNAL-CLINICIAN-SENTINEL-CRB';
const STAFF_ROLES = ['reception', 'laboratory', 'pharmacy', 'nurse'] as const;

async function staffToken(role: (typeof STAFF_ROLES)[number]): Promise<string> {
  const email = testEmail(`crb-${role}`);
  await request(harness.server).post(`${API}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const row = await harness.prisma.role.findUniqueOrThrow({ where: { code: role } });
  const user = await harness.prisma.user.update({
    where: { email },
    data: { roleId: row.id },
    select: { id: true },
  });
  // Registration only offers doctor and patient; a real staff account
  // (invited, ADR-035 §5) has no practitioner profile.
  await harness.prisma.doctor.deleteMany({ where: { userId: user.id } });
  await makeClinicalStaff(harness.prisma, email, hospitalA);
  const login = await request(harness.server)
    .post(`${API}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(login).accessToken;
}

beforeAll(async () => {
  harness = await createAuthHarness('crb');
  hospitalA = await fixtureHospital(harness.prisma);
  const [created] = await createPatientRecords(harness.prisma, TAG, 1);
  patient = created!;
  await recordPatientAt(harness.prisma, patient.id, hospitalA);
  await harness.prisma.db.patient.update({
    where: { id: patient.id },
    data: { medicalNotes: SECRET },
  });

  for (const role of STAFF_ROLES) tokens[role] = await staffToken(role);
  tokens['hospitalAdmin'] = (await seedAdminToken(harness, 'crb-hadmin', { hospitalId: hospitalA })).token;
  tokens['platformAdmin'] = (await seedAdminToken(harness, 'crb-padmin', { platform: true })).token;
  tokens['doctorA'] = await seedDoctor(harness, 'crb-doctor-a', 'a');
  tokens['doctorB'] = await seedDoctor(harness, 'crb-doctor-b', 'b');
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.db.queueEntry.deleteMany({ where: { ticket: 'CRB-001' } });
  await harness.prisma.db.patient.updateMany({
    where: { id: patient.id },
    data: { medicalNotes: null },
  });
  await harness.prisma.db.hospitalMedicalRecord.deleteMany({ where: { patientId: patient.id } });
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

function collectKeys(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(collectKeys);
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([key, inner]) => [key, ...collectKeys(inner)]);
}

const get = (token: string, path: string) =>
  request(harness.server).get(`${API}${path}`).set(as(token));

describe('clinical routes by role (ADR-054 §8)', () => {
  const chartRoutes = (): string[] => [
    `/patients/${patient.publicId}`,
    `/patients/${patient.publicId}/profile`,
    `/patients/${patient.publicId}/history`,
    `/patients/${patient.publicId}/notes`,
    `/patients/${patient.publicId}/medications`,
    `/patients/${patient.publicId}/allergies`,
    '/medical-records',
    '/lab-orders',
    '/lab-orders/summary',
    '/prescriptions',
  ];

  it('positive control: a doctor employed at the patient’s hospital reads the chart', async () => {
    const response = await get(tokens['doctorA']!, `/patients/${patient.publicId}`);
    expect(response.status).toBe(200);
  });

  for (const role of [...STAFF_ROLES, 'hospitalAdmin', 'platformAdmin'] as const) {
    it(`${role} reaches no chart, record, lab order or prescription route`, async () => {
      for (const path of chartRoutes()) {
        const response = await get(tokens[role]!, path);
        expect(JSON.stringify(response.body)).not.toContain(SECRET);
        if (path === `/patients/${patient.publicId}`) {
          // The one chart-shaped route a non-doctor may reach: the masked
          // directory row of a patient with a record at the caller's hospital.
          if (response.status === 200) {
            const keys = collectKeys(response.body).map((key) => key.toLowerCase());
            for (const forbidden of [...STAFF_FORBIDDEN_CLINICAL_KEYS, 'bloodType', 'riskLevel']) {
              expect(keys, `${role} ${forbidden}`).not.toContain(forbidden.toLowerCase());
            }
            continue;
          }
        }
        expect([401, 403, 404], `${role} ${path} -> ${String(response.status)}`).toContain(
          response.status,
        );
      }
    });
  }

  it('a doctor employed at another hospital is refused the chart (404, same as unknown)', async () => {
    const other = await get(tokens['doctorB']!, `/patients/${patient.publicId}`);
    const unknown = await get(tokens['doctorB']!, '/patients/PT-NOPE-999');
    expect(other.status).toBe(404);
    expect(unknown.status).toBe(404);
    for (const path of ['notes', 'history', 'medications', 'allergies']) {
      expect((await get(tokens['doctorB']!, `/patients/${patient.publicId}/${path}`)).status).toBe(
        404,
      );
    }
  });
});

describe('non-clinical staff surfaces withhold visit and event reasons (ADR-054 §8)', () => {
  it('the queue carries no visit reason for reception or hospital admin', async () => {
    await harness.prisma.db.queueEntry.create({
      data: {
        hospitalId: hospitalA,
        ticket: 'CRB-001',
        patientName: 'Queue Person',
        reason: SECRET,
        estimatedMinutes: 10,
      },
    });
    for (const role of ['reception', 'hospitalAdmin']) {
      const response = await get(tokens[role]!, '/administration/queue');
      expect(response.status, role).toBe(200);
      const rows = dataOf<{ ticket: string; reason: string }[]>(response);
      const row = rows.find((entry) => entry.ticket === 'CRB-001');
      expect(row, role).toBeDefined();
      expect(row!.reason, role).toBe('');
      expect(JSON.stringify(response.body)).not.toContain(SECRET);
    }
  });

  it('the appointment oversight list carries neither reason, notes nor events', async () => {
    for (const role of ['reception', 'hospitalAdmin']) {
      const response = await get(tokens[role]!, '/admin/appointments');
      expect(response.status, role).toBe(200);
      const items = dataOf<{ items: Record<string, unknown>[] }>(response).items;
      for (const item of items) {
        for (const key of ['reason', 'notes', 'events', 'cancelledReason', 'detail']) {
          expect(item, `${role} ${key}`).not.toHaveProperty(key);
        }
      }
    }
  });

  it('reception has no appointment book, so no appointment event reasons', async () => {
    expect((await get(tokens['reception']!, '/appointments')).status).toBe(404);
    expect((await get(tokens['reception']!, '/appointments/APT-ANY')).status).toBe(404);
  });
});

describe('blood type is never assumed (ADR-054 §8)', () => {
  it('patients.blood_type has no column default', async () => {
    const rows = await harness.prisma.$queryRaw<{ column_default: string | null }[]>`
      SELECT column_default FROM information_schema.columns
       WHERE table_name = 'patients' AND column_name = 'blood_type'`;
    expect(rows).toHaveLength(1);
    expect(rows[0]!.column_default).toBeNull();
  });

  it('registering a patient without a documented blood type is refused, never stored as O+', async () => {
    const before = await harness.prisma.db.patient.count({ where: { fullName: 'Unknown Group' } });
    for (const bloodType of [undefined, '', 'unknown', 'Z+']) {
      const body: Record<string, unknown> = {
        fullName: 'Unknown Group',
        dateOfBirth: '1990-01-01',
        gender: 'female',
        phone: '+20 100 000 1234',
        allergies: [],
        chronicConditions: [],
      };
      if (bloodType !== undefined) body['bloodType'] = bloodType;
      const response = await request(harness.server)
        .post(`${API}/patients`)
        .set(as(tokens['doctorA']!))
        .send(body);
      expect(response.status, String(bloodType)).toBe(422);
    }
    expect(await harness.prisma.db.patient.count({ where: { fullName: 'Unknown Group' } })).toBe(
      before,
    );
  });
});
