import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, purgeHospitalRecords } from './support/auth-app';
import { bookingDoctor, type DoctorSession, useServer } from './support/booking-fixture';
import { FUTURE_MONDAY } from './support/future-dates';

/**
 * D8 — the weekly grid is the wall clock of the hospital the doctor is
 * employed at: `GET/PUT /me/availability` serve that hospital's zone
 * (`clinicTimezone`, kept for compatibility, plus `timezoneSource`), and the
 * stranded-appointment report is computed in it.
 */
let harness: AuthHarness;
let doctor: DoctorSession;
let chart: string;
const AVAILABILITY = '/api/v1/me/availability';
/** A Monday. 02:00Z is 11:00 in Tokyo (UTC+9), and 02:00 in UTC. */
const MONDAY_0200Z = `${FUTURE_MONDAY}T02:00:00.000Z`;

const week = (open: Record<string, { start: string; end: string }>): unknown[] =>
  ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => ({
    weekday,
    open: weekday in open,
    windows: weekday in open ? [open[weekday]] : [],
    breaks: [],
  }));

const put = (body: unknown): Promise<request.Response> =>
  request(harness.server)
    .put(AVAILABILITY)
    .set('Authorization', `Bearer ${doctor.token}`)
    .send(body as object)
    .then((response) => response);

beforeAll(async () => {
  harness = await createAuthHarness('availability-hospital-timezone');
  useServer(harness);
  doctor = await bookingDoctor(harness, 'avail-tokyo', 'availtokyo');
  await harness.prisma.hospital.update({ where: { id: doctor.hospitalId }, data: { timezone: 'Asia/Tokyo' } });
}, 60_000);

afterAll(async () => {
  if (harness === undefined) return;
  if (chart !== undefined) {
    await harness.prisma.appointment.deleteMany({ where: { patient: { publicId: chart } } });
    const patient = await harness.prisma.patient.findUnique({ where: { publicId: chart }, select: { id: true } });
    if (patient !== null) await purgeHospitalRecords(harness.prisma, [patient.id]);
    await harness.prisma.patient.deleteMany({ where: { publicId: chart } });
  }
  await harness.reset();
  await harness.close();
});

describe('/me/availability — the hospital zone (D8)', () => {
  it('serves the hospital’s zone and its source', async () => {
    const response = await request(harness.server).get(AVAILABILITY).set('Authorization', `Bearer ${doctor.token}`);
    expect(response.status).toBe(200);
    expect(dataOf<{ clinicTimezone: string; timezoneSource: string }>(response)).toMatchObject({
      clinicTimezone: 'Asia/Tokyo',
      timezoneSource: 'hospital',
    });
  });

  it('detects stranded appointments against the hospital’s clock, not UTC', async () => {
    expect(
      (await put({ week: week({ Mon: { start: '09:00', end: '17:00' } }), defaultDurationMin: 30, bufferMin: 0 })).status,
    ).toBe(200);

    const patient = await request(harness.server)
      .post('/api/v1/patients')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({
        fullName: 'Tokyo Patient',
        dateOfBirth: '1990-01-01',
        gender: 'female',
        bloodType: 'A+',
        phone: '+20 100 555 0001',
        allergies: [],
        chronicConditions: [],
      });
    chart = dataOf<{ id: string }>(patient).id;
    const booked = await request(harness.server)
      .post('/api/v1/appointments')
      .set('Authorization', `Bearer ${doctor.token}`)
      .send({ patientId: chart, dateTime: MONDAY_0200Z, durationMin: 30, visitType: 'Consultation', reason: 'Zone check' });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);

    // 11:00 Tokyo is inside 09:00-17:00: nothing stranded (read in UTC, 02:00 would be).
    const same = await put({ week: week({ Mon: { start: '09:00', end: '17:00' } }), defaultDurationMin: 30, bufferMin: 0 });
    expect(dataOf<{ stranded: unknown[]; clinicTimezone: string }>(same)).toMatchObject({
      stranded: [],
      clinicTimezone: 'Asia/Tokyo',
    });

    // Shortened to 13:00-17:00 Tokyo: now stranded.
    const shorter = await put({ week: week({ Mon: { start: '13:00', end: '17:00' } }), defaultDurationMin: 30, bufferMin: 0 });
    expect(dataOf<{ stranded: unknown[] }>(shorter).stranded).toHaveLength(1);
  });
});
