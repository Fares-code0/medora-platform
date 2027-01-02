/**
 * #536 — `GET /administration/overview` answers every figure as not available.
 *
 * The figures describe every hospital together, and no read of that kind is
 * approved (owner decision, 2026-12-31). Two hospitals with work today stand
 * behind the request, so a figure that was counted could not pass for one that
 * was not: it would be a number. The expected answer is one literal, so it is
 * the same for the owner role, which bypasses Row-Level Security, and for the
 * runtime role (`npm run test:e2e:runtime-role`).
 */

import { randomUUID } from 'node:crypto';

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
} from './support/auth-app';
import { as, cleanupAdmins, seedAdminToken } from './support/hospital-admin-fixture';
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';

const TAG = 'ov536';
const DAY_MS = 86_400_000;

let harness: AuthHarness;
let platformToken = '';
let patients: PatientRecord[] = [];
const hospitals: string[] = [];

beforeAll(async () => {
  harness = await createAuthHarness('admin-overview');
  await destroyPatientRecords(harness.prisma, TAG);
  platformToken = (await seedAdminToken(harness, 'ov-platform', { platform: true })).token;
  patients = await createPatientRecords(harness.prisma, TAG, 2);
  const departmentId = (await harness.prisma.department.findUniqueOrThrow({ where: { name: 'Cardiology' } })).id;
  const visitTypeId = (await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } })).id;
  const midnight = Math.floor(Date.now() / DAY_MS) * DAY_MS;

  // Two hospitals, each with a completed, a cancelled and a confirmed
  // appointment today, one patient waiting, one queued and one room in use.
  for (const [index, patient] of patients.entries()) {
    const key = `${TAG}${index}`;
    const hospitalId = await fixtureHospital(harness.prisma, key);
    hospitals.push(hospitalId);
    const email = testEmail(`${key}-doctor`);
    await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
    await markVerified(harness.prisma, email);
    const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
    const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({ where: { doctorId, endedAt: null } });
    const record = await harness.prisma.hospitalMedicalRecord.create({ data: { patientId: patient.id, hospitalId } });
    const placed = { hospitalId, patientId: patient.id };
    for (const [slot, status] of (['COMPLETED', 'CANCELLED', 'CONFIRMED'] as const).entries()) {
      await harness.prisma.appointment.create({
        data: {
          ...placed,
          publicId: `APT-${randomUUID().slice(0, 12)}`,
          doctorId,
          hospitalMedicalRecordId: record.id,
          doctorEmploymentId: employment.id,
          visitTypeId,
          departmentId,
          startsAt: new Date(midnight + (9 + slot) * 3_600_000),
          status,
          reason: 'Fixture',
          ...(status === 'CANCELLED' ? { cancelledReason: 'Fixture' } : {}),
        },
      });
    }
    await harness.prisma.waitingRoomEntry.create({
      data: { ...placed, patientName: 'Fixture', area: 'Lobby', checkedInAt: new Date(Date.now() - 30 * 60_000) },
    });
    await harness.prisma.queueEntry.create({
      data: { ...placed, ticket: 'OV-1', patientName: 'Fixture', reason: 'Fixture', estimatedMinutes: 10 },
    });
    await harness.prisma.room.create({
      data: { hospitalId, departmentId, name: `Room ${key}`, kind: 'CONSULTATION', status: 'OCCUPIED', capacity: 1 },
    });
  }
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  const where = { hospitalId: { in: hospitals } };
  await harness.prisma.queueEntry.deleteMany({ where });
  await harness.prisma.waitingRoomEntry.deleteMany({ where });
  await harness.prisma.room.deleteMany({ where });
  await harness.prisma.appointment.deleteMany({ where });
  await destroyPatientRecords(harness.prisma, TAG);
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.close();
});

describe('GET /administration/overview (#536)', () => {
  it('answers no figure, neither a count nor a zero, and lists every one as unavailable', async () => {
    const counted = await harness.prisma.db.appointment.count({ where: { hospitalId: { in: hospitals } } });
    expect(counted, 'the fixture has work to hide').toBe(6);

    const before = Date.now();
    const answered = dataOf<Record<string, unknown>>(
      await request(harness.server).get('/api/v1/administration/overview').set(as(platformToken)).expect(200),
    );
    const { range, ...rest } = answered;

    expect(rest).toEqual({
      todaysPatients: null,
      todaysAppointments: null,
      waiting: null,
      queueLength: null,
      completed: null,
      cancelled: null,
      doctorUtilization: null,
      averageWaitingMinutes: null,
      clinicOccupancy: null,
      hourlyActivity: null,
      unavailable: [
        'todaysPatients',
        'todaysAppointments',
        'waiting',
        'queueLength',
        'completed',
        'cancelled',
        'doctorUtilization',
        'averageWaitingMinutes',
        'clinicOccupancy',
        'hourlyActivity',
      ],
      unavailableReason: 'cross_hospital_figures_not_approved',
    });

    // The current UTC day, which either side of midnight may have been.
    const dayOf = (at: number) => ({
      from: new Date(Math.floor(at / DAY_MS) * DAY_MS).toISOString(),
      to: new Date(Math.floor(at / DAY_MS) * DAY_MS + DAY_MS).toISOString(),
    });
    expect([dayOf(before), dayOf(Date.now())]).toContainEqual(range);
  });
});
