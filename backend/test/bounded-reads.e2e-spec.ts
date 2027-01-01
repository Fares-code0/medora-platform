import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { UNPAGED_ROW_LIMIT } from '../src/common/http/optional-paging';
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
 * Per-entity reads that grow with a long-lived chart (#282): record
 * versions, studies, emergency contacts and the critical-alert banner.
 *
 * Two rules carry the file. A list is never cut short without saying so:
 * unpaged it is complete or refused, paged it carries its total. And no
 * critical alert is ever hidden: unpaged the banner has every one, and a
 * walk through its pages reaches every one even while some are reviewed.
 */
let harness: AuthHarness;

const TAG = 'bnd282';
const PASSWORD = 'Medora123!';
const REFUSED = 422;

let token = '';
let doctorId = '';
let userId = '';
/** A doctor of another hospital, with a chart, record and alert of their own. */
let otherToken = '';
let patientId = '';
let chart = '';
let versionsPath = '';
let stamp: Awaited<ReturnType<typeof clinicalStampFor>>;
let testId = '';

const get = (path: string, auth = token) =>
  request(harness.server).get(`/api/v1${path}`).set('Authorization', `Bearer ${auth}`);

interface Page<T> {
  readonly items: T[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
  readonly totalPages: number;
}

interface Alerts {
  readonly alerts: { readonly id: string; readonly kind: string }[];
  readonly totalItems: number;
  readonly nextCursor: string | null;
}

async function signUpDoctor(local: string, hospitalId: string): Promise<{ auth: string; doctorId: string }> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const clinical = await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  return { auth: dataOf<{ accessToken: string }>(login).accessToken, doctorId: clinical.doctorId };
}

const pad = (n: number) => String(n).padStart(4, '0');
const SAME_INSTANT = new Date('2026-01-05T08:00:00.000Z');

async function addCriticalLabs(ids: readonly string[], requestedAt = SAME_INSTANT): Promise<void> {
  await harness.prisma.labOrder.createMany({
    data: ids.map((id) => ({
      ...stamp,
      publicId: `LAB-T${TAG}${id}`,
      patientId,
      testId,
      orderedBy: doctorId,
      clinicalIndication: 'Synthetic',
      status: 'COMPLETED' as const,
      requestedAt,
      hasCriticalResult: true,
    })),
  });
}

const clearLabs = () =>
  harness.prisma.labOrder.deleteMany({ where: { publicId: { startsWith: `LAB-T${TAG}` } } });

async function clear(): Promise<void> {
  const patient = { publicId: { startsWith: `PT-T${TAG}` } };
  await clearLabs();
  await harness.prisma.patientClinicalAlert.deleteMany({ where: { patient } });
  await harness.prisma.patientStudy.deleteMany({ where: { patient } });
  await harness.prisma.patientEmergencyContact.deleteMany({ where: { patient } });
  await harness.prisma.medicalRecord.deleteMany({ where: { publicId: { startsWith: `MR-T${TAG}` } } });
  await harness.prisma.appointment.deleteMany({ where: { patient } });
  await harness.prisma.patientDoctorAssignment.deleteMany({ where: { patient } });
  await destroyPatientRecords(harness.prisma, TAG);
}

beforeAll(async () => {
  harness = await createAuthHarness('bounded-reads-282');
  await clear();

  const [here, elsewhere] = await Promise.all([
    fixtureHospital(harness.prisma, 'a'),
    fixtureHospital(harness.prisma, 'b'),
  ]);
  const doctor = await signUpDoctor('bounded', here);
  const other = await signUpDoctor('bounded-other', elsewhere);
  token = doctor.auth;
  doctorId = doctor.doctorId;
  otherToken = other.auth;
  userId = (await harness.prisma.doctor.findUniqueOrThrow({ where: { id: doctorId }, select: { userId: true } })).userId;

  const [mine, theirs] = await createPatientRecords(harness.prisma, TAG, 2);
  if (mine === undefined || theirs === undefined) throw new Error('fixture: no patients');
  patientId = mine.id;
  chart = `/patients/${mine.publicId}`;

  await recordPatientAt(harness.prisma, mine.id, here);
  await recordPatientAt(harness.prisma, theirs.id, elsewhere);
  stamp = await clinicalStampFor(harness.prisma, doctorId, mine.id);
  const otherStamp = await clinicalStampFor(harness.prisma, other.doctorId, theirs.id);
  await harness.prisma.patientDoctorAssignment.createMany({
    data: [
      { ...stamp, patientId: mine.id, doctorId, role: 'primary' },
      { ...otherStamp, patientId: theirs.id, doctorId: other.doctorId, role: 'primary' },
    ],
  });

  const reference = `MR-T${TAG}1`;
  versionsPath = `/medical-records/${reference}/versions`;
  await harness.prisma.medicalRecord.create({
    data: {
      ...stamp,
      publicId: reference,
      patientId,
      doctorId,
      visitDate: SAME_INSTANT,
      visitType: 'Consultation',
      chiefComplaint: 'Synthetic',
      historyOfPresentIllness: 'n/a',
      physicalExamination: 'n/a',
    },
  });

  testId = (await harness.prisma.labTestCatalogue.findFirstOrThrow({ select: { id: true } })).id;
  // The other hospital's critical result: never in this doctor's list or total.
  await harness.prisma.labOrder.create({
    data: {
      ...otherStamp,
      publicId: `LAB-T${TAG}zz`,
      patientId: theirs.id,
      testId,
      orderedBy: other.doctorId,
      clinicalIndication: 'Synthetic',
      status: 'COMPLETED',
      requestedAt: SAME_INSTANT,
      hasCriticalResult: true,
    },
  });
}, 90_000);

afterAll(async () => {
  if (harness === undefined) return;
  await clear();
  await harness.reset();
  await harness.close();
});

/** Reads every page and checks each envelope against the total. */
async function walkPages<T>(path: string, pageSize: number, expected: number): Promise<T[]> {
  const items: T[] = [];
  for (let page = 1; page <= Math.ceil(expected / pageSize); page += 1) {
    const response = await get(`${path}?page=${String(page)}&pageSize=${String(pageSize)}`);
    expect(response.status).toBe(200);
    const body = dataOf<Page<T>>(response);
    expect(body).toMatchObject({
      page,
      pageSize,
      totalItems: expected,
      totalPages: Math.ceil(expected / pageSize),
    });
    items.push(...body.items);
  }
  return items;
}

/** The audit events one request writes about the chart or the record it names. */
async function auditedBy(path: string, status: number): Promise<string[]> {
  const where = { target: { endsWith: `:${path.split('/')[2] ?? ''}` } };
  const seen = await harness.prisma.auditEvent.findMany({ where, select: { id: true } });
  expect((await get(path)).status).toBe(status);
  const written = await harness.prisma.auditEvent.findMany({
    where: { ...where, id: { notIn: seen.map((row) => row.id) } },
    select: { eventType: true },
  });
  return written.map((row) => row.eventType);
}

/**
 * The unpaged array at the limit, then the refusal one row past it, which is
 * on the ledger as `refusedEvent`: it still says how long the list is.
 */
async function expectBoundary(
  path: string,
  refusedEvent: string,
  addOne: () => Promise<unknown>,
  rowsIn: (body: unknown[]) => number,
): Promise<void> {
  const full = await get(path);
  expect(full.status).toBe(200);
  expect(rowsIn(dataOf<unknown[]>(full))).toBe(UNPAGED_ROW_LIMIT);

  await addOne();

  const refused = await get(path);
  expect(refused.status).toBe(REFUSED);
  expect(errorBody(refused).code).toBe('page_required');
  expect(await auditedBy(path, REFUSED)).toEqual([refusedEvent]);

  // Nothing is out of reach: the same list, paged, still has every row.
  const last = await get(`${path}?pageSize=100&page=${String(Math.ceil((UNPAGED_ROW_LIMIT + 1) / 100))}`);
  expect(last.status).toBe(200);
  expect(dataOf<Page<unknown>>(last).totalItems).toBe(UNPAGED_ROW_LIMIT + 1);
  expect(dataOf<Page<unknown>>(last).items).toHaveLength(1);
}

describe('record versions', () => {
  const add = async (from: number, to: number) => {
    const record = await harness.prisma.medicalRecord.findUniqueOrThrow({
      where: { publicId: `MR-T${TAG}1` },
      select: { id: true },
    });
    await harness.prisma.recordVersion.createMany({
      data: Array.from({ length: to - from + 1 }, (_, index) => ({
        recordId: record.id,
        version: from + index,
        changes: { n: from + index },
      })),
    });
  };

  it('keeps the array for a client that sends no paging, newest first', async () => {
    await add(1, 5);
    const versions = dataOf<{ version: number }[]>(await get(versionsPath));

    expect(versions.map((row) => row.version)).toEqual([5, 4, 3, 2, 1]);
  });

  it('audits a served read once, paged or not', async () => {
    expect(await auditedBy(versionsPath, 200)).toEqual(['phi.read']);
    expect(await auditedBy(`${versionsPath}?page=1`, 200)).toEqual(['phi.read']);
  });

  it('pages the same rows in the same order', async () => {
    const rows = await walkPages<{ version: number }>(versionsPath, 2, 5);

    expect(rows.map((row) => row.version)).toEqual([5, 4, 3, 2, 1]);
  });

  it('answers the whole trail at the limit and refuses to shorten it past that', async () => {
    await add(6, UNPAGED_ROW_LIMIT);
    await expectBoundary(
      versionsPath,
      'medical_record.versions_view',
      () => add(UNPAGED_ROW_LIMIT + 1, UNPAGED_ROW_LIMIT + 1),
      (body) => body.length,
    );
  });
});

describe('studies', () => {
  const add = (count: number, categoryLabel: string) =>
    harness.prisma.patientStudy.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        patientId,
        hospitalId: stamp.hospitalId,
        hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
        modality: 'IMAGING' as const,
        categoryLabel,
        name: `Study ${pad(index)}`,
        // One day for all of them, so the id has to break every tie.
        performedOn: SAME_INSTANT,
        status: 'COMPLETED' as const,
      })),
    });
  const count = (body: unknown[]) =>
    (body as { studies: unknown[] }[]).reduce((total, group) => total + group.studies.length, 0);

  it('pages the grouped list’s studies, ties included, each once and in its order', async () => {
    await add(3, 'Chest');
    await add(4, 'Spine');
    const groups = dataOf<{ category: string; studies: { id: string }[] }[]>(await get(`${chart}/studies`));
    expect(groups.map((group) => [group.category, group.studies.length])).toEqual([
      ['Chest', 3],
      ['Spine', 4],
    ]);

    const rows = await walkPages<{ id: string; categoryLabel: string }>(`${chart}/studies`, 2, 7);
    expect(rows.map((row) => row.id)).toEqual(groups.flatMap((group) => group.studies.map((row) => row.id)));
    expect(rows.map((row) => row.categoryLabel)).toEqual([
      ...Array<string>(3).fill('Chest'),
      ...Array<string>(4).fill('Spine'),
    ]);
  });

  it('answers every study at the limit and refuses to shorten the list past that', async () => {
    await add(UNPAGED_ROW_LIMIT - 7, 'Abdomen');
    await expectBoundary(`${chart}/studies`, 'patient.tab_view', () => add(1, 'Abdomen'), count);
  });
});

