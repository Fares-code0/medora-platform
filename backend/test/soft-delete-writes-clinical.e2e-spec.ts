import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { PrescriptionRepository } from '../src/modules/pharmacy/repositories/prescription.repository';

/**
 * #280 — the clinical compare-and-set writes ignore removed rows.
 *
 * A discarded draft keeps `status = DRAFT` and gains `deleted_at`, so the
 * signature's `UPDATE … WHERE status = 'DRAFT'` matched it: the signature
 * landed, and with it a timeline event and a current-medication row for a
 * prescription the doctor had thrown away. The service reads the draft
 * first, so this is a race rather than a request an HTTP client can make
 * — which is why the repository is driven directly.
 */
let harness: AuthHarness;
let repository: PrescriptionRepository;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PATIENTS = '/api/v1/patients';
const PASSWORD = 'Medora123!';

interface SessionPayload {
  accessToken: string;
}

const createdCharts: string[] = [];
let amoxilId = '';

async function seedDoctor(local: string): Promise<{ token: string; doctorId: string }> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  // Clinical standing at the fixture hospital (§2.6, DR-05).
  await makeClinicalDoctor(harness.prisma, email);

  const token = dataOf<SessionPayload>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const me = dataOf<{ doctor: { id: string } | null }>(
    await request(harness.server).get('/api/v1/me/profile').set('Authorization', `Bearer ${token}`),
  );
  // `/me/profile` nests the practitioner under `doctor`; it has no
  // top-level `id`. This lookup used to read `me.id`, which is undefined,
  // and Prisma drops an undefined filter — so it matched whichever doctor
  // the shared table returned first, and the prescriptions below were
  // written against another suite's doctor, failing that suite's teardown
  // on `prescriptions_prescribing_doctor_id_fkey`.
  if (me.doctor === null) throw new Error('The signed-in account has no doctor profile');
  const doctor = { id: me.doctor.id };

  return { token, doctorId: doctor.id };
}

async function seedPatient(token: string): Promise<{ publicId: string; id: string }> {
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${token}`)
    .send({
      fullName: 'Layla Morsi',
      dateOfBirth: '1988-04-12',
      gender: 'female',
      bloodType: 'A+',
      phone: '+20 100 777 1234',
      allergies: [],
      chronicConditions: [],
    });

  expect(response.status).toBe(201);
  const publicId = dataOf<{ id: string }>(response).id;
  createdCharts.push(publicId);

  const patient = await harness.prisma.patient.findFirstOrThrow({
    where: { publicId },
    select: { id: true },
  });

  return { publicId, id: patient.id };
}


beforeAll(async () => {
  harness = await createAuthHarness('sd-writes-rx');
  repository = harness.app.get(PrescriptionRepository);
  amoxilId = (
    await harness.prisma.medication.findFirstOrThrow({
      where: { name: 'Amoxil' },
      select: { id: true },
    })
  ).id;
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;

  if (createdCharts.length > 0) {
    await harness.prisma.patientMedication.deleteMany({
      where: { patient: { publicId: { in: createdCharts } } },
    });
    await harness.prisma.prescription.deleteMany({
      where: { patient: { publicId: { in: createdCharts } } },
    });
    const rows = await harness.prisma.patient.findMany({
      where: { publicId: { in: createdCharts } },
      select: { id: true },
    });
    await purgeHospitalRecords(
      harness.prisma,
      rows.map((row) => row.id),
    );
    await harness.prisma.patient.deleteMany({ where: { publicId: { in: createdCharts } } });
  }

  await harness.reset();
  await harness.close();
});

async function draft(patientId: string, doctorId: string, removed: boolean): Promise<string> {
  const created = await harness.prisma.prescription.create({
    data: {
      publicId: `RX-W${String(Date.now() % 1_000_000)}${removed ? 'r' : 'l'}`,
      patientId,
      medicationId: amoxilId,
      prescribingDoctorId: doctorId,
      strength: '500 mg',
      dosage: '1 capsule',
      frequency: 'Three times daily',
      route: 'ORAL',
      durationDays: 7,
      quantity: 21,
      instructions: 'Take with food.',
      status: 'DRAFT',
      startDate: new Date('2031-06-01'),
      endDate: new Date('2031-06-08'),
      ...(removed ? { deletedAt: new Date() } : {}),
    },
    select: { id: true },
  });

  return created.id;
}

const signInput = (prescriptionId: string, patientId: string, doctorId: string) => ({
  prescriptionId,
  to: 'ACTIVE' as const,
  actorId: 'not-a-uuid',
  actorName: 'Synthetic Doctor',
  warnings: [],
  acknowledgedIds: [],
  acknowledgmentReason: null,
  refillsAllowed: 0,
  signedAt: new Date('2031-06-01T09:00:00.000Z'),
  medicationName: 'Amoxil',
  dosage: '1 capsule',
  frequency: 'Three times daily',
  patientId,
  prescribingDoctorId: doctorId,
  startDate: new Date('2031-06-01'),
  endDate: new Date('2031-06-08'),
  recordId: null,
  instructions: 'Take with food.',
});

describe('PrescriptionRepository.signWithin', () => {
  it('signs a live draft, and refuses a discarded one without writing anything', async () => {
    const { token, doctorId } = await seedDoctor('sdw-rx');
    const patient = await seedPatient(token);

    const live = await draft(patient.id, doctorId, false);
    const signed = await harness.prisma.$transaction((tx) =>
      repository.signWithin(tx, signInput(live, patient.id, doctorId)),
    );
    expect(signed).not.toBeNull();

    const discarded = await draft(patient.id, doctorId, true);
    const refused = await harness.prisma.$transaction((tx) =>
      repository.signWithin(tx, signInput(discarded, patient.id, doctorId)),
    );
    expect(refused).toBeNull();

    const row = await harness.prisma.prescription.findUniqueOrThrow({
      where: { id: discarded },
      select: { status: true, signedAt: true },
    });
    expect(row.status).toBe('DRAFT');
    expect(row.signedAt).toBeNull();
    expect(
      await harness.prisma.patientMedication.count({ where: { prescriptionId: discarded } }),
    ).toBe(0);
    expect(
      await harness.prisma.prescriptionTimelineEvent.count({ where: { prescriptionId: discarded } }),
    ).toBe(0);
  });
});
