import { randomUUID } from 'node:crypto';

import pg from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { loadEnv } from '../src/config/env';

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
 * G-3 (database readiness audit, 2026-12-16): the doctor's patient list
 * filtered blood type and allergies in the browser over at most 5,000 rows
 * (`fetchAllPages`). `GET /patients` now answers `bloodType` and `allergy`
 * server-side, over the whole caseload, with paging.
 *
 * Volume: four charts are registered through the API (so every row the API
 * writes exists), then cloned to ~3,000 charts by the owner with
 * `to_jsonb(template) || overrides` — the same columns, hospital record and
 * care assignment, varied blood types, and allergies on deterministic
 * subsets. Every expectation comes from an independent SQL oracle over the
 * doctor's active care assignments, not from the API's own `where`.
 */

vi.setConfig({ testTimeout: 180_000, hookTimeout: 600_000 });

const PATIENTS = '/api/v1/patients';
const PASSWORD = 'Medora123!';
const TAG = `G3${randomUUID().replaceAll('-', '').slice(0, 6)}`;
const CLONES = 3000;
/** The page of rows, the total, and two for the rows' own details. */
const STATEMENTS = 4;
/**
 * Healthy: up to 5,628 pages (8 KB each) over 40 runs. With statistics from
 * before the load: 39,000 to 59,000 (#396).
 */
const MAX_PAGES = 10_000;
const BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'] as const;

let harness: AuthHarness;
let tokenA: string;
let tokenB: string;
let doctorA: string;
const charts: string[] = [];

interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}
interface Row {
  id: string;
  bloodType: string;
  allergies: { severity: string }[];
  hasSevereAllergy: boolean;
}

async function seedDoctor(local: string, hospital: string): Promise<{ token: string; doctorId: string }> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const { doctorId } = await makeClinicalDoctor(harness.prisma, email, await fixtureHospital(harness.prisma, hospital));
  const login = await request(harness.server).post('/api/v1/auth/login').send({ email, password: PASSWORD, rememberMe: false });
  return { token: dataOf<{ accessToken: string }>(login).accessToken, doctorId };
}

async function register(token: string, name: string, bloodType: string, allergies: unknown[]): Promise<string> {
  const response = await request(harness.server)
    .post(PATIENTS)
    .set('Authorization', `Bearer ${token}`)
    .send({ fullName: name, dateOfBirth: '1980-05-01', gender: 'female', bloodType, phone: '+20 100 555 0101', allergies, chronicConditions: [] });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  const id = dataOf<{ id: string }>(response).id;
  charts.push(id);
  return id;
}

/**
 * The statements of one list request that read the caseload (#396), as the
 * application sent them.
 */
interface Statement {
  readonly text: string;
  readonly values?: unknown[] | undefined;
}
let sent: Statement[] | null = null;
type Query = (...args: unknown[]) => unknown;
const client = pg.Client.prototype as unknown as { query: Query };
const originalQuery = client.query;
const CASELOAD = /^\s*SELECT[\s\S]*"(patients|patient_allergies|patient_doctor_assignments|hospital_medical_records)"/i;

function recorded(this: unknown, ...args: unknown[]): unknown {
  const [first, second] = args as [string | Statement, unknown[] | undefined];
  const statement = typeof first === 'string' ? { text: first, values: second } : first;
  if (CASELOAD.test(statement.text)) sent?.push({ text: statement.text, values: statement.values });
  return originalQuery.apply(this, args);
}

/**
 * The 8 KB pages the statements touch. Pages, not milliseconds: they do not
 * depend on how busy the machine is. Asked on the owner connection, so the
 * number is the query's own in both CI jobs; under the restricted role the
 * Row-Level Security policies add their own reads on top (#396).
 */