describe('emergency contacts', () => {
  const add = (count: number, isPrimary = false) =>
    harness.prisma.patientEmergencyContact.createMany({
      data: Array.from({ length: count }, () => ({
        patientId,
        hospitalId: stamp.hospitalId,
        hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
        // One name for all of them, so the id has to break every tie.
        name: 'Same Name',
        relationship: 'Sibling',
        phone: '+20 100 000 0000',
        isPrimary,
      })),
    });

  it('pages the array’s rows, ties included, with the primary first', async () => {
    await add(4);
    await add(1, true);
    const all = dataOf<{ id: string; isPrimary: boolean }[]>(await get(`${chart}/emergency-contacts`));
    expect(all.map((row) => row.isPrimary)).toEqual([true, false, false, false, false]);

    const rows = await walkPages<{ id: string }>(`${chart}/emergency-contacts`, 2, 5);
    expect(rows.map((row) => row.id)).toEqual(all.map((row) => row.id));
  });

  it('answers every contact at the limit and refuses to shorten the list past that', async () => {
    await add(UNPAGED_ROW_LIMIT - 5);
    await expectBoundary(`${chart}/emergency-contacts`, 'patient.tab_view', () => add(1), (body) => body.length);
  });
});

describe('paging parameters on the three lists', () => {
  it('fills in the parameter that was not sent', async () => {
    for (const path of [versionsPath, `${chart}/studies`, `${chart}/emergency-contacts`]) {
      expect(dataOf<Page<unknown>>(await get(`${path}?page=2`))).toMatchObject({ page: 2, pageSize: 20 });
      expect(dataOf<Page<unknown>>(await get(`${path}?pageSize=3`))).toMatchObject({ page: 1, pageSize: 3 });
    }
  });

  it.each(['page=0', 'page=-1', 'page=x', 'page=1.5', 'page=', 'pageSize=0', 'pageSize=101'])(
    'refuses %s',
    async (query) => {
      for (const path of [versionsPath, `${chart}/studies`, `${chart}/emergency-contacts`]) {
        expect((await get(`${path}?${query}`)).status, path).toBe(REFUSED);
      }
    },
  );

  it('hides the chart from another hospital, paged or not', async () => {
    for (const path of [versionsPath, `${chart}/studies`, `${chart}/emergency-contacts`]) {
      expect((await get(path, otherToken)).status, path).toBe(404);
      expect((await get(`${path}?page=1&pageSize=5`, otherToken)).status, path).toBe(404);
    }
  });
});

