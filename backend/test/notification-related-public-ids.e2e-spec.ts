import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { destroyLabFixtures, orderTest, seedDoctor, seedPatient } from './support/lab-fixture';

/**
 * `related.*Id` carries PUBLIC ids (PT-…, APT-…, LAB-…, MR-…, RX-…), never
 * row UUIDs. Resolved at read time by joining the FK'd rows, under the
 * recipient's own Row-Level Security scope — a row the recipient cannot see
 * is `null`, never a UUID.
 *
 * Destination-route authorization (an id in a notification is only a pointer)
 * is exercised at the bottom: another hospital's doctor naming a valid public
 * id gets 404, and so does an id that does not exist. The fuller isolation
 * matrices live in `patient-account-link`, `lab-orders-*` and
 * `appointments-*` specs; this file pins the notification-specific path.
 */
let harness: AuthHarness;

const FEED = '/api/v1/notifications';
const LOGIN = '/api/v1/auth/login';
const REGISTER = '/api/v1/auth/register';
const PASSWORD = 'Medora123!';
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const charts: string[] = [];
// Row-Level Security only binds the restricted runtime role
// (`npm run test:e2e:runtime-role`); the owner connection bypasses it.
const itRls = process.env['E2E_RUNTIME_DATABASE_URL'] === undefined ? it.skip : it;

let tokenA = '';
let tokenB = '';
let doctorAUserId = '';
let doctorBUserId = '';
let doctorAId = '';
let patientToken = '';
let patientUserId = '';
let ptA = '';
let ptOther = '';
const ids = {
  appointment: '',
  appointmentOther: '',
  lab: '',
  labOther: '',
  record: '',
  prescription: '',
};
const rows = {
  otherPatient: '',
  patient: '',
  appointment: '',
  appointmentOther: '',
  lab: '',
  labOther: '',
  record: '',
  prescription: '',
};

async function appointmentFor(
  patientRowId: string,
  offsetMin: number,
): Promise<{ id: string; publicId: string }> {
  const doctor = await harness.prisma.doctor.findUniqueOrThrow({
    where: { id: doctorAId },
    select: { id: true, departmentId: true },
  });
  const visitType = await harness.prisma.visitType.findUniqueOrThrow({
    where: { name: 'Consultation' },
    select: { id: true },
  });
  const seq = await harness.prisma.$queryRaw<Array<{ value: bigint }>>`
    SELECT nextval('appointment_reference_seq') AS value`;
  const publicId = `APT-${String(seq[0]?.value ?? 0n)}`;
  const row = await harness.prisma.appointment.create({
    data: {
      ...(await clinicalStampFor(harness.prisma, doctor.id, patientRowId)),
      publicId,
      patientId: patientRowId,
      doctorId: doctor.id,
      departmentId: doctor.departmentId,
      visitTypeId: visitType.id,
      startsAt: new Date(Date.now() + 86_400_000 * 30 + offsetMin * 60_000),
      durationMin: 30,
      status: 'PENDING',
      priority: 'NORMAL',
      reason: 'Fixture',
    },
    select: { id: true },
  });
  return { id: row.id, publicId };
}

async function feedOf(
  token: string,
): Promise<{ items: { related: Record<string, string | null> }[] }> {
  const res = await request(harness.server)
    .get(FEED)
    .set('Authorization', `Bearer ${token}`)
    .expect(200);
  return dataOf(res);
}

async function notifyFor(
  userId: string,
  patientRowId: string,
  fks: Record<string, string | null>,
): Promise<void> {
  const stamp = await clinicalStampFor(harness.prisma, doctorAId, patientRowId);
  await harness.prisma.db.notification.create({
    data: {
      recipientId: userId,
      title: 'Fixture',
      body: 'Fixture body',
      category: 'APPOINTMENTS',
      priority: 'NORMAL',
      kind: 'UPDATE',
      sender: 'Medora',
      hospitalId: stamp.hospitalId,
      hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
      patientId: patientRowId,
      ...fks,
    },
  });
}

