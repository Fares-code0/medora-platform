/**
 * `perf/dataset/generate.ts --hospitals N` (#119): the synthetic dataset over
 * several hospitals is tenant-scoped the way the application's own rows are.
 *
 * It generates the small dataset with three hospitals in a database of its own
 * (the generator refuses any name but `medora_perf…`), then reads it as the
 * provisioned runtime role (NOSUPERUSER, NOBYPASSRLS), signed tenant context
 * on: with plain SQL, and through the application as the dataset's doctors.
 */

import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type AuthHarness, createAuthHarness, dataOf } from './support/auth-app';
import { withMigrationGate } from './support/cluster-role-window';
import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement } from './support/role-provisioning-lock';
import { RUNTIME_URL_ENV } from './support/runtime-role';

const execFileAsync = promisify(execFile);
const BACKEND = resolve(__dirname, '..');
const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const RUN = randomBytes(4).toString('hex');
const DATABASE = `medora_perf_test_${RUN}`;
const ROLE = `medora_perf_dataset_${RUN}`;
const ROLE_PASSWORD = randomBytes(16).toString('hex');
const PERF_PASSWORD = randomBytes(16).toString('hex');
const HOSPITALS = 3;
/** Per case: some spawn a process or sign in, which can take over 5 s on a busy 2-CPU runner. */
const SLOW = 60_000;

const onDatabase = (credentials?: { user: string; password: string }): string => {
  const url = new URL(SHARED_URL);
  url.pathname = `/${DATABASE}`;
  if (credentials !== undefined) {
    url.username = credentials.user;
    url.password = credentials.password;
  }
  return url.toString();
};
const plain = (url: string): string => url.replace(/\?.*$/, '');

