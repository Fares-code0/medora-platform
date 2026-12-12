import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  purgeHospitalRecords,
  registrationBody,
  testEmail,
} from './support/auth-app';

/**
 * #280 — a removed patient-chart row answers 404 to an edit or a second
 * removal, and the hidden row is left exactly as it was.
 *
 * The soft-delete extension filters reads only, so each of these writes
 * used to match a removed row by id and answer 200/204 (PR #279 found the
 * allergy instance). Every case also proves the live row still behaves.
 */
let harness: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const PATIENTS = '/api/v1/patients';
const PASSWORD = 'Medora123!';

const createdCharts: string[] = [];

interface PatientRef {
  id: string;
}

async function seedDoctor(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, 'a'));

  const response = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: PASSWORD, rememberMe: false });

  return dataOf<{ accessToken: string }>(response).accessToken;
}

async function createPatient(token: string): Promise<string> {
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${token}`)
    .send({
      fullName: 'Synthetic Chart',
      dateOfBirth: '1988-04-12',
      gender: 'female',
      bloodType: 'A+',
      phone: '+20 100 777 1234',
      allergies: [],
      chronicConditions: [],
    });
  expect(response.status).toBe(201);

  const { id } = dataOf<PatientRef>(response);
  createdCharts.push(id);

  return id;
}

async function clearCharts(): Promise<void> {
  if (harness === undefined || createdCharts.length === 0) return;

  await purgeHospitalRecords(
    harness.prisma,
    (
      await harness.prisma.patient.findMany({
        where: { publicId: { in: createdCharts } },
        select: { id: true },
      })
    ).map((row) => row.id),
  );
  await harness.prisma.patient.deleteMany({ where: { publicId: { in: createdCharts } } });
  createdCharts.length = 0;
}

beforeAll(async () => {
  harness = await createAuthHarness('sd-writes-patients');
}, 60_000);

afterAll(async () => {
  await clearCharts();
  await harness.reset();
  await harness.close();
});

beforeEach(async () => {
  await clearCharts();
  await harness.reset();
});

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });

describe('clinical alert (PATCH …/alerts/:alertId)', () => {
  it('edits a live alert, and answers 404 for a removed one without touching it', async () => {
    const token = await seedDoctor('alert');
    const patientId = await createPatient(token);
    const created = await request(harness.server)
      .post(`${PATIENTS}/${patientId}/alerts`)
      .set(auth(token))
      .send({ severity: 'critical', message: 'Original message' });
    const alertId = dataOf<{ id: string }>(created).id;
    const url = `${PATIENTS}/${patientId}/alerts/${alertId}`;

    const live = await request(harness.server).patch(url).set(auth(token)).send({ message: 'Edited' });
    expect(live.status).toBe(200);

    await harness.prisma.patientClinicalAlert.update({
      where: { id: alertId },
      data: { deletedAt: new Date() },
    });

    const removed = await request(harness.server)
      .patch(url)
      .set(auth(token))
      .send({ message: 'Edited after removal' });
    expect(removed.status).toBe(404);

    const row = await harness.prisma.patientClinicalAlert.findUniqueOrThrow({
      where: { id: alertId },
      select: { message: true },
    });
    expect(row.message).toBe('Edited');
  });
});

describe('emergency contact (PATCH/DELETE …/emergency-contacts/:contactId)', () => {
  const contact = { name: 'Synthetic Contact', relationship: 'sibling', phone: '+20 100 555 0101' };

  it('answers 404 to an edit or a removal of a removed contact, and a failed edit demotes nothing', async () => {
    const token = await seedDoctor('contact');
    const patientId = await createPatient(token);
    const base = `${PATIENTS}/${patientId}/emergency-contacts`;

    const primary = dataOf<{ id: string }>(
      await request(harness.server)
        .post(base)
        .set(auth(token))
        .send({ ...contact, isPrimary: true }),
    ).id;
    const other = dataOf<{ id: string }>(
      await request(harness.server).post(base).set(auth(token)).send({ ...contact, name: 'Other' }),
    ).id;

    const live = await request(harness.server)
      .patch(`${base}/${other}`)
      .set(auth(token))
      .send({ phone: '+20 100 555 0102' });
    expect(live.status).toBe(200);

    await harness.prisma.patientEmergencyContact.update({
      where: { id: other },
      data: { deletedAt: new Date() },
    });

    // Promoting a removed contact must not demote the live primary.
    const promote = await request(harness.server)
      .patch(`${base}/${other}`)
      .set(auth(token))
      .send({ isPrimary: true, phone: '+20 100 555 0103' });
    expect(promote.status).toBe(404);
    expect(
      (await harness.prisma.patientEmergencyContact.findUniqueOrThrow({ where: { id: primary } }))
        .isPrimary,
    ).toBe(true);

    const remove = await request(harness.server).delete(`${base}/${other}`).set(auth(token));
    expect(remove.status).toBe(404);

    const row = await harness.prisma.patientEmergencyContact.findUniqueOrThrow({
      where: { id: other },
    });
    expect(row.phone).toBe('+20 100 555 0102');
    expect(row.isPrimary).toBe(false);
    expect(row.removalReason).toBeNull();
  });

  it('still removes a live contact (204)', async () => {
    const token = await seedDoctor('contact-live');
    const patientId = await createPatient(token);
    const base = `${PATIENTS}/${patientId}/emergency-contacts`;
    const id = dataOf<{ id: string }>(
      await request(harness.server).post(base).set(auth(token)).send(contact),
    ).id;

    expect((await request(harness.server).delete(`${base}/${id}`).set(auth(token))).status).toBe(204);
  });
});

describe('history event (DELETE …/history/:eventId)', () => {
  it('removes a live event once and answers 404 for it afterwards', async () => {
    const token = await seedDoctor('history');
    const patientId = await createPatient(token);
    const base = `${PATIENTS}/${patientId}/history`;
    const id = dataOf<{ id: string }>(
      await request(harness.server)
        .post(base)
        .set(auth(token))
        .send({ kind: 'diagnosis', title: 'Synthetic event', occurredOn: '2020-01-01' }),
    ).id;
    const remove = (reason: string) =>
      request(harness.server).delete(`${base}/${id}`).set(auth(token)).send({ reason });

    expect((await remove('entered in error')).status).toBe(204);
    expect((await remove('second attempt')).status).toBe(404);

    const row = await harness.prisma.patientMedicalHistory.findUniqueOrThrow({ where: { id } });
    expect(row.removalReason).toBe('entered in error');
  });
});

describe('clinical note (PATCH …/notes/:noteId and POST …/notes/:noteId/sign)', () => {
  it('edits and signs a live note, and answers 404 for a removed one without touching it', async () => {
    const token = await seedDoctor('note');
    const patientId = await createPatient(token);
    const base = `${PATIENTS}/${patientId}/notes`;
    const create = () =>
      request(harness.server).post(base).set(auth(token)).send({ title: 'Synthetic', body: 'Body' });
    const liveId = dataOf<{ id: string }>(await create()).id;
    const removedId = dataOf<{ id: string }>(await create()).id;

    expect(
      (await request(harness.server).patch(`${base}/${liveId}`).set(auth(token)).send({ body: 'Edited' }))
        .status,
    ).toBe(200);
    expect((await request(harness.server).post(`${base}/${liveId}/sign`).set(auth(token))).status).toBe(
      200,
    );

    await harness.prisma.patientNote.update({
      where: { id: removedId },
      data: { deletedAt: new Date() },
    });

    const edit = await request(harness.server)
      .patch(`${base}/${removedId}`)
      .set(auth(token))
      .send({ body: 'Edited after removal' });
    expect(edit.status).toBe(404);
    const sign = await request(harness.server).post(`${base}/${removedId}/sign`).set(auth(token));
    expect(sign.status).toBe(404);

    const row = await harness.prisma.patientNote.findUniqueOrThrow({ where: { id: removedId } });
    expect(row.body).toBe('Body');
    expect(row.signed).toBe(false);
  });
});
