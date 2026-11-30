import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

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
import { createPatientRecords, destroyPatientRecords, type PatientRecord } from './support/patient-fixture';
import { body as mailBody } from './support/smtp-sink';

/**
 * Issue #77 (R-07): the hospital's IANA timezone rides on the slot list, the
 * booking response and the patient appointment list and detail, from
 * `hospitals.timezone` — not from the one platform-wide `clinicTimezone`
 * (which stays, for backward compatibility).
 */
vi.setConfig({ testTimeout: 120_000 });

const PREFIX = '/api/v1';
const PASSWORD = 'Medora123!';
const TAG = 'phtz';
const ZONE = 'Asia/Tokyo';

let harness: AuthHarness;
let records: PatientRecord[];
let doctor: { token: string; doctorId: string; hospitalId: string; employmentId: string };
let patientToken: string;

beforeAll(async () => {
  harness = await createAuthHarness('patient-hospital-timezone');
  records = await createPatientRecords(harness.prisma, TAG, 1);

  const email = testEmail('phtz-dr');
  await request(harness.server).post(`${PREFIX}/auth/register`).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const hospitalId = await fixtureHospital(harness.prisma, 'phtz');
  await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { timezone: ZONE } });
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const employment = await harness.prisma.doctorEmployment.findFirstOrThrow({
    where: { doctorId, endedAt: null },
    select: { id: true },
  });
  const doctorLogin = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email, password: PASSWORD, rememberMe: false })
    .expect(200);
  doctor = {
    token: dataOf<{ accessToken: string }>(doctorLogin).accessToken,
    doctorId,
    hospitalId,
    employmentId: employment.id,
  };

  const patientEmail = testEmail(`phtz-p-${randomUUID().slice(0, 6)}`);
  await request(harness.server).post(`${PREFIX}/auth/register`).send(registrationBody({ email: patientEmail, role: 'patient' })).expect(201);
  await request(harness.server)
    .post(`${PREFIX}/auth/verify-email`)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(patientEmail)!)) })
    .expect(204);
  const login = await request(harness.server).post(`${PREFIX}/auth/login`).send({ email: patientEmail, password: PASSWORD }).expect(200);
  patientToken = dataOf<{ accessToken: string }>(login).accessToken;
  const user = await harness.prisma.user.findUniqueOrThrow({ where: { email: patientEmail } });
  await harness.prisma.patient.update({ where: { id: records[0]!.id }, data: { userId: user.id } });
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
}, 120_000);

describe('hospital timezone on patient payloads (#77)', () => {
  it('serves the hospital zone on the slot list, booking, list and detail', async () => {
    const startsAt = new Date(Date.UTC(2031, 5, 1, 15, 0));
    const slot = await harness.prisma.publishedSlot.create({
      data: { hospitalId: doctor.hospitalId, doctorEmploymentId: doctor.employmentId, startsAt, durationMinutes: 30 },
      select: { id: true },
    });
    const auth = { Authorization: `Bearer ${patientToken}` };

    const slots = await request(harness.server)
      .get(`${PREFIX}/patient/doctors/${doctor.doctorId}/slots?from=2031-06-01T00:00:00Z&to=2031-06-10T00:00:00Z`)
      .set(auth)
      .expect(200);
    const listed = dataOf<{ id: string; hospital: { id: string; timezone: string } }[]>(slots).find((s) => s.id === slot.id);
    expect(listed?.hospital).toMatchObject({ id: doctor.hospitalId, timezone: ZONE });

    const booked = await request(harness.server)
      .post(`${PREFIX}/me/appointments`)
      .set(auth)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: slot.id, reason: 'Timezone check' })
      .expect(201);
    const detail = dataOf<{ id: string; hospital: { timezone: string } | null; clinicTimezone?: string }>(booked);
    expect(detail.hospital?.timezone).toBe(ZONE);
    // The platform-wide value stays for backward compatibility.
    expect(typeof detail.clinicTimezone).toBe('string');

    const own = await request(harness.server).get(`${PREFIX}/me/appointments/${detail.id}`).set(auth).expect(200);
    expect(dataOf<{ hospital: { timezone: string } }>(own).hospital.timezone).toBe(ZONE);

    const page = await request(harness.server).get(`${PREFIX}/me/appointments`).set(auth).expect(200);
    const items = dataOf<{ items: { id: string; hospital: { timezone: string } | null }[] }>(page).items;
    expect(items.find((a) => a.id === detail.id)?.hospital?.timezone).toBe(ZONE);

    // Patient-side outbox payload carries the hospital zone.
    const created = await harness.prisma.domainEvent.findFirstOrThrow({
      where: { topic: 'appointment.created', payload: { path: ['appointmentId'], equals: detail.id } },
      select: { payload: true },
    });
    expect(created.payload).toMatchObject({ timezone: ZONE });

    // Staff-side lifecycle events carry it too (review M2): the doctor approves.
    await request(harness.server)
      .post(`${PREFIX}/appointments/${detail.id}/approve`)
      .set('Authorization', `Bearer ${doctor.token}`)
      .expect(200);
    const staffEvents = await harness.prisma.domainEvent.findMany({
      where: { payload: { path: ['appointmentId'], equals: detail.id }, NOT: { topic: 'appointment.created' } },
      select: { topic: true, payload: true },
    });
    expect(staffEvents.length).toBeGreaterThan(0);
    for (const event of staffEvents) expect(event.payload).toMatchObject({ timezone: ZONE });
  });
});

describe('hospital isolation on patient slot surfaces (#56)', () => {
  it('lists no slot of a suspended hospital and refuses to book one', async () => {
    const slot = await harness.prisma.publishedSlot.create({
      data: {
        hospitalId: doctor.hospitalId,
        doctorEmploymentId: doctor.employmentId,
        startsAt: new Date(Date.UTC(2031, 6, 1, 15, 0)),
        durationMinutes: 30,
      },
      select: { id: true },
    });
    const auth = { Authorization: `Bearer ${patientToken}` };
    await harness.prisma.hospital.update({ where: { id: doctor.hospitalId }, data: { status: 'SUSPENDED' } });
    try {
      const slots = await request(harness.server)
        .get(`${PREFIX}/patient/doctors/${doctor.doctorId}/slots?from=2031-07-01T00:00:00Z&to=2031-07-05T00:00:00Z`)
        .set(auth)
        .expect(200);
      expect(dataOf<{ id: string }[]>(slots).map((row) => row.id)).not.toContain(slot.id);

      const attempt = await request(harness.server)
        .post(`${PREFIX}/me/appointments`)
        .set(auth)
        .set('Idempotency-Key', randomUUID())
        .send({ slotId: slot.id, reason: 'Suspended hospital' });
      expect(attempt.status).toBeGreaterThanOrEqual(400);
      expect(attempt.status).toBeLessThan(500);
    } finally {
      await harness.prisma.hospital.update({ where: { id: doctor.hospitalId }, data: { status: 'ACTIVE' } });
    }
  });
});
