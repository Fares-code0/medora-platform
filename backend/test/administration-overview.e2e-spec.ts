/**
 * #536 — the values of `GET /administration/overview`, as the role the API
 * runs as. Row-Level Security hides appointments, queue and waiting-room rows
 * from a Platform Admin's own scope, so the figures built on them read 0.
 *
 * The figures cover every hospital, and other files write the same tables at
 * the same time. So the same figures are counted by the owner before and after
 * the request, and compared when nothing moved in between.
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

interface Overview {
  todaysPatients: number;
  todaysAppointments: number;
  waiting: number;
  queueLength: number;
  completed: number;
  cancelled: number;
  doctorUtilization: number;
  averageWaitingMinutes: number;
  clinicOccupancy: number;
  hourlyActivity: number[];
  range: { from: string; to: string };
}

let harness: AuthHarness;
let platformToken = '';
let patients: PatientRecord[] = [];
const hospitals: string[] = [];

const share = (part: number, whole: number): number => (whole === 0 ? 0 : Math.round((part / whole) * 1000) / 10);

/** The documented figures, counted row by row on the owner's connection. */
async function expected(now: Date): Promise<Overview> {
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const to = new Date(from.getTime() + DAY_MS);
  const db = harness.prisma.db;
  const [today, waiting, queueLength, doctors, rooms] = await Promise.all([
    db.appointment.findMany({
      where: { startsAt: { gte: from, lt: to } },
      select: { patientId: true, doctorId: true, status: true, startsAt: true },
    }),
    db.waitingRoomEntry.findMany({ where: { status: 'WAITING' }, select: { checkedInAt: true } }),
    db.queueEntry.count(),
    db.doctor.count(),
    db.room.findMany({ select: { status: true } }),
  ]);
  const minutes = waiting.map((row) => (now.getTime() - row.checkedInAt.getTime()) / 60_000);
  const hourlyActivity = Array.from(
    { length: 24 },
    (_, hour) => today.filter((row) => row.startsAt.getUTCHours() === hour).length,
  );
  return {
    todaysPatients: new Set(today.map((row) => row.patientId)).size,
    todaysAppointments: today.length,
    waiting: waiting.length,
    queueLength,
    completed: today.filter((row) => row.status === 'COMPLETED').length,
    cancelled: today.filter((row) => row.status === 'CANCELLED').length,
    doctorUtilization: share(new Set(today.map((row) => row.doctorId)).size, doctors),
    averageWaitingMinutes:
      minutes.length === 0 ? 0 : Math.round(minutes.reduce((sum, value) => sum + value, 0) / minutes.length),
    clinicOccupancy: share(rooms.filter((room) => room.status === 'OCCUPIED').length, rooms.length),
    hourlyActivity,
    range: { from: from.toISOString(), to: to.toISOString() },
  };
}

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
  it('answers the true figure in every field, across hospitals', async () => {
    let answered: Overview | undefined;
    let before: Overview | undefined;
    let after: Overview | undefined;
    const still = (figures: Overview | undefined) => JSON.stringify({ ...figures, averageWaitingMinutes: null });

    for (let attempt = 0; attempt < 20 && (before === undefined || still(before) !== still(after)); attempt += 1) {
      before = await expected(new Date());
      answered = dataOf<Overview>(
        await request(harness.server).get('/api/v1/administration/overview').set(as(platformToken)).expect(200),
      );
      after = await expected(new Date());
    }

    expect(still(before), 'the tables never stood still').toBe(still(after));
    expect(still(answered)).toBe(still(before));
    // The one figure that grows with the clock.
    expect(answered!.averageWaitingMinutes).toBeGreaterThanOrEqual(before!.averageWaitingMinutes);
    expect(answered!.averageWaitingMinutes).toBeLessThanOrEqual(after!.averageWaitingMinutes);

    // The fixture alone puts every figure above zero.
    expect(answered!.todaysAppointments).toBeGreaterThanOrEqual(6);
    expect(answered!.todaysPatients).toBeGreaterThanOrEqual(2);
    expect(answered!.completed).toBeGreaterThanOrEqual(2);
    expect(answered!.cancelled).toBeGreaterThanOrEqual(2);
    expect(answered!.waiting).toBeGreaterThanOrEqual(2);
    expect(answered!.queueLength).toBeGreaterThanOrEqual(2);
    expect(answered!.doctorUtilization).toBeGreaterThan(0);
    expect(answered!.clinicOccupancy).toBeGreaterThan(0);
    expect(answered!.hourlyActivity[9]).toBeGreaterThanOrEqual(2);
  });
});