beforeAll(async () => {
  harness = await createAuthHarness('notif-public-ids');

  tokenA = await seedDoctor(harness, 'npi-doctor-a', 'a');
  tokenB = await seedDoctor(harness, 'npi-doctor-b', 'b');
  const a = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { is: { email: testEmail('npi-doctor-a') } } },
    select: { id: true, userId: true },
  });
  doctorAId = a.id;
  doctorAUserId = a.userId;
  doctorBUserId = (
    await harness.prisma.user.findUniqueOrThrow({
      where: { email: testEmail('npi-doctor-b') },
      select: { id: true },
    })
  ).id;

  const mine = await seedPatient(harness, tokenA);
  const other = await seedPatient(harness, tokenA);
  ptA = mine.id;
  ptOther = other.id;
  charts.push(ptA, ptOther);
  rows.patient = (
    await harness.prisma.patient.findUniqueOrThrow({
      where: { publicId: ptA },
      select: { id: true },
    })
  ).id;
  rows.otherPatient = (
    await harness.prisma.patient.findUniqueOrThrow({
      where: { publicId: ptOther },
      select: { id: true },
    })
  ).id;

  const apt = await appointmentFor(rows.patient, 0);
  ids.appointment = apt.publicId;
  rows.appointment = apt.id;
  const aptOther = await appointmentFor(rows.otherPatient, 60);
  ids.appointmentOther = aptOther.publicId;
  rows.appointmentOther = aptOther.id;

  const order = await orderTest(harness, tokenA, ptA);
  ids.lab = order.id;
  rows.lab = (
    await harness.prisma.labOrder.findUniqueOrThrow({
      where: { publicId: order.id },
      select: { id: true },
    })
  ).id;

  const orderOther = await orderTest(harness, tokenA, ptOther);
  ids.labOther = orderOther.id;
  rows.labOther = (
    await harness.prisma.labOrder.findUniqueOrThrow({
      where: { publicId: orderOther.id },
      select: { id: true },
    })
  ).id;

  // Real-format ids from the same sequences the services use (review M2), so
  // the assertions below prove the backend output matches the clients' regexes.
  ids.record = `MR-${String(
    (
      await harness.prisma.$queryRaw<
        Array<{ value: bigint }>
      >`SELECT nextval('medical_record_reference_seq') AS value`
    )[0]?.value ?? 0n,
  )}`;
  rows.record = (
    await harness.prisma.medicalRecord.create({
      data: {
        ...(await clinicalStampFor(harness.prisma, doctorAId, rows.patient)),
        publicId: ids.record,
        patientId: rows.patient,
        doctorId: doctorAId,
        visitDate: new Date(),
        visitType: 'Consultation',
        chiefComplaint: 'Fixture',
        historyOfPresentIllness: 'n/a',
        physicalExamination: 'n/a',
      },
      select: { id: true },
    })
  ).id;

  const medication = await harness.prisma.medication.findFirstOrThrow({ select: { id: true } });
  ids.prescription = `RX-${String(
    (
      await harness.prisma.$queryRaw<
        Array<{ value: bigint }>
      >`SELECT nextval('prescription_reference_seq') AS value`
    )[0]?.value ?? 0n,
  )}`;
  rows.prescription = (
    await harness.prisma.prescription.create({
      data: {
        ...(await clinicalStampFor(harness.prisma, doctorAId, rows.patient)),
        publicId: ids.prescription,
        patientId: rows.patient,
        medicationId: medication.id,
        prescribingDoctorId: doctorAId,
        strength: '5 mg',
        dosage: '1 tablet',
        frequency: 'Once daily',
        route: 'ORAL',
        durationDays: 30,
        quantity: 30,
        instructions: 'As directed.',
        status: 'ACTIVE',
        signedAt: new Date(),
        startDate: new Date('2026-09-01'),
        endDate: new Date('2026-10-01'),
      },
      select: { id: true },
    })
  ).id;

  // A linked patient account (test-only link; ADR-048 links via staff in production).
  const email = testEmail('npi-patient');
  await request(harness.server)
    .post(REGISTER)
    .send(registrationBody({ email, role: 'patient' }))
    .expect(201);
  await markVerified(harness.prisma, email);
  patientUserId = (
    await harness.prisma.db.user.findUniqueOrThrow({ where: { email }, select: { id: true } })
  ).id;
  await harness.prisma.db.patient.update({
    where: { publicId: ptA },
    data: { userId: patientUserId },
  });
  patientToken = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post(LOGIN)
      .send({ email, password: PASSWORD, rememberMe: false })
      .expect(200),
  ).accessToken;
}, 180_000);