async function pagesRead(statements: readonly Statement[]): Promise<number> {
  const owner = new pg.Client({ connectionString: loadEnv().DATABASE_URL.replace(/\?.*$/, '') });
  await owner.connect();
  try {
    let pages = 0;
    for (const { text, values } of statements) {
      const { rows } = await owner.query<{ 'QUERY PLAN': [{ Plan: Record<string, number> }] }>(
        `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ${text}`,
        values,
      );
      const plan = rows[0]?.['QUERY PLAN'][0].Plan ?? {};
      pages += (plan['Shared Hit Blocks'] ?? Infinity) + (plan['Shared Read Blocks'] ?? Infinity);
    }
    return pages;
  } finally {
    await owner.end();
  }
}

function list(token: string, query: Record<string, string | number>): Promise<Page<Row>> {
  return request(harness.server)
    .get(PATIENTS)
    .query({ q: TAG, scope: 'name', ...query })
    .set('Authorization', `Bearer ${token}`)
    .expect(200)
    .then((response) => dataOf<Page<Row>>(response));
}

/** The oracle: this doctor's active-care charts carrying the tag, counted in SQL. */
async function oracle(predicate: string): Promise<number> {
  const rows = await harness.prisma.$queryRawUnsafe<{ n: number }[]>(
    `SELECT count(DISTINCT p.id)::int AS n
       FROM patients p
       JOIN patient_doctor_assignments a ON a.patient_id = p.id AND a.revoked_at IS NULL AND a.doctor_id = $1::uuid
      WHERE p.deleted_at IS NULL AND p.full_name LIKE $2 AND (${predicate})`,
    doctorA,
    `${TAG}%`,
  );
  return rows[0]?.n ?? -1;
}

const ACTIVE = 'EXISTS (SELECT 1 FROM patient_allergies x WHERE x.patient_id = p.id AND x.deleted_at IS NULL)';
const SEVERE = "EXISTS (SELECT 1 FROM patient_allergies x WHERE x.patient_id = p.id AND x.deleted_at IS NULL AND x.severity = 'severe')";

