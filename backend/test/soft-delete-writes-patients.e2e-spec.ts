import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PATIENT_REMOVAL_POLICY } from '../src/modules/patients/services/patient-removal.policy';
import { PatientRepository } from '../src/modules/patients/repositories/patient.repository';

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
import { createGate, waitUntil } from './support/barrier';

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
  harness = await createAuthHarness('sd-writes-patients', {
    // Off in the product (`post-563-corrections.e2e-spec.ts`); what it does is held here.
    overrides: [{ token: PATIENT_REMOVAL_POLICY, value: { available: true } }],
  });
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

afterEach(() => {
  vi.restoreAllMocks();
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

describe('the chart itself (PATCH and DELETE /patients/:id)', () => {
  const chartRow = (publicId: string) =>
    harness.prisma.patient.findUniqueOrThrow({ where: { publicId } });
  const auditRows = (publicId: string, action: string) =>
    harness.prisma.auditEvent.count({ where: { target: { contains: publicId }, eventType: action } });

  /** Removes the chart after the request's reach check, just before its write. */
  function removeBeforeWrite(method: 'update' | 'deactivate', publicId: string) {
    const repository = harness.app.get(PatientRepository);
    const write = repository[method].bind(repository) as (...args: unknown[]) => Promise<unknown>;
    const removed: { row?: Awaited<ReturnType<typeof chartRow>> } = {};
    vi.spyOn(repository, method).mockImplementation((async (...args: unknown[]) => {
      removed.row = await harness.prisma.patient.update({
        where: { publicId },
        data: { deletedAt: new Date('2026-01-01T00:00:00Z') },
      });
      return write(...args);
    }) as never);
    return removed;
  }

  it('answers 404 to an edit of a chart removed after the reach check, and writes nothing', async () => {
    const token = await seedDoctor('chart-edit');
    const patientId = await createPatient(token);
    const url = `${PATIENTS}/${patientId}`;

    const live = await request(harness.server).patch(url).set(auth(token)).send({ phone: '+20 100 000 1111' });
    expect(live.status).toBe(200);
    expect(await auditRows(patientId, 'patient.update')).toBe(1);

    const removed = removeBeforeWrite('update', patientId);
    const response = await request(harness.server)
      .patch(url)
      .set(auth(token))
      .send({ phone: '+20 100 000 2222', riskLevel: 'medium' });

    expect(response.status).toBe(404);
    expect(removed.row).toBeDefined();
    expect(await chartRow(patientId)).toEqual(removed.row);
    expect(await auditRows(patientId, 'patient.update')).toBe(1);
  });

  it('still answers 412 to the same edit when it carries If-Match', async () => {
    const token = await seedDoctor('chart-if-match');
    const patientId = await createPatient(token);

    const removed = removeBeforeWrite('update', patientId);
    const response = await request(harness.server)
      .patch(`${PATIENTS}/${patientId}`)
      .set(auth(token))
      .set('If-Match', '*')
      .send({ phone: '+20 100 000 2222' });

    expect(response.status).toBe(412);
    expect(removed.row).toBeDefined();
    expect(await chartRow(patientId)).toEqual(removed.row);
    expect(await auditRows(patientId, 'patient.update')).toBe(0);
  });

  it('answers 404 to a removal of a chart removed after the reach check, and writes nothing', async () => {
    const token = await seedDoctor('chart-remove');
    const patientId = await createPatient(token);

    const removed = removeBeforeWrite('deactivate', patientId);
    const response = await request(harness.server).delete(`${PATIENTS}/${patientId}`).set(auth(token));

    expect(response.status).toBe(404);
    expect(removed.row).toBeDefined();
    expect(await chartRow(patientId)).toEqual(removed.row);
    expect(await auditRows(patientId, 'patient.deactivate')).toBe(0);
  });

  it('lets one of two concurrent removals win, and audits only that one', async () => {
    const token = await seedDoctor('chart-race');
    const patientId = await createPatient(token);

    // Both requests have passed the reach check before either writes.
    const repository = harness.app.get(PatientRepository);
    const deactivate = repository.deactivate.bind(repository);
    const gate = createGate();
    vi.spyOn(repository, 'deactivate').mockImplementation(async (...args) => {
      await gate.arrive();
      return deactivate(...args);
    });
    const remove = () =>
      request(harness.server)
        .delete(`${PATIENTS}/${patientId}`)
        .set(auth(token))
        .then((response) => response.status);

    const inFlight = [remove(), remove()];
    await waitUntil(() => (gate.arrivals() >= 2 ? true : undefined), 'both removals to reach the write');
    gate.open();

    expect((await Promise.all(inFlight)).sort()).toEqual([204, 404]);
    const records = await harness.prisma.hospitalMedicalRecord.findMany({
      where: { patient: { is: { publicId: patientId } } },
      select: { deletedAt: true },
    });
    expect(records).toHaveLength(1);
    expect(records[0]?.deletedAt).not.toBeNull();
    expect(await auditRows(patientId, 'patient.deactivate')).toBe(1);
  });
});