beforeEach(async () => {
  await harness.prisma.db.notification.deleteMany({
    where: { recipientId: { in: [doctorAUserId, doctorBUserId, patientUserId] } },
  });
});

afterAll(async () => {
  if (harness === undefined) return;
  await harness.prisma.db.notification.deleteMany({
    where: { recipientId: { in: [doctorAUserId, doctorBUserId, patientUserId] } },
  });
  await harness.prisma.db.patient.updateMany({ where: { publicId: ptA }, data: { userId: null } });
  await harness.prisma.prescription.deleteMany({ where: { id: rows.prescription } });
  await harness.prisma.medicalRecord.deleteMany({ where: { id: rows.record } });
  await harness.prisma.appointment.deleteMany({
    where: { id: { in: [rows.appointment, rows.appointmentOther] } },
  });
  await destroyLabFixtures(harness, charts);
  await harness.reset();
  await harness.close();
});

describe('notification related ids are public ids', () => {
  it('serializes every related type as its public id, with no UUID anywhere', async () => {
    await notifyFor(doctorAUserId, rows.patient, {
      patientId: rows.patient,
      appointmentId: rows.appointment,
      labOrderId: rows.lab,
      recordId: rows.record,
      prescriptionId: rows.prescription,
    });

    const page = await feedOf(tokenA);
    const related = page.items[0]!.related;

    expect(related).toEqual({
      patientId: ptA,
      appointmentId: ids.appointment,
      labOrderId: ids.lab,
      recordId: ids.record,
      prescriptionId: ids.prescription,
    });
    expect(related['patientId']).toMatch(/^PT-/);
    expect(related['appointmentId']).toMatch(/^APT-/);
    expect(related['labOrderId']).toMatch(/^LAB-/);
    expect(related['recordId']).toMatch(/^MR-/);
    expect(related['prescriptionId']).toMatch(/^RX-/);
    // The exact shapes the web drawer and the patient app accept (^PREFIX-\d{1,12}$).
    // The patient fixture uses a lettered handle, so PT- is checked by prefix above.
    expect(related['appointmentId']).toMatch(/^APT-\d{1,12}$/);
    expect(related['labOrderId']).toMatch(/^LAB-\d{1,12}$/);
    expect(related['recordId']).toMatch(/^MR-\d{1,12}$/);
    expect(related['prescriptionId']).toMatch(/^RX-\d{1,12}$/);
    expect(JSON.stringify(page.items[0]!.related)).not.toMatch(UUID);
    for (const row of Object.values(rows)) expect(JSON.stringify(page)).not.toContain(row);
  });

  it('projects a soft-deleted related row as null, never its stale public id (review L1)', async () => {
    await notifyFor(doctorAUserId, rows.patient, {
      patientId: rows.patient,
      appointmentId: rows.appointment,
    });
    await harness.prisma.appointment.update({
      where: { id: rows.appointment },
      data: { deletedAt: new Date() },
    });
    try {
      const related = (await feedOf(tokenA)).items[0]!.related;
      expect(related['appointmentId']).toBeNull();
      expect(related['patientId']).toBe(ptA);
    } finally {
      await harness.prisma.appointment.update({
        where: { id: rows.appointment },
        data: { deletedAt: null },
      });
    }
  });

  it('yields null for a type the notification does not point at', async () => {
    await notifyFor(doctorAUserId, rows.patient, { appointmentId: rows.appointment });
    const related = (await feedOf(tokenA)).items[0]!.related;
    expect(related).toEqual({
      patientId: ptA,
      appointmentId: ids.appointment,
      labOrderId: null,
      recordId: null,
      prescriptionId: null,
    });
  });

  it('gives a patient-scope recipient APT-… for their own appointment, or null — never a UUID', async () => {
    await notifyFor(patientUserId, rows.patient, {
      patientId: rows.patient,
      appointmentId: rows.appointment,
      labOrderId: rows.lab,
    });
    const page = await feedOf(patientToken);
    expect(page.items[0]!.related['appointmentId']).toBe(ids.appointment);
    // Their own order, through the view: a patient cannot read `lab_orders` (#236).
    expect(page.items[0]!.related['labOrderId']).toBe(ids.lab);
    expect(page.items[0]!.related['patientId']).toBe(ptA);
    expect(JSON.stringify(page.items[0]!.related)).not.toMatch(UUID);
  });

  itRls(
    "returns null, not a UUID, for a related row the patient cannot see (another patient's appointment or lab order)",
    async () => {
      // The database requires a notification's targets to share its patient, so
      // the "other" scope is the other patient's whole chart.
      await notifyFor(patientUserId, rows.otherPatient, {
        appointmentId: rows.appointmentOther,
        labOrderId: rows.labOther,
      });
      const page = await feedOf(patientToken);
      expect(page.items[0]!.related['appointmentId']).toBeNull();
      expect(page.items[0]!.related['labOrderId']).toBeNull();
      expect(JSON.stringify(page)).not.toContain(ids.labOther);
      expect(page.items[0]!.related['patientId']).toBeNull();
      expect(JSON.stringify(page.items[0]!.related)).not.toMatch(UUID);
      expect(JSON.stringify(page)).not.toContain(ids.appointmentOther);
    },
  );

  itRls("does not let another hospital's doctor resolve a public id through the feed", async () => {
    await notifyFor(doctorBUserId, rows.patient, {
      patientId: rows.patient,
      appointmentId: rows.appointment,
      labOrderId: rows.lab,
      recordId: rows.record,
      prescriptionId: rows.prescription,
    });
    const page = await feedOf(tokenB);
    expect(page.items[0]!.related).toEqual({
      patientId: null,
      appointmentId: null,
      labOrderId: null,
      recordId: null,
      prescriptionId: null,
    });
    expect(JSON.stringify(page.items[0]!.related)).not.toMatch(UUID);
  });
});