beforeAll(async () => {
  harness = await createAuthHarness('patients-list-server-filters');
  const a = await seedDoctor(`g3a-${TAG}`, 'a');
  tokenA = a.token;
  doctorA = a.doctorId;
  tokenB = (await seedDoctor(`g3b-${TAG}`, 'b')).token;

  const template = await register(tokenA, `${TAG} Template`, 'A+', []);
  const severe = await register(tokenA, `${TAG} Severe`, 'O-', [{ allergen: 'Penicillin', severity: 'severe', reaction: 'Anaphylaxis' }]);
  await register(tokenA, `${TAG} Mild`, 'B+', [{ allergen: 'Pollen', severity: 'mild', reaction: 'Sneezing' }]);
  const withdrawn = await register(tokenA, `${TAG} Withdrawn`, 'AB-', [{ allergen: 'Latex', severity: 'severe', reaction: 'Hives' }]);
  // A soft-deleted allergy must not count, exactly as the list does not show it.
  await harness.prisma.$executeRawUnsafe(
    `UPDATE patient_allergies SET deleted_at = now() WHERE patient_id = (SELECT id FROM patients WHERE public_id = $1)`,
    withdrawn,
  );

  // Clone the template: patient, hospital record and care assignment, column for column.
  await harness.prisma.$executeRawUnsafe(
    `WITH t AS (SELECT * FROM patients WHERE public_id = $1),
          n AS (SELECT g, gen_random_uuid() AS id FROM generate_series(1, $2::int) g),
          p AS (
            INSERT INTO patients
            SELECT (jsonb_populate_record(NULL::patients, to_jsonb(t) || jsonb_build_object(
                      'id', n.id, 'public_id', 'PT-' || $3 || '-' || n.g, 'mrn', $3 || '-' || n.g,
                      'full_name', $3 || ' Clone ' || n.g,
                      'blood_type', (ARRAY['A+','A-','B+','B-','AB+','AB-','O+','O-'])[1 + n.g % 8],
                      'user_id', NULL))).*
              FROM t, n
            RETURNING id),
          r AS (
            INSERT INTO hospital_medical_records
            SELECT (jsonb_populate_record(NULL::hospital_medical_records, to_jsonb(h) || jsonb_build_object(
                      'id', gen_random_uuid(), 'patient_id', p.id))).*
              FROM p, hospital_medical_records h
             WHERE h.patient_id = (SELECT id FROM t)
            RETURNING id, patient_id)
     INSERT INTO patient_doctor_assignments
     SELECT (jsonb_populate_record(NULL::patient_doctor_assignments, to_jsonb(a) || jsonb_build_object(
               'id', gen_random_uuid(), 'patient_id', r.patient_id, 'hospital_medical_record_id', r.id))).*
       FROM r, patient_doctor_assignments a
      WHERE a.patient_id = (SELECT id FROM t) AND a.revoked_at IS NULL`,
    template,
    CLONES,
    TAG,
  );
  // Allergies on deterministic subsets: every 5th clone severe, the next one mild.
  await harness.prisma.$executeRawUnsafe(
    `INSERT INTO patient_allergies
     SELECT (jsonb_populate_record(NULL::patient_allergies, to_jsonb(src) || jsonb_build_object(
               'id', gen_random_uuid(), 'patient_id', p.id, 'hospital_medical_record_id', r.id,
               'severity', CASE WHEN split_part(p.mrn, '-', 2)::int % 5 = 0 THEN 'severe' ELSE 'mild' END))).*
       FROM patients p
       JOIN hospital_medical_records r ON r.patient_id = p.id
       JOIN patient_allergies src ON src.patient_id = (SELECT id FROM patients WHERE public_id = $1)
      WHERE p.mrn LIKE $2 AND split_part(p.mrn, '-', 2)::int % 5 IN (0, 1)`,
    severe,
    `${TAG}-%`,
  );

  // #396: the load multiplies these tables several hundred times. Until
  // autovacuum next visits (up to a minute), the planner still believes they
  // are almost empty and may rescan every live patient or allergy once per
  // care assignment: the same request then took 5 s instead of 20 ms. A bulk
  // load refreshes its own statistics; what is measured below is the query.
  // VACUUM as well: rows an earlier run deleted would still be read.
  await harness.prisma.$executeRawUnsafe(
    `VACUUM (ANALYZE) patients, hospital_medical_records, patient_doctor_assignments, patient_allergies`,
  );
}, 600_000);

afterAll(async () => {
  if (harness === undefined) return;
  // Cleanup of the ~3,000 synthetic charts this suite made (disposable medora_test only).
  const ids = (
    await harness.prisma.$queryRawUnsafe<{ id: string }[]>(`SELECT id FROM patients WHERE full_name LIKE $1`, `${TAG}%`)
  ).map((row) => row.id);
  await purgeHospitalRecords(harness.prisma, ids);
  await harness.prisma.$executeRawUnsafe(`DELETE FROM patient_allergies WHERE patient_id = ANY($1::uuid[])`, ids);
  await harness.prisma.$executeRawUnsafe(`DELETE FROM patients WHERE id = ANY($1::uuid[])`, ids);
  await harness.close();
});