describe('critical alerts', () => {
  const ALERTS = '/dashboard/doctor/critical-alerts';
  const read = async (query = '', auth = token) => {
    const response = await get(`${ALERTS}${query}`, auth);
    expect(response.status).toBe(200);
    return dataOf<Alerts>(response);
  };
  const next = (cursor: string | null, pageSize: number) =>
    read(`?pageSize=${String(pageSize)}&cursor=${encodeURIComponent(cursor ?? '')}`);
  const labIds = (ids: readonly string[]) => ids.map((id) => `lab-LAB-T${TAG}${id}`);

  it('gives a client that asks for no page every alert, past any page size', async () => {
    await addCriticalLabs(Array.from({ length: UNPAGED_ROW_LIMIT + 1 }, (_, index) => pad(index)));
    const all = await read();

    expect(all.alerts).toHaveLength(UNPAGED_ROW_LIMIT + 1);
    expect(all.totalItems).toBe(UNPAGED_ROW_LIMIT + 1);
    expect(all.nextCursor).toBeNull();

    // A page says how many it is not showing.
    const page = await read('?pageSize=100');
    expect(page.alerts).toHaveLength(100);
    expect(page.totalItems).toBe(UNPAGED_ROW_LIMIT + 1);
    expect(page.nextCursor).not.toBeNull();
    await clearLabsOfThisDoctor();
  });

  it('puts the longest-waiting result first and breaks a tie by id', async () => {
    await addCriticalLabs(['c', 'a', 'b']);
    await addCriticalLabs(['z'], new Date(SAME_INSTANT.getTime() - 1));

    expect((await read()).alerts.map((alert) => alert.id)).toEqual(labIds(['z', 'a', 'b', 'c']));
  });

  it('skips nothing when alerts are reviewed between pages', async () => {
    // z, a, b, c from the test above.
    const first = await read('?pageSize=2');
    expect(first.alerts.map((alert) => alert.id)).toEqual(labIds(['z', 'a']));

    // Both leave the list. An offset of 2 would now step over b and c.
    await harness.prisma.labOrder.updateMany({
      where: { publicId: { in: [`LAB-T${TAG}z`, `LAB-T${TAG}a`] } },
      data: { reviewedAt: new Date(), reviewedBy: userId },
    });

    const second = await next(first.nextCursor, 2);
    expect(second.alerts.map((alert) => alert.id)).toEqual(labIds(['b', 'c']));
    expect(second.totalItems).toBe(2);
    expect(second.nextCursor).toBeNull();
  });

  it('walks labs, today’s patients’ alerts and moved appointments as the banner lists them', async () => {
    const day = 24 * 60 * 60 * 1000;
    const visitTypeId = (await harness.prisma.visitType.findFirstOrThrow({ select: { id: true } })).id;
    const noon = new Date();
    noon.setUTCHours(12, 0, 0, 0);
    const appointment = (id: string, startsAt: Date) => ({
      ...stamp,
      publicId: `APT-T${TAG}${id}`,
      patientId,
      doctorId,
      visitTypeId,
      startsAt,
      reason: 'Synthetic',
    });
    await harness.prisma.appointment.createMany({
      data: [
        // Today and tomorrow, so a run that crosses midnight still has a visit "today".
        { ...appointment('1', noon), status: 'CONFIRMED' },
        { ...appointment('2', new Date(noon.getTime() + day)), status: 'CONFIRMED' },
        { ...appointment('3', new Date(noon.getTime() + 3 * day)), status: 'RESCHEDULED', priority: 'URGENT' },
        { ...appointment('4', new Date(noon.getTime() + 4 * day)), status: 'RESCHEDULED', priority: 'URGENT' },
      ],
    });
    await harness.prisma.patientClinicalAlert.createMany({
      data: ['one', 'two', 'three'].map((message) => ({
        patientId,
        hospitalId: stamp.hospitalId,
        hospitalMedicalRecordId: stamp.hospitalMedicalRecordId,
        severity: 'CRITICAL' as const,
        message,
        active: true,
        createdAt: SAME_INSTANT,
      })),
    });

    const all = await read();
    // b and c, then the three alerts, then the two moved visits.
    expect(all.alerts.map((alert) => alert.kind)).toEqual([
      ...Array<string>(2).fill('unreviewed-critical-lab'),
      ...Array<string>(3).fill('allergy-conflict'),
      ...Array<string>(2).fill('urgent-reschedule'),
    ]);

    for (const pageSize of [1, 2, 3, 7]) {
      const seen: string[] = [];
      let page = await read(`?pageSize=${String(pageSize)}`);
      for (;;) {
        expect(page.totalItems).toBe(7);
        seen.push(...page.alerts.map((alert) => alert.id));
        if (page.nextCursor === null || seen.length > 7) break;
        page = await next(page.nextCursor, pageSize);
      }
      expect(seen).toEqual(all.alerts.map((alert) => alert.id));
    }
  });

  it('keeps each hospital’s alerts, totals and cursors to its own doctor', async () => {
    const mine = await read('?pageSize=1');
    const theirs = await read('', otherToken);
    expect(theirs.alerts.map((alert) => alert.id)).toEqual(labIds(['zz']));
    expect(theirs.totalItems).toBe(1);

    // This doctor's cursor only moves the other doctor through their own list.
    const crossed = await read(
      `?pageSize=5&cursor=${encodeURIComponent(mine.nextCursor ?? '')}`,
      otherToken,
    );
    expect(crossed.alerts.map((alert) => alert.id)).toEqual(labIds(['zz']));
  });

  it.each([
    'pageSize=0',
    'pageSize=101',
    'pageSize=x',
    'cursor=',
    'cursor=garbage',
    'cursor=lab%7Cx%7Cy',
    // Instants `Date` reads and the database does not.
    'cursor=lab%7C-000001-01-01T00%3A00%3A00.000Z%7CL',
    'cursor=apt%7C0000-01-01T00%3A00%3A00.000Z%7CA',
    'cursor=lab%7C%2B010000-01-01T00%3A00%3A00.000Z%7CL',
  ])(
    'refuses %s rather than answering a different page',
    async (query) => {
      expect((await get(`${ALERTS}?${query}`)).status).toBe(REFUSED);
    },
  );

  const clearLabsOfThisDoctor = () => harness.prisma.labOrder.deleteMany({ where: { orderedBy: doctorId } });
});
