import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { UNPAGED_ROW_LIMIT } from '../src/common/http/optional-paging';
import { PatientRepository } from '../src/modules/patients/repositories/patient.repository';
import {
  type AuthHarness,
  clinicalStampFor,
  createAuthHarness,
  dataOf,
  errorBody,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';

/**
 * The profile bundle's lists on a long-lived chart (#282). One rule carries
 * the file: contacts, allergies and alerts are whole, or the bundle is refused
 * and says which list to page and where. (Medications are a ten-row summary.)
 */
let harness: AuthHarness;

const TAG = 'pbnd';
const PASSWORD = 'Medora123!';
const DAY = new Date('2026-01-05T00:00:00.000Z');

let token = '';
/** A doctor of another hospital, with no reach to the chart. */
let otherToken = '';
let patientId = '';
let publicId = '';
let chart = '';
let stamp: Awaited<ReturnType<typeof clinicalStampFor>>;
let otherDoctorId = '';
let otherHospital = '';

interface Bundle {
  readonly patient: { readonly allergies: { readonly id: string }[]; readonly hasSevereAllergy: boolean };
  readonly medications: { readonly id: string; readonly name: string }[];
  readonly activeMedicationCount: number;
  readonly emergencyContacts: { readonly id: string }[];
  readonly clinicalAlerts: { readonly id: string }[];
}

const get = (path: string, auth = token) =>
  request(harness.server).get(`/api/v1${path}`).set('Authorization', `Bearer ${auth}`);

async function signUpDoctor(local: string, hospitalId: string): Promise<{ auth: string; doctorId: string }> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  return { auth: dataOf<{ accessToken: string }>(login).accessToken, doctorId };
}

const addMedications = (count: number, status: 'ACTIVE' | 'COMPLETED' = 'ACTIVE') =>
  harness.prisma.patientMedication.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      patientId,
      hospitalId: stamp.hospitalId,
      hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
      name: `Synthetic ${String(index)}`,
      dosage: '1 mg',
      frequency: 'Daily',
      startDate: DAY,
      status,
    })),
  });

const addContacts = (count: number) =>
  harness.prisma.patientEmergencyContact.createMany({
    data: Array.from({ length: count }, () => ({
      patientId,
      hospitalId: stamp.hospitalId,
      hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
      name: 'Same Name',
      relationship: 'Sibling',
      phone: '+20 100 000 0000',
      isPrimary: false,
    })),
  });

const addAllergies = (count: number, severity: 'MILD' | 'SEVERE' = 'MILD', at = stamp, recordedAt = DAY) =>
  harness.prisma.patientAllergy.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      patientId,
      hospitalId: at.hospitalId,
      hospitalMedicalRecordId: at.hospitalMedicalRecordId,
      allergen: `Synthetic ${severity} ${String(index)}`,
      severity,
      reaction: 'None',
      recordedAt,
    })),
  });

const addAlerts = (count: number, active = true, at = stamp, createdAt = DAY) =>
  harness.prisma.patientClinicalAlert.createMany({
    data: Array.from({ length: count }, (_, index) => ({
      patientId,
      hospitalId: at.hospitalId,
      hospitalMedicalRecordId: at.hospitalMedicalRecordId,
      severity: 'WARNING' as const,
      message: `Synthetic ${String(index)}`,
      active,
      createdAt,
    })),
  });

const profileViews = () =>
  harness.prisma.auditEvent.count({
    where: { eventType: 'patient.profile_view', target: `patient:${publicId}` },
  });

async function clearLists(): Promise<void> {
  const patient = { publicId: { startsWith: `PT-T${TAG}` } };
  await harness.prisma.patientMedication.deleteMany({ where: { patient } });
  await harness.prisma.patientEmergencyContact.deleteMany({ where: { patient } });
  await harness.prisma.patientAllergy.deleteMany({ where: { patient } });
  await harness.prisma.patientClinicalAlert.deleteMany({ where: { patient } });
}

async function clear(): Promise<void> {
  await clearLists();
  await harness.prisma.patientDoctorAssignment.deleteMany({
    where: { patient: { publicId: { startsWith: `PT-T${TAG}` } } },
  });
  await destroyPatientRecords(harness.prisma, TAG);
}