// The reference cache of this database must not reach the parallel specs'
// (as in support/isolated-database.ts).
const redis = new URL(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
redis.pathname = '/15';
const childEnv = {
  ...process.env,
  DATABASE_URL: onDatabase(),
  REDIS_URL: redis.toString(),
  PERF_PASSWORD,
};
const run = (tool: 'tsx' | 'prisma', ...args: string[]) =>
  execFileAsync(join(BACKEND, 'node_modules', '.bin', tool), args, {
    cwd: BACKEND,
    env: childEnv,
    shell: process.platform === 'win32',
  });
const generate = (hospitals: string) =>
  run('tsx', 'perf/dataset/generate.ts', '--scale', 'small', '--hospitals', hospitals);

const CLINICAL_TABLES = [
  'hospital_medical_records',
  'patient_doctor_assignments',
  'appointments',
  'medical_records',
  'prescriptions',
  'lab_orders',
] as const;

interface PerfDoctor {
  readonly email: string;
  readonly user_id: string;
  readonly hospital_id: string;
}

let owner: Client;
let runtime: Client | undefined;
let harness: AuthHarness | undefined;
let checked = false;
/** The first doctor of each hospital. */
let doctors: PerfDoctor[] = [];

const rows = async <T extends object>(client: Client, sql: string, values: unknown[] = []) =>
  (await client.query<T>(sql, values)).rows;

/** `sql` as the runtime role, in the signed context of `doctor` at their hospital. */
async function asDoctor<T extends object>(
  runtime: Client,
  doctor: PerfDoctor,
  sql: string,
): Promise<T[]> {
  await runtime.query('BEGIN');
  try {
    const context = contextStatement({
      scope: 'hospital',
      hospitalId: doctor.hospital_id,
      userId: doctor.user_id,
    });
    await runtime.query(context.text, context.values);
    return await rows<T>(runtime, sql);
  } finally {
    await runtime.query('ROLLBACK');
  }
}

/** The public ids of the patients with a record at `hospitalId`, as the owner sees them. */
const patientsAt = async (hospitalId: string): Promise<string[]> =>
  (
    await rows<{ public_id: string }>(
      owner,
      `SELECT p.public_id FROM patients p JOIN hospital_medical_records r ON r.patient_id = p.id
        WHERE r.hospital_id = $1 ORDER BY 1`,
      [hospitalId],
    )
  ).map((row) => row.public_id);

beforeAll(async () => {
  // Before anything is created: only next to the disposable test database.
  if (SHARED_URL === '' || new URL(SHARED_URL).pathname !== '/medora_test')
    throw new Error('This spec only creates its database next to the disposable medora_test.');
  checked = true;
  const server = new Client({ connectionString: plain(SHARED_URL) });
  await server.connect();
  await server.query(`CREATE DATABASE "${DATABASE}"`).finally(() => server.end());
  owner = new Client({ connectionString: plain(onDatabase()) });
  await owner.connect();

  await withMigrationGate(SHARED_URL, () => run('prisma', 'migrate', 'deploy'));
  await run('tsx', 'prisma/seed-production.ts');
  await generate(String(HOSPITALS));

  const [me] = await rows<{ role: string }>(owner, 'SELECT current_user AS role');
  await applyRoleStatement(
    owner,
    readFileSync(join(BACKEND, 'prisma/roles/provision-runtime-role.sql'), 'utf8')
      .replaceAll('__RUNTIME_ROLE__', ROLE)
      .replaceAll('__OWNER_ROLE__', me?.role ?? ''),
  );
  await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${ROLE_PASSWORD}'`);
  await installContextKey(owner);
  const runtimeUrl = onDatabase({ user: ROLE, password: ROLE_PASSWORD });
  runtime = new Client({ connectionString: plain(runtimeUrl) });
  await runtime.connect();

  doctors = await rows<PerfDoctor>(
    owner,
    `SELECT DISTINCT ON (h.public_id) u.email::text, u.id::text AS user_id, h.id::text AS hospital_id
       FROM hospitals h JOIN doctor_employments e ON e.hospital_id = h.id
       JOIN doctors d ON d.id = e.doctor_id JOIN users u ON u.id = d.user_id
      ORDER BY h.public_id, u.email`,
  );

  // The application on this database, always as this role.
  const names = ['DATABASE_URL', RUNTIME_URL_ENV, 'REDIS_URL'] as const;
  const saved = names.map((name) => [name, process.env[name]] as const);
  process.env['DATABASE_URL'] = onDatabase();
  process.env[RUNTIME_URL_ENV] = runtimeUrl;
  process.env['REDIS_URL'] = redis.toString();
  try {
    harness = await createAuthHarness('perf-dataset');
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
}, 300_000);

afterAll(async () => {
  if (!checked) return;
  try {
    await harness?.close();
  } finally {
    await Promise.allSettled([runtime?.end(), owner?.end()]);
    const server = new Client({ connectionString: plain(SHARED_URL) });
    await server.connect();
    try {
      await server.query(`DROP DATABASE IF EXISTS "${DATABASE}" WITH (FORCE)`);
      // Every privilege the role held was in that database, so nothing can
      // keep it now, wherever the setup stopped.
      await server.query(`DROP ROLE IF EXISTS ${ROLE}`);
    } finally {
      await server.end();
    }
  }
}, 60_000);

describe('the synthetic dataset over several hospitals', { timeout: SLOW }, () => {
  it('gives every hospital doctors, patients and activity', async () => {
    expect(doctors).toHaveLength(HOSPITALS);
    const employed = await rows<{ doctors: number }>(
      owner,
      'SELECT count(*)::int AS doctors FROM doctor_employments GROUP BY hospital_id ORDER BY 1',
    );
    expect(employed.map((row) => row.doctors)).toEqual([3, 3, 4]);
    for (const table of CLINICAL_TABLES) {
      const [found] = await rows(
        owner,
        `SELECT count(DISTINCT hospital_id)::int AS hospitals,
                count(*) FILTER (WHERE hospital_id IS NULL)::int AS unowned FROM ${table}`,
      );
      expect(found, table).toEqual({ hospitals: HOSPITALS, unowned: 0 });
    }
  });

  it('has a small share of patients at two hospitals, seen at both', async () => {
    const [found] = await rows<{ patients: number; shared: number; seen: number; led: number }>(
      owner,
      `SELECT count(*)::int AS patients,
              count(*) FILTER (WHERE records = 2)::int AS shared,
              count(*) FILTER (WHERE records = 2 AND visited = 2)::int AS seen,
              count(*) FILTER (WHERE led = records)::int AS led
         FROM patients p
         JOIN (SELECT patient_id, count(*) AS records FROM hospital_medical_records GROUP BY 1) r
           ON r.patient_id = p.id
         LEFT JOIN (SELECT patient_id, count(DISTINCT hospital_id) AS visited FROM appointments GROUP BY 1) a
           ON a.patient_id = p.id
         LEFT JOIN (SELECT patient_id, count(*) AS led FROM patient_doctor_assignments
                     WHERE role = 'primary' GROUP BY 1) c
           ON c.patient_id = p.id`,
    );
    const { patients = 0, shared = 0, seen = 0, led = 0 } = found ?? {};
    expect(patients).toBe(2_000);
    expect(shared / patients).toBeGreaterThan(0.02);
    expect(shared / patients).toBeLessThan(0.1);
    expect(seen).toBeGreaterThan(0);
    // A primary doctor at every hospital that knows the patient.
    expect(led).toBe(patients);
  });

  it('keeps conversations inside one hospital, as the application does', async () => {
    const crossing = await rows(
      owner,
      `SELECT c.conversation_id FROM conversation_participants c
         JOIN doctors d ON d.user_id = c.user_id JOIN doctor_employments e ON e.doctor_id = d.id
        GROUP BY 1 HAVING count(DISTINCT e.hospital_id) > 1`,
    );
    expect(crossing).toEqual([]);
  });

  it('shows a doctor only their hospital’s patients under the restricted role', async () => {
    if (runtime === undefined) throw new Error('the runtime role is not connected');
    expect(
      await rows(
        runtime,
        `SELECT rolsuper AS super, rolbypassrls AS bypass FROM pg_roles WHERE rolname = current_user`,
      ),
    ).toEqual([{ super: false, bypass: false }]);
    // No context, no patients: what follows is the policies' doing.
    expect(await rows(runtime, 'SELECT 1 FROM patients')).toEqual([]);

    for (const doctor of doctors) {
      const expected = await patientsAt(doctor.hospital_id);
      expect(expected.length).toBeGreaterThan(0);
      expect(expected.length).toBeLessThan(2_000);
      const seen = await asDoctor<{ public_id: string }>(
        runtime,
        doctor,
        'SELECT public_id FROM patients ORDER BY 1',
      );
      expect(seen.map((row) => row.public_id)).toEqual(expected);
      for (const table of CLINICAL_TABLES) {
        const hospitals = await asDoctor<{ hospital_id: string }>(
          runtime,
          doctor,
          `SELECT DISTINCT hospital_id::text FROM ${table}`,
        );
        expect(hospitals, table).toEqual([{ hospital_id: doctor.hospital_id }]);
      }
    }
  });

  it('lets a doctor open a patient of their hospital and not another’s, through the API', async () => {
    const server = harness?.server;
    if (server === undefined) throw new Error('the application did not boot');
    for (const [index, doctor] of doctors.entries()) {
      const own = await patientsAt(doctor.hospital_id);
      const other = doctors[(index + 1) % doctors.length] as PerfDoctor;
      const foreign = (await patientsAt(other.hospital_id)).find((id) => !own.includes(id));

      const login = await request(server)
        .post('/api/v1/auth/login')
        .send({ email: doctor.email, password: PERF_PASSWORD, rememberMe: false });
      expect(login.status, JSON.stringify(login.body)).toBe(200);
      const { accessToken } = dataOf<{ accessToken: string }>(login);
      const open = (id: string | undefined) =>
        request(server)
          .get(`/api/v1/patients/${String(id)}/profile`)
          .set({ Authorization: `Bearer ${accessToken}` });
      expect((await open(own[0])).status).toBe(200);
      expect(foreign).toBeDefined();
      expect((await open(foreign)).status).toBe(404);
    }
  });

  it.each(['0', '6', 'three'])('refuses --hospitals %s', async (value) => {
    await expect(generate(value)).rejects.toMatchObject({
      stderr: expect.stringContaining('--hospitals must be 1 to 5 at scale "small"') as string,
    });
  });
});
