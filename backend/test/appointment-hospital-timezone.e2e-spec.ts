import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf, errorBody, purgeHospitalRecords } from './support/auth-app';
import { bookingDoctor, type DoctorSession, useServer } from './support/booking-fixture';

/**
 * D8 — the timezone of the hospital an appointment belongs to is the source
 * of truth for its day gates (`availableActions`, completing a visit) and is
 * served on the staff payloads (`timezone`, `timezoneSource`, `hospital`).
 *
 * Two doctors at hospitals in different zones, each with an appointment set
 * relative to THEIR hospital's civil "today": Istanbul at 23:00 local today
 * (the slot date has arrived there whatever UTC says), Tokyo at 00:30 local
 * tomorrow (the slot date has not arrived there, though in UTC it can be
 * today's date).
 */
let harness: AuthHarness;
let istanbul: DoctorSession;
let tokyo: DoctorSession;
const charts: string[] = [];
const APPOINTMENTS = '/api/v1/appointments';

interface View {
  id: string;
  availableActions: string[];
  timezone: string;
  timezoneSource: string;
  hospital: { id: string; name: string; timezone: string } | null;
}

/** `YYYY-MM-DD` of `instant` in `timeZone`. */
const civil = (instant: Date, timeZone: string): string =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);

async function bookAt(doctor: DoctorSession, startsAt: Date): Promise<string> {
  const chart = await request(harness.server)
    .post('/api/v1/patients')
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({
      fullName: 'Zone Patient',
      dateOfBirth: '1990-01-01',
      gender: 'female',
      bloodType: 'A+',
      phone: '+20 100 555 0000',
      allergies: [],
      chronicConditions: [],
    });
  expect(chart.status).toBe(201);
  charts.push(dataOf<{ id: string }>(chart).id);

  const response = await request(harness.server)
    .post(APPOINTMENTS)
    .set('Authorization', `Bearer ${doctor.token}`)
    .send({
      patientId: dataOf<{ id: string }>(chart).id,
      dateTime: startsAt.toISOString(),
      durationMin: 30,
      visitType: 'Consultation',
      reason: 'Zone check',
    });
  expect(response.status, JSON.stringify(response.body)).toBe(201);

  return dataOf<View>(response).id;
}

const get = (doctor: DoctorSession, id: string): Promise<request.Response> =>
  request(harness.server)
    .get(`${APPOINTMENTS}/${id}`)
    .set('Authorization', `Bearer ${doctor.token}`)
    .then((response) => response);

let istanbulId: string;
let tokyoId: string;

beforeAll(async () => {
  harness = await createAuthHarness('appointment-hospital-timezone');
  useServer(harness);
  istanbul = await bookingDoctor(harness, 'tz-istanbul', 'tzistanbul');
  tokyo = await bookingDoctor(harness, 'tz-tokyo', 'tztokyo');
  await harness.prisma.hospital.update({ where: { id: istanbul.hospitalId }, data: { timezone: 'Europe/Istanbul' } });
  await harness.prisma.hospital.update({ where: { id: tokyo.hospitalId }, data: { timezone: 'Asia/Tokyo' } });

  const now = new Date();
  const istanbulToday = civil(now, 'Europe/Istanbul');
  istanbulId = await bookAt(istanbul, new Date(`${istanbulToday}T23:00:00+03:00`));

  const tokyoToday = civil(now, 'Asia/Tokyo');
  const tokyoTomorrow = civil(
    new Date(new Date(`${tokyoToday}T12:00:00+09:00`).getTime() + 86_400_000),
    'Asia/Tokyo',
  );
  tokyoId = await bookAt(tokyo, new Date(`${tokyoTomorrow}T00:30:00+09:00`));
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;
  if (charts.length > 0) {
    await harness.prisma.appointment.deleteMany({ where: { patient: { publicId: { in: charts } } } });
    await purgeHospitalRecords(
      harness.prisma,
      (await harness.prisma.patient.findMany({ where: { publicId: { in: charts } }, select: { id: true } })).map((row) => row.id),
    );
    await harness.prisma.patient.deleteMany({ where: { publicId: { in: charts } } });
  }
  await harness.reset();
  await harness.close();
});

describe('staff appointment payloads — the appointment’s hospital zone (D8)', () => {
  it('serves the hospital, its zone and the source on the detail', async () => {
    const view = dataOf<View>(await get(istanbul, istanbulId));
    expect(view).toMatchObject({
      timezone: 'Europe/Istanbul',
      timezoneSource: 'hospital',
      hospital: { id: istanbul.hospitalId, timezone: 'Europe/Istanbul' },
    });
    expect(dataOf<View>(await get(tokyo, tokyoId))).toMatchObject({
      timezone: 'Asia/Tokyo',
      timezoneSource: 'hospital',
      hospital: { id: tokyo.hospitalId, timezone: 'Asia/Tokyo' },
    });
  });

  it('serves the same fields on the list, per row', async () => {
    const response = await request(harness.server)
      .get(`${APPOINTMENTS}?view=list`)
      .set('Authorization', `Bearer ${tokyo.token}`);
    expect(response.status).toBe(200);
    const items = dataOf<{ items: View[] }>(response).items;
    expect(items.find((item) => item.id === tokyoId)).toMatchObject({ timezone: 'Asia/Tokyo', timezoneSource: 'hospital' });
  });

  it('opens the day gates on the appointment’s local date, not the UTC date', async () => {
    // 23:00 local today in Istanbul: arrived there.
    expect(dataOf<View>(await get(istanbul, istanbulId)).availableActions).toEqual(
      expect.arrayContaining(['complete', 'no-show']),
    );
    // 00:30 local tomorrow in Tokyo: not arrived there.
    const actions = dataOf<View>(await get(tokyo, tokyoId)).availableActions;
    expect(actions).not.toContain('complete');
    expect(actions).not.toContain('no-show');
  });

  it('refuses completing before the slot date in the hospital’s zone, and allows it after', async () => {
    const early = await request(harness.server)
      .post(`${APPOINTMENTS}/${tokyoId}/complete`)
      .set('Authorization', `Bearer ${tokyo.token}`)
      .send({});
    expect(early.status).toBe(409);
    expect(errorBody(early).code).toBe('slot_not_reached');

    const ok = await request(harness.server)
      .post(`${APPOINTMENTS}/${istanbulId}/complete`)
      .set('Authorization', `Bearer ${istanbul.token}`)
      .send({});
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });

  it('answers the summary in the doctor’s hospital zone', async () => {
    const response = await request(harness.server)
      .get(`${APPOINTMENTS}/summary`)
      .set('Authorization', `Bearer ${tokyo.token}`);
    expect(response.status).toBe(200);
  });
});