beforeAll(async () => {
  harness = await createAuthHarness('profile-bounds');
  await clear();

  const [here, elsewhere] = await Promise.all([
    fixtureHospital(harness.prisma, 'a'),
    fixtureHospital(harness.prisma, 'b'),
  ]);
  const doctor = await signUpDoctor('profile-bounds', here);
  token = doctor.auth;
  const other = await signUpDoctor('profile-bounds-other', elsewhere);
  otherToken = other.auth;
  otherDoctorId = other.doctorId;
  otherHospital = elsewhere;

  const [mine] = await createPatientRecords(harness.prisma, TAG, 1);
  if (mine === undefined) throw new Error('fixture: no patient');
  patientId = mine.id;
  publicId = mine.publicId;
  chart = `/patients/${publicId}`;

  await recordPatientAt(harness.prisma, patientId, here);
  stamp = await clinicalStampFor(harness.prisma, doctor.doctorId, patientId);
  await harness.prisma.patientDoctorAssignment.create({
    data: { ...stamp, patientId, doctorId: doctor.doctorId, role: 'primary' },
  });
}, 90_000);

afterEach(async () => {
  vi.restoreAllMocks();
  await clearLists();
});

afterAll(async () => {
  if (harness === undefined) return;
  await clear();
  await harness.reset();
  await harness.close();
});

/** Every row of a paged list, by id. */
async function walk(path: string, expected: number): Promise<Set<string>> {
  const ids = new Set<string>();
  for (let page = 1; page <= Math.ceil(expected / 100); page += 1) {
    const response = await get(`${path}?pageSize=100&page=${String(page)}`);
    expect(response.status).toBe(200);
    const body = dataOf<{ items: { id: string }[]; totalItems: number }>(response);
    expect(body.totalItems).toBe(expected);
    for (const item of body.items) ids.add(item.id);
  }
  return ids;
}

describe('an ordinary chart', () => {
  it('answers the same bundle, field for field', async () => {
    await addMedications(1);
    await addContacts(1);

    const response = await get(`${chart}/profile`);
    expect(response.status).toBe(200);
    expect(dataOf<Bundle>(response)).toEqual({
      patient: expect.objectContaining({ id: publicId, allergies: [], hasSevereAllergy: false }) as unknown,
      latestVitals: null,
      medications: [
        {
          id: expect.any(String) as unknown,
          name: 'Synthetic 0',
          dosage: '1 mg',
          frequency: 'Daily',
          status: 'active',
          startDate: '2026-01-05',
          endDate: null,
          prescriptionId: null,
        },
      ],
      activeMedicationCount: 1,
      chronicConditions: [],
      emergencyContacts: [
        {
          id: expect.any(String) as unknown,
          name: 'Same Name',
          relationship: 'Sibling',
          phone: '+20 100 000 0000',
          isPrimary: false,
        },
      ],
      clinicalAlerts: [],
    });
  });

  it('keeps medications the summary card’s ten, and says how many are active (#538)', async () => {
    await addMedications(UNPAGED_ROW_LIMIT + 1);
    // Not active, so not counted.
    await addMedications(2, 'COMPLETED');

    const response = await get(`${chart}/profile`);
    expect(response.status).toBe(200);
    const bundle = dataOf<Bundle>(response);
    expect(bundle.medications).toHaveLength(10);
    expect(bundle.activeMedicationCount).toBe(UNPAGED_ROW_LIMIT + 1);
  });
});