describe('GET /patients filters blood type and allergies on the server (G-3)', () => {
  it('has the volume this test is about', async () => {
    expect(await oracle('true')).toBeGreaterThanOrEqual(CLONES + 4);
    expect((await list(tokenA, { pageSize: 1 })).totalItems).toBe(await oracle('true'));
  });

  it('counts each blood type exactly as the oracle does', async () => {
    for (const bloodType of BLOOD) {
      const page = await list(tokenA, { bloodType, pageSize: 100 });
      expect({ bloodType, total: page.totalItems }).toEqual({ bloodType, total: await oracle(`p.blood_type = '${bloodType}'`) });
      expect(page.items.every((row) => row.bloodType === bloodType)).toBe(true);
    }
  });

  it('filters allergies any / none / severe over active allergies only', async () => {
    const all = await oracle('true');
    const any = await list(tokenA, { allergy: 'any', pageSize: 100 });
    const none = await list(tokenA, { allergy: 'none', pageSize: 100 });
    const severe = await list(tokenA, { allergy: 'severe', pageSize: 100 });
    expect(any.totalItems).toBe(await oracle(ACTIVE));
    expect(none.totalItems).toBe(await oracle(`NOT ${ACTIVE}`));
    expect(severe.totalItems).toBe(await oracle(SEVERE));
    expect(any.totalItems + none.totalItems).toBe(all);
    expect(any.items.every((row) => row.allergies.length > 0)).toBe(true);
    expect(none.items.every((row) => row.allergies.length === 0)).toBe(true);
    expect(severe.items.every((row) => row.hasSevereAllergy)).toBe(true);
  });

  it('does not count a soft-deleted allergy', async () => {
    const page = await list(tokenA, { q: `${TAG} Withdrawn`, scope: 'name', allergy: 'none' });
    expect(page.totalItems).toBe(1);
    expect((await list(tokenA, { q: `${TAG} Withdrawn`, scope: 'name', allergy: 'any' })).totalItems).toBe(0);
  });

  it('combines blood type and allergy', async () => {
    const page = await list(tokenA, { bloodType: 'O-', allergy: 'severe', pageSize: 100 });
    expect(page.totalItems).toBe(await oracle(`p.blood_type = 'O-' AND ${SEVERE}`));
  });

  it('pages the whole filtered caseload: no gap, no duplicate, exact boundaries', async () => {
    const pageSize = 100;
    const first = await list(tokenA, { allergy: 'none', pageSize, page: 1 });
    const expected = await oracle(`NOT ${ACTIVE}`);
    expect(first.totalItems).toBe(expected);
    expect(first.totalPages).toBe(Math.ceil(expected / pageSize));
    const seen = new Set<string>();
    for (let page = 1; page <= first.totalPages; page += 1) {
      const result = await list(tokenA, { allergy: 'none', pageSize, page });
      const expectedSize = page < first.totalPages ? pageSize : expected - pageSize * (first.totalPages - 1);
      expect({ page, size: result.items.length }).toEqual({ page, size: expectedSize });
      for (const row of result.items) {
        expect(seen.has(row.id), `duplicate ${row.id} on page ${page}`).toBe(false);
        seen.add(row.id);
      }
    }
    expect(seen.size).toBe(expected);
    const beyond = await list(tokenA, { allergy: 'none', pageSize, page: first.totalPages + 1 });
    expect(beyond.items).toEqual([]);
    expect(beyond.totalItems).toBe(expected);
  });

  it("does not show another hospital's caseload", async () => {
    expect((await list(tokenB, { pageSize: 1 })).totalItems).toBe(0);
    expect((await list(tokenB, { allergy: 'severe', pageSize: 1 })).totalItems).toBe(0);
  });

  it.each([
    ['the whole caseload', {}],
    ['any allergy', { allergy: 'any' }],
    ['no allergy', { allergy: 'none' }],
    ['a severe allergy', { allergy: 'severe' }],
    ['a blood type', { bloodType: 'O-' }],
    ['a late page', { allergy: 'none', page: 18 }],
  ])('does bounded work for %s', async (_what, query) => {
    const statements: Statement[] = [];
    client.query = recorded;
    sent = statements;
    try {
      await list(tokenA, { pageSize: 100, ...query });
    } finally {
      sent = null;
      client.query = originalQuery;
    }
    expect(statements).toHaveLength(STATEMENTS);
    expect(await pagesRead(statements)).toBeLessThan(MAX_PAGES);
  });

  it('refuses values outside the vocabulary', async () => {
    for (const query of [{ bloodType: 'C+' }, { allergy: 'some' }]) {
      const response = await request(harness.server).get(PATIENTS).query(query).set('Authorization', `Bearer ${tokenA}`);
      expect(response.status, JSON.stringify(query)).toBe(422);
    }
  });
});
