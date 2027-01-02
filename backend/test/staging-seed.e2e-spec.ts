import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect, createServer, type AddressInfo, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TLSSocket } from 'node:tls';

import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { removeStagingTester, seedStaging } from '../prisma/seed/staging';
import { runBootstrapCommand } from '../src/cli/bootstrap-admin.command';
import { AdminBootstrapService } from '../src/modules/auth/services/admin-bootstrap.service';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  patientRegistrationBody,
  tokenFromLink,
} from './support/auth-app';
import {
  closeThenDrop,
  createIsolatedDatabase,
  type IsolatedDatabase,
} from './support/isolated-database';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { RUNTIME_URL_ENV } from './support/runtime-role';
import { body as mailBody } from './support/smtp-sink';

/**
 * `db:seed:staging` (#494) on a database of its own, in the documented order:
 * migrations, `db:seed:production`, `admin:bootstrap`, then the real command.
 *
 * The command requires verified TLS and the test server offers none, so it
 * reaches the database through a local front that terminates TLS (as
 * `database-script-tls.e2e-spec.ts` does). The API then runs on the seeded rows.
 *
 * Under `npm run test:e2e:runtime-role` the runner's restricted role is granted
 * access to this database too, and the API connects as that role.
 *
 * The cases build on each other, in file order.
 */
vi.setConfig({ testTimeout: 90_000 });

const BACKEND = resolve(__dirname, '..');
const PREFIX = '/api/v1';
const PASSWORD = 'Staging-Tester-7!';
const TESTERS = ['ana@testers.medora.test', 'ben@testers.medora.test'];
const DAY = 86_400_000;

let dir: string;
let database: IsolatedDatabase;
let db: Client;
let front: Server;
let harness: AuthHarness;
const savedRuntimeUrl = process.env[RUNTIME_URL_ENV];

const file = (name: string): string => join(dir, name);