describe('at the limit', () => {
  it('answers every list whole at 1,000 rows each', async () => {
    await addContacts(UNPAGED_ROW_LIMIT);
    await addAllergies(UNPAGED_ROW_LIMIT - 1);
    // The oldest, so a shortened list would lose it and the flag with it.
    await addAllergies(1, 'SEVERE', stamp, new Date(DAY.getTime() - 1));
    await addAlerts(UNPAGED_ROW_LIMIT);
    await addAlerts(1, false);

    const response = await get(`${chart}/profile`);
    expect(response.status).toBe(200);
    const bundle = dataOf<Bundle>(response);
    expect(new Set(bundle.emergencyContacts.map((row) => row.id)).size).toBe(UNPAGED_ROW_LIMIT);
    expect(new Set(bundle.patient.allergies.map((row) => row.id)).size).toBe(UNPAGED_ROW_LIMIT);
    expect(bundle.patient.hasSevereAllergy).toBe(true);
    expect(new Set(bundle.clinicalAlerts.map((row) => row.id)).size).toBe(UNPAGED_ROW_LIMIT);
  });

  it.each([
    ['emergencyContacts', 'emergency-contacts', addContacts],
    ['patient.allergies', 'allergies', addAllergies],
    ['clinicalAlerts', 'alerts', addAlerts],
  ] as const)('refuses one more of %s, names it, and every row is on the route it names', async (list, tab, add) => {
    await add(UNPAGED_ROW_LIMIT + 1);

    const refused = await get(`${chart}/profile`);
    expect(refused.status).toBe(422);
    expect(errorBody(refused).code).toBe('page_required');
    // That list and no other, and nothing of the chart.
    expect(errorBody(refused).fieldErrors).toEqual({
      [list]: [`Too long to load at once. Page it with GET /patients/{patientId}/${tab}`],
    });
    expect(JSON.stringify(refused.body)).not.toMatch(/Synthetic|Same Name/);

    expect((await walk(`${chart}/${tab}`, UNPAGED_ROW_LIMIT + 1)).size).toBe(UNPAGED_ROW_LIMIT + 1);
  });

  it('names every list that is too long', async () => {
    await addContacts(UNPAGED_ROW_LIMIT + 1);
    await addAllergies(UNPAGED_ROW_LIMIT + 1);
    await addAlerts(UNPAGED_ROW_LIMIT + 1);

    expect(Object.keys(errorBody(await get(`${chart}/profile`)).fieldErrors ?? {})).toEqual([
      'emergencyContacts',
      'patient.allergies',
      'clinicalAlerts',
    ]);
  });

  it('reads one row past the limit from the database, however many there are', async () => {
    await addContacts(UNPAGED_ROW_LIMIT + 50);
    await addAllergies(UNPAGED_ROW_LIMIT + 50);
    await addAlerts(UNPAGED_ROW_LIMIT + 50);
    const repository = harness.app.get(PatientRepository, { strict: false });
    const read = vi.spyOn(repository, 'bundleFor');
    // The row that carries every allergy with it.
    const unbounded = vi.spyOn(repository, 'findByPublicId');

    expect((await get(`${chart}/profile`)).status).toBe(422);

    expect(read).toHaveBeenCalledOnce();
    const bundle = await (read.mock.results[0]?.value as ReturnType<PatientRepository['bundleFor']>);
    expect(bundle.emergencyContacts).toHaveLength(UNPAGED_ROW_LIMIT + 1);
    expect(bundle.allergies).toHaveLength(UNPAGED_ROW_LIMIT + 1);
    expect(bundle.alerts).toHaveLength(UNPAGED_ROW_LIMIT + 1);
    expect(unbounded).not.toHaveBeenCalled();
  });

  it('audits a refused read like a served one', async () => {
    const before = await profileViews();
    expect((await get(`${chart}/profile`)).status).toBe(200);
    expect(await profileViews()).toBe(before + 1);

    await addContacts(UNPAGED_ROW_LIMIT + 1);
    expect((await get(`${chart}/profile`)).status).toBe(422);
    expect(await profileViews()).toBe(before + 2);
  });

  it('tells a doctor without reach nothing about the size', async () => {
    const small = await get(`${chart}/profile`, otherToken);
    await addAllergies(UNPAGED_ROW_LIMIT + 1);
    const read = vi.spyOn(harness.app.get(PatientRepository, { strict: false }), 'bundleFor');
    const long = await get(`${chart}/profile`, otherToken);

    expect([small.status, long.status]).toEqual([404, 404]);
    expect(errorBody(long).message).toBe(errorBody(small).message);
    expect(errorBody(long).fieldErrors).toEqual(errorBody(small).fieldErrors);
    expect(read).not.toHaveBeenCalled();
  });
});