describe('destination routes resolve public ids under their own authorization', () => {
  const get = (token: string, path: string) =>
    request(harness.server).get(`/api/v1${path}`).set('Authorization', `Bearer ${token}`);

  it("hides another hospital's resources from an unauthorized doctor, and a missing id is a safe 404", async () => {
    for (const path of [
      `/patients/${ptA}`,
      `/appointments/${ids.appointment}`,
      `/lab-orders/${ids.lab}`,
      `/medical-records/${ids.record}`,
      `/prescriptions/${ids.prescription}`,
    ]) {
      expect((await get(tokenB, path)).status, `${path} as outsider`).toBe(404);
    }
    for (const path of [
      '/patients/PT-NOPE999',
      '/appointments/APT-999999999',
      '/lab-orders/LAB-999999999',
      '/medical-records/MR-999999999',
      '/prescriptions/RX-999999999',
    ]) {
      expect((await get(tokenA, path)).status, `${path} missing`).toBe(404);
    }
  });

  it('serves the owning doctor the same public ids', async () => {
    for (const path of [
      `/patients/${ptA}`,
      `/appointments/${ids.appointment}`,
      `/lab-orders/${ids.lab}`,
      `/medical-records/${ids.record}`,
      `/prescriptions/${ids.prescription}`,
    ]) {
      expect((await get(tokenA, path)).status, path).toBe(200);
    }
  });
});