/** A TLS-only front for the plain test server; its certificate names `localhost`. */
async function startTlsFront(): Promise<Server> {
  const openssl = (...args: string[]) => execFileSync('openssl', args, { stdio: 'pipe' });
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '2',
    '-subj',
    '/CN=localhost',
    '-addext',
    'subjectAltName=DNS:localhost',
    '-keyout',
    file('server.key'),
    '-out',
    file('ca.pem'),
  );
  const identity = { key: readFileSync(file('server.key')), cert: readFileSync(file('ca.pem')) };
  const upstream = new URL(database.url);
  const server = createServer((socket) => {
    socket.on('error', () => undefined);
    socket.once('data', () => {
      socket.write('S');
      const tls = new TLSSocket(socket, { isServer: true, ...identity });
      tls.on('error', () => tls.destroy());
      tls.once('data', (startup: Buffer) => {
        const pg = connect(Number(upstream.port || '5432'), upstream.hostname, () => {
          pg.write(startup);
          tls.pipe(pg).pipe(tls);
        });
        pg.on('error', () => tls.destroy());
        tls.on('close', () => pg.destroy());
      });
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return server;
}

const frontPort = (): string => String((front.address() as AddressInfo).port);
const confirmation = (): string => `localhost:${frontPort()}/${database.name}`;

function stagingEnv(username?: string, password?: string): Record<string, string> {
  const url = new URL(database.url);
  url.hostname = 'localhost';
  url.port = frontPort();
  if (username !== undefined) url.username = username;
  if (password !== undefined) url.password = password;
  return {
    APP_ENV: 'staging',
    NODE_ENV: 'production',
    DATABASE_URL: url.toString(),
    DATABASE_SSL_MODE: 'verify-full',
    DATABASE_SSL_CA_FILE: file('ca.pem'),
  };
}

/** The real command with exactly these variables; no `.env` is read. */
function run(
  vars: Record<string, string>,
  ...args: string[]
): Promise<{ code: number; output: string }> {
  const env: NodeJS.ProcessEnv = { DOTENV_CONFIG_PATH: file('none.env'), ...vars };
  for (const name of ['PATH', 'HOME', 'SYSTEMROOT', 'TEMP', 'TMP']) env[name] = process.env[name];
  return new Promise((done) => {
    execFile(
      process.execPath,
      [resolve(BACKEND, 'node_modules/tsx/dist/cli.mjs'), 'prisma/seed-staging.ts', ...args],
      { cwd: BACKEND, env, timeout: 60_000 },
      (error, stdout, stderr) =>
        done({
          code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1,
          output: `${stdout}\n${stderr}`,
        }),
    );
  });
}

/** Every row of every table, as one digest per table: "changes nothing" means this is equal. */
async function snapshot(): Promise<Record<string, string>> {
  const tables = await db.query<{ name: string }>(
    `SELECT c.oid::regclass::text AS name FROM pg_class c
      WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND NOT c.relispartition ORDER BY 1`,
  );
  const digests: Record<string, string> = {};
  for (const { name } of tables.rows) {
    const { rows } = await db.query<{ d: string }>(
      `SELECT count(*) || ':' || coalesce(md5(string_agg(t::text, '|' ORDER BY t::text)), '') AS d FROM ${name} t`,
    );
    digests[name] = rows[0]?.d ?? '';
  }
  return digests;
}

async function count(sql: string, values: unknown[] = []): Promise<number> {
  const { rows } = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${sql}`, values);
  return rows[0]?.n ?? -1;
}

async function refusedWithoutWriting(
  vars: Record<string, string>,
  args: string[],
  message: string,
): Promise<void> {
  const before = await snapshot();
  const { code, output } = await run(vars, ...args);
  expect(code, output).toBe(1);
  expect(output).toContain(message);
  expect(output).not.toMatch(/postgres(ql)?:\/\//);
  expect(await snapshot()).toEqual(before);
}

/** What a tester does: "forgot password", the mailed link, a password of their own, sign in. */
async function signInThroughReset(email: string): Promise<string> {
  await request(harness.server).post(`${PREFIX}/auth/forgot-password`).send({ email }).expect(202);
  const token = tokenFromLink(mailBody(harness.sink.lastTo(email)!));
  const reset = await request(harness.server)
    .post(`${PREFIX}/auth/reset-password`)
    .send({ token, password: PASSWORD, confirmPassword: PASSWORD });
  expect(reset.status, JSON.stringify(reset.body)).toBe(204);
  const login = await request(harness.server)
    .post(`${PREFIX}/auth/login`)
    .send({ email, password: PASSWORD });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  return dataOf<{ accessToken: string }>(login).accessToken;
}

const get = (token: string, path: string) =>
  request(harness.server).get(`${PREFIX}${path}`).set('Authorization', `Bearer ${token}`);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'medora-staging-seed-'));
  database = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'stagingseed', {
    seedScript: 'prisma/seed-production.ts',
  });
  db = new Client({ connectionString: database.url });
  await db.connect();
  front = await startTlsFront();

  if (savedRuntimeUrl !== undefined && savedRuntimeUrl !== '') {
    const runtime = new URL(savedRuntimeUrl);
    const owner = (await db.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
    const template = readFileSync(join(BACKEND, 'prisma/roles/provision-runtime-role.sql'), 'utf8');
    await withRoleProvisioningLock(db, () =>
      applyRoleStatement(
        db,
        template
          .replaceAll('__RUNTIME_ROLE__', runtime.username)
          .replaceAll('__OWNER_ROLE__', owner),
      ),
    );
    runtime.pathname = `/${database.name}`;
    process.env[RUNTIME_URL_ENV] = runtime.toString();
  }
  // `loadEnv()` is memoised on first read, so the application binds to this database.
  const shared = process.env['DATABASE_URL'];
  process.env['DATABASE_URL'] = database.url;
  try {
    harness = await createAuthHarness('staging-seed');
  } finally {
    if (shared === undefined) delete process.env['DATABASE_URL'];
    else process.env['DATABASE_URL'] = shared;
  }
}, 240_000);

afterAll(async () => {
  if (savedRuntimeUrl !== undefined) process.env[RUNTIME_URL_ENV] = savedRuntimeUrl;
  await harness?.close();
  front?.close();
  try {
    await closeThenDrop(db, database);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 60_000);

describe('refusals, each before any write', () => {
  it.each([
    ['APP_ENV=production', { APP_ENV: 'production' }],
    ['APP_ENV=development', { APP_ENV: 'development' }],
    ['APP_ENV=test', { APP_ENV: 'test' }],
    ['an unset APP_ENV, NODE_ENV=production', { APP_ENV: undefined }],
  ])('%s', async (_case, change: Record<string, string | undefined>) => {
    const vars = Object.fromEntries(
      Object.entries({ ...stagingEnv(), ...change }).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    );
    await refusedWithoutWriting(
      vars,
      ['--confirm-database', confirmation()],
      'APP_ENV must be exactly "staging"',
    );
  });

  it('a missing confirmation, and one that names another database', async () => {
    await refusedWithoutWriting(stagingEnv(), [], 'name the target with --confirm-database');
    await refusedWithoutWriting(
      stagingEnv(),
      ['--confirm-database', `localhost:${frontPort()}/medora_test`],
      'is not the database this command would connect to',
    );
  });

  it('a connection without verified TLS', async () => {
    const plain = new URL(database.url);
    await refusedWithoutWriting(
      { ...stagingEnv(), DATABASE_URL: database.url, DATABASE_SSL_MODE: 'disable' },
      ['--confirm-database', `${plain.hostname}:${plain.port}/${database.name}`],
      'must be verify-full in staging',
    );
  });

  it.each([
    [
      'hospitals: 1',
      `INSERT INTO hospitals (public_id, name, updated_at) VALUES ('hsp_x', 'Someone else''s', now())`,
      `DELETE FROM hospitals WHERE public_id = 'hsp_x'`,
    ],
    [
      'patients: 1',
      `INSERT INTO patients (public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
        VALUES ('PT-1', '4411-27', 'Unmarked', '1990-01-01', 'female', 'O+', '1', now())`,
      `DELETE FROM patients WHERE mrn = '4411-27'`,
    ],
    [
      'accounts: 1',
      `INSERT INTO users (public_id, first_name, last_name, display_name, email, phone, role_id, terms_accepted_at, privacy_accepted_at, updated_at)
        SELECT 'usr_x', 'U', 'N', 'Unmarked', 'x@x.test', '1', id, now(), now(), now() FROM roles WHERE code = 'patient'`,
      `DELETE FROM users WHERE public_id = 'usr_x'`,
    ],
    [
      'administrators beyond the first: 1',
      `INSERT INTO users (public_id, first_name, last_name, display_name, email, phone, role_id, terms_accepted_at, privacy_accepted_at, updated_at)
        SELECT 'usr_a' || n, 'U', 'N', 'Admin', 'a' || n || '@x.test', '1', id, now(), now(), now() FROM roles, generate_series(1, 2) n WHERE code = 'admin'`,
      `DELETE FROM users WHERE public_id LIKE 'usr_a%'`,
    ],
  ])(
    'a database holding data the seed did not create (%s), even with --accept-tester-rows',
    async (found, insert, remove) => {
      await db.query(insert);
      try {
        await refusedWithoutWriting(
          stagingEnv(),
          ['--confirm-database', confirmation(), '--accept-tester-rows'],
          found,
        );
      } finally {
        await db.query(remove);
      }
    },
  );

  it('real data hidden from the counts by a search_path in the URL', async () => {
    const tables = ['hospitals', 'patients', 'users', 'roles', 'staff_members'];
    await db.query(
      `CREATE SCHEMA decoy; ${tables.map((name) => `CREATE TABLE decoy.${name} (LIKE public.${name});`).join(' ')}
       INSERT INTO hospitals (public_id, name, updated_at) VALUES ('hsp_x', 'Someone else''s', now())`,
    );
    try {
      const url = new URL(stagingEnv()['DATABASE_URL']!);
      url.searchParams.set('options', '-c search_path=decoy,public');
      await refusedWithoutWriting(
        { ...stagingEnv(), DATABASE_URL: url.toString() },
        ['--confirm-database', confirmation()],
        'hospitals: 1',
      );
    } finally {
      await db.query(`DELETE FROM hospitals WHERE public_id = 'hsp_x'; DROP SCHEMA decoy CASCADE`);
    }
  });

  it('a role Row-Level Security applies to, which could not see such data', async () => {
    const role = `medora_e2e_stagingseed_${randomUUID().slice(0, 8)}`;
    await db.query(`CREATE ROLE ${role} LOGIN PASSWORD 'pw' NOSUPERUSER NOBYPASSRLS`);
    try {
      await db.query(`GRANT SELECT ON hospitals, patients, users, roles, staff_members TO ${role}`);
      await refusedWithoutWriting(
        stagingEnv(role, 'pw'),
        ['--confirm-database', confirmation()],
        'Row-Level Security applies to this connection',
      );
    } finally {
      await db.query(`DROP OWNED BY ${role}`);
      await db.query(`DROP ROLE ${role}`);
    }
  });
});

describe('the documented order', () => {
  it('admin:bootstrap succeeds after the reference data, and then the seed runs beside the administrator', async () => {
    const lines: string[] = [];
    const code = await runBootstrapCommand(
      ['--email', 'first-admin@medora.test', '--confirm'],
      () =>
        Promise.resolve({
          service: harness.app.get(AdminBootstrapService),
          close: () => Promise.resolve(),
        }),
      { log: (line) => lines.push(line), error: (line) => lines.push(line) },
    );
    expect(code, lines.join('\n')).toBe(0);
    const accepted = await request(harness.server)
      .post(`${PREFIX}/auth/admin-invitations/accept`)
      .send({
        token: tokenFromLink(mailBody(harness.sink.lastTo('first-admin@medora.test')!)),
        password: PASSWORD,
      });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);

    writeFileSync(file('testers.txt'), `# testers\n${TESTERS.join('\n')}\n`);
    const { code: seeded, output } = await run(
      stagingEnv(),
      '--confirm-database',
      confirmation(),
      '--testers-file',
      file('testers.txt'),
    );
    expect(seeded, output).toBe(0);
    expect(output).toContain('hospitals 2 · doctors 4 · patients 4 · testers 2');
    expect(output).toMatch(/Tester on line 2: usr_staging_t_[0-9a-f]{12}/);
    for (const address of TESTERS) expect(output).not.toContain(address);
  });

  it('creates the required rows, no password and no administrator', async () => {
    expect(await count(`hospital_departments`)).toBe(4);
    expect(await count(`clinic_working_days WHERE hospital_id IS NOT NULL`)).toBe(14);
    expect(await count(`doctor_specialties WHERE is_primary`)).toBe(4);
    expect(
      await count(
        `doctors d JOIN doctor_employments e ON e.doctor_id = d.id AND e.ended_at IS NULL WHERE d.verification_status = 'verified'`,
      ),
    ).toBe(4);
    expect(
      await count(
        `doctor_availability a WHERE a.hospital_id IS NULL OR a.doctor_employment_id IS NULL`,
      ),
    ).toBe(0);
    expect(await count(`patients p JOIN users u ON u.id = p.user_id`)).toBe(2);
    expect(await count(`hospital_medical_records`)).toBe(6);
    expect(await count(`appointments WHERE status = 'completed' AND starts_at < now()`)).toBe(6);
    expect(
      await count(
        `appointments WHERE status = 'confirmed' AND published_slot_id IS NOT NULL AND starts_at > now()`,
      ),
    ).toBe(4);
    expect(await count(`lab_results WHERE flag = 'normal'`)).toBeGreaterThanOrEqual(6);
    // The one credential and the one administrator are the bootstrap's.
    expect(
      await count(
        `user_credentials c JOIN users u ON u.id = c.user_id WHERE u.public_id LIKE 'usr_staging%'`,
      ),
    ).toBe(0);
    expect(await count(`users u JOIN roles r ON r.id = u.role_id WHERE r.code = 'admin'`)).toBe(1);
    expect(
      await count(`users WHERE public_id LIKE 'usr_staging%' AND email NOT LIKE '%.test'`),
    ).toBe(0);
  });

  it('a second run changes nothing, with and without the testers file', async () => {
    const before = await snapshot();
    for (const extra of [['--testers-file', file('testers.txt')], []]) {
      const { code, output } = await run(
        stagingEnv(),
        '--confirm-database',
        confirmation(),
        ...extra,
      );
      expect(code, output).toBe(0);
      expect(output).toContain('hospitals 0 · doctors 0 · patients 0 · testers 0 · slots 0');
    }
    expect(await snapshot()).toEqual(before);
  });

  it('nor does one whose URL sets another time zone', async () => {
    const before = await snapshot();
    const url = new URL(stagingEnv()['DATABASE_URL']!);
    url.searchParams.set('options', '-c TimeZone=Asia/Tokyo');
    const { code, output } = await run(
      { ...stagingEnv(), DATABASE_URL: url.toString() },
      '--confirm-database',
      confirmation(),
    );
    expect(code, output).toBe(0);
    expect(output).toContain('slots 0');
    expect(await snapshot()).toEqual(before);
  });
});

describe('through the API', () => {
  let tester: string;
  let doctorNorth: string;
  let doctorSouth: string;

  it('a tester sets a password through the mailed link, finds a doctor and books a slot', async () => {
    tester = await signInThroughReset(TESTERS[0]!);

    const hospitals = dataOf<{ items?: { id: string; name: string }[] }>(
      await get(tester, '/patient/hospitals').expect(200),
    );
    expect(JSON.stringify(hospitals)).toContain('Staging North Hospital');
    const doctors = await get(tester, '/patient/doctors?q=Alder').expect(200);
    const list = dataOf<{ items: { id: string; hospital: { name: string } }[] }>(doctors).items;
    expect(list).toHaveLength(1);
    expect(list[0]!.hospital.name).toContain('Staging North');

    const from = new Date().toISOString();
    const to = new Date(Date.now() + 20 * DAY).toISOString();
    const slots = dataOf<{ id: string }[]>(
      await get(tester, `/patient/doctors/${list[0]!.id}/slots?from=${from}&to=${to}`).expect(200),
    );
    expect(slots.length).toBeGreaterThan(20);
    const booked = await request(harness.server)
      .post(`${PREFIX}/me/appointments`)
      .set('Authorization', `Bearer ${tester}`)
      .set('Idempotency-Key', randomUUID())
      .send({ slotId: slots[0]!.id, reason: 'Trying the app' });
    expect(booked.status, JSON.stringify(booked.body)).toBe(201);

    // Their own fictional visit and the booking; nobody else's.
    expect(
      await count(
        `appointments a JOIN patients p ON p.id = a.patient_id JOIN users u ON u.id = p.user_id WHERE u.email = $1`,
        [TESTERS[0]],
      ),
    ).toBe(2);
    const mine = JSON.stringify((await get(tester, '/me/appointments').expect(200)).body);
    expect(mine.match(/"APT-\d+"/g)?.length).toBeGreaterThanOrEqual(1);
    const results = await get(tester, '/me/lab-orders').expect(200);
    expect(JSON.stringify(results.body)).toMatch(/LAB-\d+/);
  });

  it('a doctor of one hospital cannot read the other hospital’s patient, in either direction', async () => {
    doctorNorth = await signInThroughReset('doctor-1@staging.medora.test');
    doctorSouth = await signInThroughReset('doctor-3@staging.medora.test');
    const handleOf = async (mrn: string): Promise<string> =>
      (await db.query<{ id: string }>('SELECT public_id AS id FROM patients WHERE mrn = $1', [mrn]))
        .rows[0]!.id;
    const north = await handleOf('STG-P-0001');
    const south = await handleOf('STG-P-0003');

    for (const [token, own, other, name] of [
      [doctorNorth, north, south, 'Coral'],
      [doctorSouth, south, north, 'Amber'],
    ] as const) {
      const readable = await get(token, `/patients/${own}`);
      expect(readable.status, JSON.stringify(readable.body)).toBe(200);
      await get(token, `/patients/${own}/labs`).expect(200);
      await get(token, `/patients/${other}`).expect(404);
      await get(token, `/patients/${other}/labs`).expect(404);
      const list = await get(token, '/patients').expect(200);
      expect(JSON.stringify(list.body)).not.toContain(name);
    }
    // And a tester reaches no staff route at all.
    expect((await get(tester, `/patients/${north}`)).status).toBeGreaterThanOrEqual(403);
  });
});

describe('later runs', () => {
  const later = (days: number) => ({
    database: database.name,
    now: new Date(Date.now() + days * DAY),
  });

  it('adds slots for the moved window only: no duplicate, no overlap, nothing booked or withdrawn touched', async () => {
    await db.query(`UPDATE published_slots s SET withdrawn_at = now() WHERE id = (
      SELECT id FROM published_slots x WHERE NOT EXISTS (SELECT 1 FROM appointments a WHERE a.published_slot_id = x.id)
       ORDER BY starts_at DESC LIMIT 1)`);
    const rows = async (): Promise<Map<string, string>> =>
      new Map(
        (
          await db.query<{ id: string; row: string }>(
            'SELECT id::text, s::text AS row FROM published_slots s',
          )
        ).rows.map((r) => [r.id, r.row]),
      );
    const before = await rows();
    const appointments = (await snapshot())['appointments'];

    const topped = await seedStaging(harness.prisma, later(10));
    expect(topped.created).toMatchObject({ hospitals: 0, doctors: 0, patients: 0, testers: 0 });
    expect(topped.created.slots).toBeGreaterThan(0);
    const after = await rows();
    expect(after.size).toBe(before.size + topped.created.slots);
    for (const [id, row] of before) expect(after.get(id)).toBe(row);
    expect((await snapshot())['appointments']).toBe(appointments);
    expect(
      await count(`published_slots a JOIN published_slots b ON a.doctor_employment_id = b.doctor_employment_id AND a.id < b.id
        AND a.starts_at < b.starts_at + make_interval(mins => b.duration_minutes)
        AND b.starts_at < a.starts_at + make_interval(mins => a.duration_minutes)`),
    ).toBe(0);
    // All inside 09:00–17:00 and outside the break, on the hospital's own clock.
    expect(
      await count(`published_slots s JOIN hospitals h ON h.id = s.hospital_id
        WHERE to_char(s.starts_at AT TIME ZONE h.timezone, 'HH24:MI') NOT IN ('09:00', '10:00', '11:00', '14:00', '15:00')`),
    ).toBe(0);

    // A withdrawn start time counts as taken: it does not come back.
    expect(
      await count(
        `(SELECT 1 FROM published_slots GROUP BY doctor_employment_id, starts_at HAVING count(*) > 1) d`,
      ),
    ).toBe(0);

    expect((await seedStaging(harness.prisma, later(10))).created.slots).toBe(0);
  });

  it('keeps clock times across the clock changes of both hospitals', async () => {
    for (const now of ['2027-03-20T12:00:00Z', '2027-04-20T12:00:00Z', '2027-10-20T12:00:00Z']) {
      await seedStaging(harness.prisma, { database: database.name, now: new Date(now) });
    }
    expect(
      await count(`published_slots s JOIN hospitals h ON h.id = s.hospital_id
        WHERE to_char(s.starts_at AT TIME ZONE h.timezone, 'HH24:MI') NOT IN ('09:00', '10:00', '11:00', '14:00', '15:00')`),
    ).toBe(0);
  });

  it('respects time off and an ended employment', async () => {
    const now = new Date('2027-06-01T12:00:00Z');
    const doctor = async (number: number) =>
      (
        await db.query<{ doctor: string; employment: string }>(
          `SELECT d.id AS doctor, e.id AS employment FROM users u JOIN doctors d ON d.user_id = u.id
             JOIN doctor_employments e ON e.doctor_id = d.id WHERE u.public_id = $1`,
          [`usr_staging_doctor_${String(number)}`],
        )
      ).rows[0]!;
    const away = await doctor(2);
    const gone = await doctor(4);
    const employment = await harness.prisma.doctorEmployment.findUniqueOrThrow({
      where: { id: away.employment },
    });
    await harness.prisma.doctorTimeOff.create({
      data: {
        doctorId: away.doctor,
        hospitalId: employment.hospitalId,
        doctorEmploymentId: away.employment,
        startsAt: new Date('2027-06-01T00:00:00Z'),
        endsAt: new Date('2027-07-01T00:00:00Z'),
        kind: 'vacation',
        autoBehavior: 'block-new',
      },
    });
    await db.query('UPDATE doctor_employments SET ended_at = now() WHERE id = $1', [
      gone.employment,
    ]);
    await seedStaging(harness.prisma, { database: database.name, now });
    const inJune = `published_slots WHERE doctor_employment_id = $1 AND starts_at >= '2027-06-01' AND starts_at < '2027-07-01'`;
    expect(await count(inJune, [away.employment])).toBe(0);
    expect(await count(inJune, [gone.employment])).toBe(0);
    expect(await count(inJune, [(await doctor(1)).employment])).toBeGreaterThan(0);
    expect(await count(`doctor_employments WHERE ended_at IS NOT NULL`)).toBe(1);
  });

  it('stops when testers added records of their own, unless the operator accepts them', async () => {
    await db.query(
      `INSERT INTO hospitals (public_id, name, updated_at) VALUES ('hsp_tester', 'Made in the app', now())`,
    );
    try {
      const args = ['--confirm-database', confirmation()];
      await refusedWithoutWriting(
        stagingEnv(),
        args,
        'records were added since the first run (hospitals: 1)',
      );
      const { code, output } = await run(stagingEnv(), ...args, '--accept-tester-rows');
      expect(code, output).toBe(0);
    } finally {
      await db.query(`DELETE FROM hospitals WHERE public_id = 'hsp_tester'`);
    }
  });

  it('refuses an address that belongs to an account it did not create, without printing it', async () => {
    writeFileSync(file('taken.txt'), 'new@testers.medora.test\nfirst-admin@medora.test\n');
    const before = await snapshot();
    const { code, output } = await run(
      stagingEnv(),
      '--confirm-database',
      confirmation(),
      '--testers-file',
      file('taken.txt'),
    );
    expect(code, output).toBe(1);
    expect(output).toContain('line 2: the address already belongs to an account');
    expect(output).not.toContain('first-admin');
    expect(await snapshot()).toEqual(before);
  });
});

describe('removing one tester', () => {
  const accountOf = async (email: string): Promise<string> =>
    (await db.query<{ id: string }>('SELECT public_id AS id FROM users WHERE email = $1', [email]))
      .rows[0]!.id;
  const remove = (account: string) =>
    removeStagingTester(harness.prisma, { database: database.name, account });
  /** A client whose transaction is `tx`, so that a test can roll back what the command did. */
  const joinedTo = (tx: object) =>
    ({
      $transaction: (work: (inner: object) => Promise<unknown>) => work(tx),
    }) as unknown as typeof harness.prisma;

  it('refuses any account that is not a seeded tester', async () => {
    const before = await snapshot();
    const admin = await accountOf('first-admin@medora.test');
    for (const account of [
      admin,
      'usr_staging_doctor_1',
      'usr_staging_t_%',
      'usr_staging_t_unknown',
    ]) {
      await expect(remove(account)).rejects.toThrow('No tester account of this seed');
    }
    expect(await snapshot()).toEqual(before);
  });

  it('never deletes a record that staff relinked to another account', async () => {
    const [a, b] = [await accountOf(TESTERS[0]!), await accountOf(TESTERS[1]!)];
    const link = (record: string, account: string | null) =>
      db.query(
        `UPDATE patients SET user_id = (SELECT id FROM users WHERE public_id = $2)
          WHERE mrn = 'STG-T-' || substr($1, length('usr_staging_t_') + 1)`,
        [record, account],
      );
    await link(a, null);
    await link(b, null);
    await link(a, b); // B now uses the record made for A.
    try {
      const before = await snapshot();
      await expect(remove(b)).rejects.toThrow('did not create for it');
      await expect(remove(a)).rejects.toThrow('linked to another account');
      expect(await snapshot()).toEqual(before);

      // The same relink, still uncommitted when the removal starts.
      await link(a, null);
      await db.query('BEGIN');
      await link(a, b);
      const removal = expect(remove(a)).rejects.toThrow('linked to another account');
      await new Promise((done) => setTimeout(done, 500));
      const linked = await snapshot();
      await db.query('COMMIT');
      await removal;
      expect(await snapshot()).toEqual(linked);
    } finally {
      await link(a, null);
      await link(a, a);
      await link(b, b);
    }
  });

  it('refuses while the tester has an uploaded file', async () => {
    const account = await accountOf(TESTERS[0]!);
    await db.query(
      `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, uploaded_by)
      SELECT 'k', 'n', 'text/plain', 1, repeat('0', 64), 'patient_document', id FROM users WHERE public_id = $1`,
      [account],
    );
    const before = await snapshot();
    await expect(remove(account)).rejects.toThrow('uploaded files');
    expect(await snapshot()).toEqual(before);
    await db.query(`DELETE FROM files WHERE storage_key = 'k'`);
  });

  // Tables a delete of the account reaches that can lead to a patient. A new one needs a check in `removeStagingTester`.
  it('knows every table through which the account reaches a patient', async () => {
    const { rows } = await db.query<{ name: string }>(`
      WITH RECURSIVE reached AS (
        SELECT unnest(ARRAY['users', 'messages']::regclass[]) AS name
        UNION SELECT c.conrelid::regclass FROM pg_constraint c JOIN reached r ON c.confrelid = r.name
               WHERE c.contype = 'f' AND c.confdeltype = 'c')
      SELECT name::text FROM reached r WHERE EXISTS (
        SELECT 1 FROM pg_attribute a WHERE a.attname = 'patient_id' AND (a.attrelid = r.name OR a.attrelid IN
          (SELECT confrelid FROM pg_constraint WHERE conrelid = r.name AND contype = 'f'))) ORDER BY 1`);
    expect(rows.map((row) => row.name)).toEqual([
      'ai_conversations',
      'ai_messages', // of an AI conversation
      'conversation_participants',
      'messages',
      'notification_deliveries', // of a notification
      'notifications',
      'patient_access_grants',
      'patient_doctor_assignments', // of a doctor profile
    ]);
  });

  const THREAD = '00000000-0000-4000-8000-000000000494';
  // `$1` is the tester; `o` is another patient.
  const ABOUT_ANOTHER = `FROM users u, patients o WHERE u.public_id = $1 AND o.mrn = 'STG-P-0001'`;
  it.each([
    [
      'message',
      `INSERT INTO messages (conversation_id, author_id, body, updated_at) SELECT '${THREAD}', u.id, 'Fictional', now()`,
      `DELETE FROM messages WHERE conversation_id = '${THREAD}'`,
    ],
    [
      'conversation membership',
      `INSERT INTO conversation_participants (conversation_id, user_id) SELECT '${THREAD}', u.id`,
      `DELETE FROM conversation_participants WHERE conversation_id = '${THREAD}'`,
    ],
    [
      'notification',
      `INSERT INTO notifications (recipient_id, patient_id, title, body, category, kind, sender)
       SELECT u.id, o.id, 'About another', 'Fictional', 'patients', 'update', 'Fictional'`,
      `DELETE FROM notifications WHERE title = 'About another'`,
    ],
    [
      'AI conversation',
      `INSERT INTO ai_conversations (owner_id, patient_id, title, updated_at) SELECT u.id, o.id, 'About another', now()`,
      `DELETE FROM ai_conversations WHERE title = 'About another'`,
    ],
    [
      'access grant',
      `INSERT INTO patient_access_grants (grantee_user_id, patient_id, scope, reason, granted_by, updated_at)
       SELECT u.id, o.id, 'view', 'About another', (SELECT id FROM users WHERE email = 'first-admin@medora.test'), now()`,
      `DELETE FROM patient_access_grants WHERE reason = 'About another'`,
    ],
    [
      'doctor profile',
      `INSERT INTO doctors (user_id, full_name, license_number, specialty, contact_email, contact_phone, updated_at)
       SELECT u.id, 'Fictional', 'STG-494', 'Cardiology', 'd@staging.medora.test', '+1-555-0140', now()`,
      `DELETE FROM doctors WHERE license_number = 'STG-494'`,
    ],
    [
      'invitation it sent',
      `INSERT INTO admin_invitations (invited_by, email, token_hash, role_id, expires_at)
       SELECT u.id, 'invited@staging.medora.test', 'stg-494', u.role_id, now()`,
      `DELETE FROM admin_invitations WHERE token_hash = 'stg-494'`,
    ],
  ])('refuses while the account has data that is not its own: %s', async (_what, insert, undo) => {
    const account = await accountOf(TESTERS[0]!);
    await db.query(
      `INSERT INTO conversations (id, patient_id, updated_at) SELECT $1, id, now() FROM patients WHERE mrn = 'STG-P-0001'`,
      [THREAD],
    );
    try {
      await db.query(`${insert} ${ABOUT_ANOTHER}`, [account]);
      const before = await snapshot();
      await expect(remove(account)).rejects.toThrow('data about another patient');
      expect(await snapshot()).toEqual(before);
    } finally {
      await db.query(undo);
      await db.query('DELETE FROM conversations WHERE id = $1', [THREAD]);
    }
  });

  it.each([
    [
      'laboratory order',
      `INSERT INTO lab_attachments (lab_order_id, file_id, name, kind, size_kb, updated_at)
       SELECT o.id, f.id, 'n', 'report', 1, now() FROM f, lab_orders o JOIN p ON p.id = o.patient_id`,
    ],
    [
      'medical record',
      `INSERT INTO record_attachments (record_id, file_id, name, kind, size_kb, updated_at)
       SELECT r.id, f.id, 'n', 'referral', 1, now() FROM f, medical_records r JOIN p ON p.id = r.patient_id`,
    ],
    [
      'message',
      `INSERT INTO message_attachments (message_id, file_id, name, kind, size_bytes)
       SELECT m.id, f.id, 'n', 'file', 1 FROM f, messages m WHERE m.conversation_id = '${THREAD}'`,
    ],
  ])('refuses while staff are attaching a file to a %s of the tester', async (_what, attach) => {
    const account = await accountOf(TESTERS[0]!);
    const owner = `FROM users u JOIN patients p ON p.user_id = u.id
      JOIN hospital_medical_records h ON h.patient_id = p.id WHERE u.public_id = $1`;
    await db.query(
      `INSERT INTO medical_records (public_id, patient_id, hospital_id, hospital_medical_record_id, doctor_id, doctor_employment_id,
                                    visit_date, visit_type, chief_complaint, history_of_present_illness, physical_examination, updated_at)
       SELECT 'MR-494494', p.id, h.hospital_id, h.id, a.doctor_id, a.doctor_employment_id, now(), 'Consultation', 'f', 'f', 'f', now()
         FROM (SELECT p.* FROM patients p JOIN users u ON u.id = p.user_id WHERE u.public_id = $1) p
         JOIN hospital_medical_records h ON h.patient_id = p.id
         JOIN patient_doctor_assignments a ON a.patient_id = p.id LIMIT 1`,
      [account],
    );
    await db.query(
      `INSERT INTO conversations (id, patient_id, hospital_id, hospital_medical_record_id, updated_at)
       SELECT '${THREAD}', p.id, h.hospital_id, h.id, now() ${owner}`,
      [account],
    );
    await db.query(
      `INSERT INTO messages (conversation_id, body, updated_at) VALUES ('${THREAD}', 'Fictional', now())`,
    );
    try {
      await db.query(
        `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, hospital_id)
         SELECT 'k', 'n', 'text/plain', 1, repeat('0', 64), 'lab_attachment', h.hospital_id ${owner}`,
        [account],
      );
      await db.query('BEGIN');
      const attached = await db.query(
        `WITH p AS (SELECT p.id ${owner}), f AS (SELECT id FROM files WHERE storage_key = 'k') ${attach}`,
        [account],
      );
      expect(attached.rowCount).toBeGreaterThan(0);
      const removal = expect(remove(account)).rejects.toThrow('being changed right now');
      await new Promise((done) => setTimeout(done, 500));
      const during = await snapshot();
      await db.query('COMMIT');
      await removal;
      expect(await snapshot()).toEqual(during);
      await expect(remove(account)).rejects.toThrow('uploaded files');
    } finally {
      await db.query('ROLLBACK');
      for (const table of ['lab_attachments', 'record_attachments', 'message_attachments']) {
        await db.query(
          `DELETE FROM ${table} WHERE file_id IN (SELECT id FROM files WHERE storage_key = 'k')`,
        );
      }
      await db.query(`DELETE FROM files WHERE storage_key = 'k'`);
      await db.query('DELETE FROM messages WHERE conversation_id = $1', [THREAD]);
      await db.query('DELETE FROM conversations WHERE id = $1', [THREAD]);
      await db.query(`DELETE FROM medical_records WHERE public_id = 'MR-494494'`);
    }
  });

  it.each([
    [
      'queue_entries',
      `(patient_id, hospital_id, ticket, patient_name, reason, estimated_minutes, updated_at)
       SELECT p.id, h.id, 'Q-494', 'Fictional', 'Fictional', 5, now()`,
    ],
    [
      'waiting_room_entries',
      `(patient_id, hospital_id, area, patient_name, updated_at) SELECT p.id, h.id, 'Fictional', 'Fictional', now()`,
    ],
  ])(
    'refuses under a legal hold on a hospital that has only %s of the tester',
    async (table, row) => {
      const account = await accountOf(TESTERS[0]!);
      const before = await snapshot();
      await expect(
        harness.prisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(
            `INSERT INTO ${table} ${row} FROM hospitals h, patients p JOIN users u ON u.id = p.user_id
            WHERE u.public_id = $1 AND h.public_id = 'hosp_staging_south'`,
            account,
          );
          await tx.$executeRaw`
          INSERT INTO legal_holds (category, subject_type, subject_id, hospital_id, reason, placed_by)
          SELECT (SELECT category FROM retention_policies ORDER BY 1 LIMIT 1), 'hospital', h.id, h.id, 'Fictional hold', u.id
            FROM hospitals h, users u WHERE h.public_id = 'hosp_staging_south' AND u.public_id = ${account}`;
          await removeStagingTester(joinedTo(tx), { database: database.name, account });
          throw new Error('removed');
        }),
      ).rejects.toThrow('legal hold');
      expect(await snapshot()).toEqual(before);
    },
  );

  it('refuses while a message the tester wrote in a thread about no patient has a file', async () => {
    const account = await accountOf(TESTERS[0]!);
    await db.query('INSERT INTO conversations (id, updated_at) VALUES ($1, now())', [THREAD]);
    try {
      await db.query(
        `INSERT INTO messages (conversation_id, author_id, body, updated_at)
         SELECT '${THREAD}', id, 'Fictional', now() FROM users WHERE public_id = $1`,
        [account],
      );
      await db.query(
        `INSERT INTO files (storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind)
         VALUES ('k', 'n', 'text/plain', 1, repeat('0', 64), 'message_attachment')`,
      );
      const attach = () =>
        db.query(
          `INSERT INTO message_attachments (message_id, file_id, name, kind, size_bytes)
           SELECT m.id, f.id, 'n', 'file', 1 FROM messages m, files f
            WHERE m.conversation_id = '${THREAD}' AND f.storage_key = 'k'`,
        );
      await attach();
      const before = await snapshot();
      await expect(remove(account)).rejects.toThrow('uploaded files');
      expect(await snapshot()).toEqual(before);

      // The same attachment, still uncommitted when the removal starts.
      await db.query('DELETE FROM message_attachments');
      await db.query('BEGIN');
      await attach();
      const removal = expect(remove(account)).rejects.toThrow('being changed right now');
      await new Promise((done) => setTimeout(done, 500));
      await db.query('COMMIT');
      await removal;
    } finally {
      await db.query('ROLLBACK');
      await db.query('DELETE FROM messages WHERE conversation_id = $1', [THREAD]);
      await db.query('DELETE FROM conversations WHERE id = $1', [THREAD]);
      await db.query(`DELETE FROM files WHERE storage_key = 'k'`);
    }
  });

  it('waits for a hold being set on a retention category, then refuses', async () => {
    const account = await accountOf(TESTERS[0]!);
    const hold = (on: boolean) =>
      db.query(`UPDATE retention_policies SET legal_hold = $1 WHERE category = 'messages'`, [on]);
    try {
      await db.query('BEGIN');
      await hold(true);
      const removal = expect(remove(account)).rejects.toThrow('legal hold');
      await new Promise((done) => setTimeout(done, 500));
      await db.query('COMMIT');
      await removal;
      const before = await snapshot();
      await expect(remove(account)).rejects.toThrow('legal hold');
      expect(await snapshot()).toEqual(before);
    } finally {
      await db.query('ROLLBACK');
      await hold(false);
    }
  });

  it.each(['patient', 'user', 'hospital'])('refuses under a legal hold on the %s', async (type) => {
    const account = await accountOf(TESTERS[0]!);
    const before = await snapshot();
    // Holds are append-only, so the hold lives in a transaction that is rolled back.
    await expect(
      harness.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO legal_holds (category, subject_type, subject_id, hospital_id, reason, placed_by)
          SELECT (SELECT category FROM retention_policies ORDER BY 1 LIMIT 1), ${type},
                 CASE ${type} WHEN 'patient' THEN p.id WHEN 'user' THEN u.id ELSE r.hospital_id END,
                 r.hospital_id, 'Fictional hold', u.id
            FROM users u JOIN patients p ON p.user_id = u.id
            JOIN hospital_medical_records r ON r.patient_id = p.id WHERE u.public_id = ${account}`;
        await removeStagingTester(joinedTo(tx), { database: database.name, account });
      }),
    ).rejects.toThrow('legal hold');
    expect(await snapshot()).toEqual(before);
  });

  it('changes nothing when PostgreSQL will not release a row', async () => {
    const account = await accountOf(TESTERS[0]!);
    await db.query(
      'CREATE TABLE staging_seed_keeps (patient_id uuid REFERENCES patients ON DELETE RESTRICT)',
    );
    try {
      await db.query(
        `INSERT INTO staging_seed_keeps SELECT p.id FROM patients p JOIN users u ON u.id = p.user_id
        WHERE u.public_id = $1`,
        [account],
      );
      const before = await snapshot();
      await expect(remove(account)).rejects.toThrow();
      expect(await snapshot()).toEqual(before);
    } finally {
      await db.query('DROP TABLE staging_seed_keeps');
    }
  });

  it('deletes the account and its patient data, the booking included, and nothing of anyone else', async () => {
    const audit = await count('audit_events');
    const others = await count(`patients WHERE mrn NOT LIKE 'STG-T-%'`);
    const { code, output } = await run(
      stagingEnv(),
      '--confirm-database',
      confirmation(),
      '--remove-tester',
      await accountOf(TESTERS[0]!),
    );
    expect(code, output).toBe(0);
    expect(await count(`users WHERE email = $1`, [TESTERS[0]])).toBe(0);
    expect(await count(`login_events WHERE attempted_email = $1`, [TESTERS[0]])).toBe(0);
    expect(await count(`patients WHERE mrn LIKE 'STG-T-%'`)).toBe(1);
    expect(await count(`patients WHERE mrn NOT LIKE 'STG-T-%'`)).toBe(others);
    expect(await count(`hospital_medical_records`)).toBe(5);
    expect(await count('audit_events')).toBe(audit);

    // A run that only adds slots does not bring the tester back or invent placeholders.
    expect((await seedStaging(harness.prisma, { database: database.name })).created.testers).toBe(
      0,
    );
  });

  it('leaves every table as it was before the tester was added', async () => {
    const before = await snapshot();
    const added = await seedStaging(harness.prisma, {
      database: database.name,
      testers: [{ line: 1, email: 'cleo@testers.medora.test' }],
    });
    expect(added.created).toMatchObject({ testers: 1, slots: 0 });
    expect(await snapshot()).not.toEqual(before);
    await remove(added.testers[0]!.account);
    expect(await snapshot()).toEqual(before);
  });

  it('invents no placeholder testers in a later run, even when every tester was removed', async () => {
    const undone = new Error('undone');
    await expect(
      harness.prisma.$transaction(async (tx) => {
        const target = { database: database.name };
        const testers = await db.query<{ account: string }>(
          `SELECT public_id AS account FROM users WHERE public_id LIKE 'usr\\_staging\\_t\\_%'`,
        );
        expect(testers.rows.length).toBeGreaterThan(0);
        for (const { account } of testers.rows) {
          await removeStagingTester(joinedTo(tx), { ...target, account });
        }
        expect((await seedStaging(joinedTo(tx), target)).created.testers).toBe(0);
        throw undone;
      }),
    ).rejects.toBe(undone);
  });

  // Last: a hold is append-only, so this one stays until the database is dropped.
  it('waits for a legal hold that is being placed, then refuses', async () => {
    const account = await accountOf(TESTERS[1]!);
    await db.query('BEGIN');
    await db.query(
      `INSERT INTO legal_holds (category, subject_type, subject_id, hospital_id, reason, placed_by)
       SELECT (SELECT category FROM retention_policies ORDER BY 1 LIMIT 1), 'patient', p.id, r.hospital_id, 'Fictional hold', u.id
         FROM users u JOIN patients p ON p.user_id = u.id
         JOIN hospital_medical_records r ON r.patient_id = p.id WHERE u.public_id = $1`,
      [account],
    );
    const removal = expect(remove(account)).rejects.toThrow('legal hold');
    await new Promise((done) => setTimeout(done, 500));
    await db.query('COMMIT');
    await removal;
    expect(await count('users WHERE public_id = $1', [account])).toBe(1);
  });
});

/**
 * `deploy/staging/staging.sh`, the way the operator runs the seed. `docker` is replaced by a
 * stand-in that runs the container's command here: the seed against this database, and `psql`
 * through the test connection. So the script's own arguments are what is tested.
 */
describe('staging.sh on a database testers have used', () => {
  const REGISTERED = 'dana@testers.medora.test';
  // Of doctors still employed: an earlier case ended one employment, and a top-up respects that.
  const free = `published_slots s WHERE withdrawn_at IS NULL AND starts_at > now()
    AND EXISTS (SELECT 1 FROM doctor_employments e WHERE e.id = s.doctor_employment_id AND e.ended_at IS NULL)
    AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.published_slot_id = s.id)`;

  /** Runs `staging.sh <args>`; `docker compose ... ops <command>` becomes `<command>` in `backend/`. */
  function staging(...args: string[]): Promise<{ code: number; output: string }> {
    const etc = file('etc');
    const bin = file('bin');
    for (const path of [etc, bin]) mkdirSync(path, { recursive: true });
    writeFileSync(
      join(etc, 'site.env'),
      [
        'STAGING_DOMAIN=staging.medora-tests.test',
        'ACME_EMAIL=ops@medora-tests.test',
        'SMTP_HOST=smtp.medora-tests.test',
        'SMTP_PORT=587',
        'SMTP_USER=u',
        'SMTP_PASSWORD=p',
        'SMTP_FROM=Medora <no-reply@medora-tests.test>',
      ].join('\n'),
    );
    writeFileSync(
      join(bin, 'docker'),
      `#!/usr/bin/env bash
while [ "$1" != ops ] && [ "$1" != psql ] && [ $# -gt 0 ]; do shift; done
if [ "$1" = psql ]; then
  shift
  args=()
  while [ $# -gt 0 ]; do case "$1" in -U | -d) shift ;; *) args+=("$1") ;; esac; shift; done
  exec psql "\${args[@]}" "$PSQL_URL"
fi
shift
args=()
for arg; do [ "$arg" = postgres:5432/medora ] && arg="$CONFIRM"; args+=("$arg"); done
cd "$BACKEND" && exec "\${args[@]}"
`,
      { mode: 0o755 },
    );
    const env: NodeJS.ProcessEnv = {
      ...stagingEnv(),
      DOTENV_CONFIG_PATH: file('none.env'),
      MEDORA_ETC: etc,
      MEDORA_BACKUPS: file('backups'),
      CONFIRM: confirmation(),
      PSQL_URL: database.url.replace(/[?].*$/, ''),
      BACKEND,
      HOME: process.env['HOME'],
      PATH: `${bin}:${process.env['PATH'] ?? ''}`,
    };
    return new Promise((done) => {
      execFile(
        'bash',
        [resolve(BACKEND, '../deploy/staging/staging.sh'), ...args],
        { env, timeout: 60_000 },
        (error, stdout, stderr) =>
          done({
            code: error === null ? 0 : typeof error.code === 'number' ? error.code : -1,
            output: `${stdout}\n${stderr}`,
          }),
      );
    });
  }

  /** Everything a tester owns or did; slots are the only thing a top-up may add. */
  async function withoutSlots(): Promise<Record<string, string>> {
    const { published_slots: _slots, ...rest } = await snapshot();
    return rest;
  }

  it('stops after a tester registers in the app, and continues when the operator accepts it', async () => {
    const registered = await request(harness.server)
      .post(`${PREFIX}/auth/register`)
      .send(patientRegistrationBody({ email: REGISTERED }));
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const before = await snapshot();

    const refused = await staging('seed');
    expect(refused.code, refused.output).toBe(1);
    expect(refused.output).toContain('records were added since the first run');
    expect(refused.output).toContain('rerun with --accept-tester-rows');
    expect(await snapshot()).toEqual(before);

    const accepted = await staging('seed', '--accept-tester-rows');
    expect(accepted.code, accepted.output).toBe(0);
    expect(accepted.output).toContain('hospitals 0 · doctors 0 · patients 0 · testers 0');
  });

  it('refills missing slots only, and a repeated run adds nothing', async () => {
    const rest = await withoutSlots();
    const { rowCount } = await db.query(`DELETE FROM published_slots WHERE id IN (
      SELECT id FROM ${free} AND starts_at BETWEEN now() + interval '2 days' AND now() + interval '10 days'
       ORDER BY starts_at LIMIT 7)`);
    expect(rowCount).toBe(7);
    const kept = (await db.query<{ row: string }>('SELECT s::text AS row FROM published_slots s'))
      .rows;

    const topped = await staging('seed', '--accept-tester-rows');
    expect(topped.code, topped.output).toBe(0);
    expect(topped.output).toContain('slots 7');
    const now = new Set(
      (await db.query<{ row: string }>('SELECT s::text AS row FROM published_slots s')).rows.map(
        (r) => r.row,
      ),
    );
    expect(now.size).toBe(kept.length + 7);
    for (const { row } of kept) expect(now.has(row)).toBe(true);
    expect(await withoutSlots()).toEqual(rest);

    const full = await snapshot();
    const again = await staging('seed', '--accept-tester-rows');
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain('slots 0');
    expect(await snapshot()).toEqual(full);
  });

  it('puts back a missing seeded patient and adds a tester, beside the registered one', async () => {
    const registered = async () =>
      (
        await db.query<{ row: string }>('SELECT u::text AS row FROM users u WHERE email = $1', [
          REGISTERED,
        ])
      ).rows;
    const before = await registered();
    expect(before).toHaveLength(1);
    const seeded = (
      await db.query<{ id: string }>(`SELECT id FROM patients WHERE mrn = 'STG-P-0002'`)
    ).rows[0]!.id;
    // Half-populated: the record is there under another number, as if it had never been seeded.
    await db.query(`UPDATE patients SET mrn = 'STG-P-9002' WHERE id = $1`, [seeded]);
    writeFileSync(file('late.txt'), 'eli@testers.medora.test\n');
    const { code, output } = await staging('seed', file('late.txt'), '--accept-tester-rows');
    expect(code, output).toBe(0);
    expect(output).toContain('hospitals 0 · doctors 0 · patients 1 · testers 1');
    expect(output).not.toContain('eli@');
    expect(await count(`patients WHERE mrn = 'STG-P-0002'`)).toBe(1);
    expect(await registered()).toEqual(before);

    const account = /usr_staging_t_[0-9a-f]{12}/.exec(output)![0];
    const removed = await staging('remove-tester', account);
    expect(removed.code, removed.output).toBe(0);
    expect(await count('users WHERE public_id = $1', [account])).toBe(0);
    expect(await registered()).toEqual(before);
  });

  it('refuses an option it does not know, without repeating it', async () => {
    const before = await snapshot();
    const { code, output } = await staging('seed', '--testers-file=eli@testers.medora.test');
    expect(code).toBe(1);
    expect(output).toContain('unknown option');
    expect(output).not.toContain('eli@');
    expect(await snapshot()).toEqual(before);
  });

  it('gives the fictional doctors addresses on the staging domain only, and a rerun of the seed keeps them', async () => {
    const before = await snapshot();
    for (const domain of [
      'gmail.com',
      'example.org',
      'medora-tests.test', // The sender's domain: with a Gmail sender, gmail.com.
      'evil-staging.medora-tests.test',
      'tests.test',
      'test',
      '',
    ]) {
      const { code, output } = await staging('doctor-mail', domain);
      expect(code, output).toBe(1);
    }
    expect(await snapshot()).toEqual(before);

    const others = async () =>
      (
        await db.query<{ row: string }>(
          `SELECT u::text AS row FROM users u WHERE public_id !~ '^usr_staging_doctor_' ORDER BY 1`,
        )
      ).rows;
    // One doctor missing: nothing at all changes.
    await db.query(
      `UPDATE users SET public_id = 'usr_staging_doctor_9' WHERE public_id = 'usr_staging_doctor_4'`,
    );
    const incomplete = await snapshot();
    const stopped = await staging('doctor-mail', 'staging.medora-tests.test');
    expect(stopped.code).not.toBe(0);
    expect(stopped.output).toContain('not all there');
    expect(await snapshot()).toEqual(incomplete);
    await db.query(
      `UPDATE users SET public_id = 'usr_staging_doctor_4' WHERE public_id = 'usr_staging_doctor_9'`,
    );

    // A link mailed to the old address, still unused.
    await request(harness.server)
      .post(`${PREFIX}/auth/forgot-password`)
      .send({ email: 'doctor-4@staging.medora.test' })
      .expect(202);
    const stale = tokenFromLink(mailBody(harness.sink.lastTo('doctor-4@staging.medora.test')!));

    const untouched = await others();
    const { code, output } = await staging('doctor-mail', 'staging.medora-tests.test');
    expect(code, output).toBe(0);
    expect(await others()).toEqual(untouched);
    expect(
      await count(`users u JOIN doctors d ON d.user_id = u.id AND d.contact_email = u.email
        WHERE u.email ~ '^staging-doctor-[1-4]@staging[.]medora-tests[.]test$'`),
    ).toBe(4);

    await request(harness.server)
      .post(`${PREFIX}/auth/reset-password`)
      .send({ token: stale, password: PASSWORD, confirmPassword: PASSWORD })
      .expect(422);

    // The mailed link reaches the new address, and the old address no longer belongs to anyone.
    const doctor = 'staging-doctor-2@staging.medora-tests.test';
    const token = await signInThroughReset(doctor);
    await get(token, '/patients').expect(200);
    expect(await count(`users WHERE email = 'doctor-2@staging.medora.test'`)).toBe(0);
    // Recovery is the same step again, once the cooldown between two mails has passed.
    await db.query(
      `UPDATE verification_tokens SET created_at = created_at - interval '10 minutes'
        WHERE user_id = (SELECT id FROM users WHERE email = $1)`,
      [doctor],
    );
    await signInThroughReset(doctor);
    await get(token, '/patients').expect(401);

    const again = await staging('seed', '--accept-tester-rows');
    expect(again.code, again.output).toBe(0);
    expect(again.output).toContain('doctors 0');
    expect(await count(`users WHERE email LIKE 'staging-doctor-%@staging.medora-tests.test'`)).toBe(
      4,
    );
  });
});