describe('the allergy and alert routes', () => {
  const plain = async (tab: string) => dataOf<{ id: string }[]>(await get(`${chart}/${tab}`));

  it.each([
    ['allergies', addAllergies],
    ['alerts', addAlerts],
  ] as const)('page the %s array’s rows, ties included, in its order', async (tab, add) => {
    await add(5);
    const paged: string[] = [];
    for (const page of [1, 2, 3]) {
      const response = await get(`${chart}/${tab}?pageSize=2&page=${String(page)}`);
      expect(response.status).toBe(200);
      const body = dataOf<{ items: { id: string }[] }>(response);
      expect(body).toMatchObject({ page, pageSize: 2, totalItems: 5, totalPages: 3 });
      paged.push(...body.items.map((row) => row.id));
    }
    expect(new Set(paged).size).toBe(5);
    if (tab === 'alerts') expect(paged).toEqual((await plain(tab)).map((row) => row.id));
    else expect(new Set(paged)).toEqual(new Set((await plain(tab)).map((row) => row.id)));
  });

  it('refuse a bad page, and the chart itself to a doctor without reach', async () => {
    for (const tab of ['allergies', 'alerts']) {
      expect((await get(`${chart}/${tab}?page=0`)).status, tab).toBe(422);
      expect((await get(`${chart}/${tab}?pageSize=101`)).status, tab).toBe(422);
      expect((await get(`${chart}/${tab}`, otherToken)).status, tab).toBe(404);
      expect((await get(`${chart}/${tab}?page=1`, otherToken)).status, tab).toBe(404);
    }
  });

  it('refuse the alert array past the limit, resolved alerts counted only when asked for', async () => {
    await addAlerts(UNPAGED_ROW_LIMIT);
    await addAlerts(1, false);
    expect(await plain('alerts')).toHaveLength(UNPAGED_ROW_LIMIT);

    const refused = await get(`${chart}/alerts?includeResolved=true`);
    expect(refused.status).toBe(422);
    expect(errorBody(refused).code).toBe('page_required');

    const page = await get(`${chart}/alerts?includeResolved=true&pageSize=1`);
    expect(dataOf<{ totalItems: number }>(page).totalItems).toBe(UNPAGED_ROW_LIMIT + 1);
  });

  it('audit a refused alert read once, as the contacts tab does, and a served one once', async () => {
    // Every row about this chart, whichever event it is.
    const rowsFrom = async (path: string, status: number) => {
      const where = { target: { endsWith: `:${publicId}` } };
      const seen = (await harness.prisma.auditEvent.findMany({ where, select: { id: true } })).map((row) => row.id);
      expect((await get(path)).status).toBe(status);
      const written = await harness.prisma.auditEvent.findMany({
        where: { ...where, id: { notIn: seen } },
        select: { eventType: true, target: true },
      });
      return written;
    };
    const tabView = { eventType: 'patient.tab_view', target: `patient:${publicId}` };
    const read = { eventType: 'phi.read', target: `clinical_alerts:${publicId}` };

    await addAlerts(1);
    expect(await rowsFrom(`${chart}/alerts`, 200)).toEqual([read]);
    expect(await rowsFrom(`${chart}/alerts?page=1`, 200)).toEqual([read]);

    await addAlerts(UNPAGED_ROW_LIMIT);
    await addContacts(UNPAGED_ROW_LIMIT + 1);
    expect(await rowsFrom(`${chart}/alerts`, 422)).toEqual([tabView]);
    expect(await rowsFrom(`${chart}/emergency-contacts`, 422)).toEqual([tabView]);
  });

  it('never limit the allergy array, which prescribing reads', async () => {
    await addAllergies(UNPAGED_ROW_LIMIT + 50);
    await addAllergies(1, 'SEVERE', stamp, new Date(DAY.getTime() - 1));

    expect(await plain('allergies')).toHaveLength(UNPAGED_ROW_LIMIT + 51);
    // Nor the chart's header, whose flag is derived from every row.
    expect(dataOf<Bundle['patient']>(await get(chart)).hasSevereAllergy).toBe(true);
  });

  it('leave withdrawn allergies out of the page and its total', async () => {
    await addAllergies(1);
    await addAllergies(1, 'SEVERE');
    await harness.prisma.patientAllergy.updateMany({
      where: { patientId, severity: 'SEVERE' },
      data: { deletedAt: new Date() },
    });

    const page = dataOf<{ items: unknown[]; totalItems: number }>(await get(`${chart}/allergies?page=1`));
    expect(page.items).toHaveLength(1);
    expect(page.totalItems).toBe(1);
    expect(dataOf<Bundle>(await get(`${chart}/profile`)).patient).toMatchObject({ hasSevereAllergy: false });
  });
});

// Last: the record it opens gives the other hospital's doctor reach.
describe('another hospital’s rows for the same patient', () => {
  it('neither hide this hospital’s allergies and alerts, nor count towards the limit', async () => {
    await recordPatientAt(harness.prisma, patientId, otherHospital);
    const otherStamp = await clinicalStampFor(harness.prisma, otherDoctorId, patientId);
    const newer = new Date(DAY.getTime() + 1);
    await addAllergies(UNPAGED_ROW_LIMIT + 5, 'MILD', otherStamp, newer);
    await addAlerts(UNPAGED_ROW_LIMIT + 5, true, otherStamp, newer);
    await addAllergies(1, 'SEVERE');
    await addAlerts(1);

    const response = await get(`${chart}/profile`);
    expect(response.status).toBe(200);
    const bundle = dataOf<Bundle>(response);
    expect(bundle.patient.allergies).toHaveLength(1);
    expect(bundle.patient.hasSevereAllergy).toBe(true);
    expect(bundle.clinicalAlerts).toHaveLength(1);

    for (const tab of ['allergies', 'alerts']) {
      const page = dataOf<{ items: unknown[]; totalItems: number }>(await get(`${chart}/${tab}?page=1`));
      expect(page.items, tab).toHaveLength(1);
      expect(page.totalItems, tab).toBe(1);
    }
    // The other hospital's own doctor is the one refused.
    expect(Object.keys(errorBody(await get(`${chart}/profile`, otherToken)).fieldErrors ?? {})).toEqual([
      'patient.allergies',
      'clinicalAlerts',
    ]);
  });
});
