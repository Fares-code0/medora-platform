/**
 * #20 acceptance: concurrent requests for different hospitals, on one shared
 * connection pool, never see each other's tenant context.
 *
 * The tenant context is transaction-local (`set_config(…, true)` inside the
 * request's interactive transaction). The failure this suite exists to catch
 * is a context that outlives its transaction or is set on the wrong pooled
 * connection: a request for hospital A that runs under B's context. Under
 * Row-Level Security that shows up as A's own rows going missing (B's
 * context hides them) and B's rows appearing; under the application filter
 * alone it shows up as the second. So every response is checked for
 * **exactly** its own hospital's rows: nothing foreign, and nothing of its
 * own missing.
 *
 * Fixture: hospitals A and B, one clinical doctor at each. Each doctor
 * registers patients and opens a record per patient through the API, so
 * every row carries the hospital stamp production writes. Then both doctors
 * fire many list, detail and cross-hospital probes interleaved in one
 * `Promise.all`, so the requests overlap on the pool.
 *
 * Meaningful in both modes: run as the owner it proves the application-level
 * scope under concurrency; run with `npm run test:e2e:runtime-role` the
 * application connects as the restricted runtime role with
 * `DATABASE_TENANT_CONTEXT=true`, and RLS decides every row from the
 * per-transaction context (fixtures and assertions keep the owner
 * connection, see `support/auth-app.ts`).
 */

import { randomUUID } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { PrismaService, runAsSystem, runWithTenantContext } from '../src/shared/database';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { destroyLabFixtures } from './support/lab-fixture';

const PASSWORD = 'Medora123!';
const PATIENTS = '/api/v1/patients';
const RECORDS = '/api/v1/medical-records';
const PER_HOSPITAL = 3;
const ROUNDS = 6;

type Who = 'tc-a' | 'tc-b';
const DOCTORS: readonly Who[] = ['tc-a', 'tc-b'];
const OTHER: Record<Who, Who> = { 'tc-a': 'tc-b', 'tc-b': 'tc-a' };

let harness: AuthHarness;
const tokens: Partial<Record<Who, string>> = {};
const own: Record<Who, { patients: string[]; records: string[] }> = {
  'tc-a': { patients: [], records: [] },
  'tc-b': { patients: [], records: [] },
};

const as = (who: Who) => ({ Authorization: `Bearer ${tokens[who] ?? ''}` });

async function doctor(local: Who, hospitalId: string): Promise<void> {
  const email = testEmail(local);
  expect((await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }))).status).toBe(
    201,
  );
  await markVerified(harness.prisma, email);
  await makeClinicalDoctor(harness.prisma, email, hospitalId);
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  tokens[local] = dataOf<{ accessToken: string }>(login).accessToken;
}

async function seed(who: Who, index: number): Promise<void> {
  const patient = await request(harness.server)
    .post(PATIENTS)
    .set(as(who))
    .send({
      fullName: `Tenant Context ${who} ${index}`,
      dateOfBirth: '1984-04-04',
      gender: index % 2 === 0 ? 'female' : 'male',
      bloodType: 'A+',
      phone: '+20 100 555 0177',
      allergies: [],
      chronicConditions: [],
    });
  expect(patient.status, JSON.stringify(patient.body)).toBe(201);
  const patientId = dataOf<{ id: string }>(patient).id;
  own[who].patients.push(patientId);

  const record = await request(harness.server)
    .post(RECORDS)
    .set(as(who))
    .send({
      patientId,
      visitDate: '2026-09-10T09:00:00.000Z',
      visitType: 'Consultation',
      priority: 'normal',
      chiefComplaint: `Tenant context probe ${who} ${index}`,
      historyOfPresentIllness: 'Probe.',
      physicalExamination: 'Probe.',
    });
  expect(record.status, JSON.stringify(record.body)).toBe(201);
  own[who].records.push(dataOf<{ id: string }>(record).id);
}

const ids = (response: { body: unknown }): string[] =>
  dataOf<{ items: { id: string }[] }>(response)
    .items.map((row) => row.id)
    .sort();

/** One probe: the request, and what its answer must be for `who`. */
interface Probe {
  readonly who: Who;
  readonly label: string;
  readonly run: () => Promise<request.Response>;
  readonly check: (response: request.Response) => void;
}

function probesFor(who: Who, round: number): Probe[] {
  const mine = own[who];
  const theirs = own[OTHER[who]];
  const ownPatient = mine.patients[round % mine.patients.length] ?? '';
  const foreignPatient = theirs.patients[round % theirs.patients.length] ?? '';
  const foreignRecord = theirs.records[round % theirs.records.length] ?? '';

  return [
    {
      who,
      label: 'patient list',
      run: () => request(harness.server).get(`${PATIENTS}?pageSize=100`).set(as(who)),
      check: (response) => {
        expect(response.status, response.text).toBe(200);
        // Exactly its own: nothing foreign, and none of its own hidden by
        // someone else's context.
        expect(ids(response)).toEqual([...mine.patients].sort());
      },
    },
    {
      who,
      label: 'record list',
      run: () => request(harness.server).get(`${RECORDS}?pageSize=100`).set(as(who)),
      check: (response) => {
        expect(response.status, response.text).toBe(200);
        expect(ids(response)).toEqual([...mine.records].sort());
      },
    },
    {
      who,
      label: 'own patient detail',
      run: () => request(harness.server).get(`${PATIENTS}/${ownPatient}`).set(as(who)),
      check: (response) => {
        expect(response.status, response.text).toBe(200);
        expect(dataOf<{ id: string }>(response).id).toBe(ownPatient);
      },
    },
    {
      who,
      label: 'own patient vitals',
      run: () => request(harness.server).get(`${PATIENTS}/${ownPatient}/vitals`).set(as(who)),
      check: (response) => expect(response.status, response.text).toBe(200),
    },
    {
      who,
      label: 'foreign patient detail',
      run: () => request(harness.server).get(`${PATIENTS}/${foreignPatient}`).set(as(who)),
      check: (response) => expect(response.status, response.text).toBe(404),
    },
    {
      who,
      label: 'foreign record detail',
      run: () => request(harness.server).get(`${RECORDS}/${foreignRecord}`).set(as(who)),
      check: (response) => expect(response.status, response.text).toBe(404),
    },
  ];
}

beforeAll(async () => {
  harness = await createAuthHarness('tenant-concurrency');
  const hospitalA = await fixtureHospital(harness.prisma, 'tca');
  const hospitalB = await fixtureHospital(harness.prisma, 'tcb');
  await doctor('tc-a', hospitalA);
  await doctor('tc-b', hospitalB);
  for (let index = 0; index < PER_HOSPITAL; index += 1) {
    await seed('tc-a', index);
    await seed('tc-b', index);
  }
}, 180_000);

afterAll(async () => {
  if (harness === undefined) return;
  await destroyLabFixtures(harness, [...own['tc-a'].patients, ...own['tc-b'].patients]);
  await harness.reset();
  await harness.close();
});

describe('concurrent requests for different hospitals on a shared pool (#20)', () => {
  it('reports the connection the application runs on', async () => {
    // The application's own client, not the owner fixture client.
    const app = harness.app.get(PrismaService);
    const [facts] = await app.$queryRawUnsafe<{ bypass: boolean; superuser: boolean }[]>(
      'SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user',
    );
    if ((process.env['E2E_RUNTIME_DATABASE_URL'] ?? '') !== '') {
      // Runtime-role mode: RLS binds every request, so the checks below
      // exercise the per-transaction tenant context itself.
      expect(facts).toEqual({ bypass: false, superuser: false });
    } else {
      expect(facts).toBeDefined();
    }
  });

  it('each sequential request sees exactly its own hospital (baseline)', async () => {
    for (const who of DOCTORS) {
      for (const probe of probesFor(who, 0)) probe.check(await probe.run());
    }
  });

  it('interleaved parallel requests never see the other hospital’s context', async () => {
    // A then B then A … for every probe kind and round, fired together so
    // the requests overlap on the pool's connections.
    const probes: Probe[] = [];
    for (let round = 0; round < ROUNDS; round += 1) {
      const a = probesFor('tc-a', round);
      const b = probesFor('tc-b', round);
      for (let index = 0; index < a.length; index += 1) {
        const first = a[index];
        const second = b[index];
        if (first !== undefined) probes.push(first);
        if (second !== undefined) probes.push(second);
      }
    }

    const responses = await Promise.all(probes.map((probe) => probe.run()));

    const failures: string[] = [];
    responses.forEach((response, index) => {
      const probe = probes[index];
      if (probe === undefined) return;
      try {
        probe.check(response);
      } catch (error) {
        failures.push(`${probe.who} ${probe.label} #${index}: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
    expect(failures).toEqual([]);
    expect(responses.length).toBe(ROUNDS * DOCTORS.length * 6);
  });

  it('requests that ask in the same tick each keep their own context', async () => {
    // Prisma queues these operations and sends the queue once per tick, from
    // the request that came first (`request-batching.ts`). Over HTTP the same
    // tick is a matter of luck; here it is every time.
    const app = harness.app.get(PrismaService);
    const restricted = (process.env['E2E_RUNTIME_DATABASE_URL'] ?? '') !== '';
    const row = async (who: Who) =>
      harness.prisma.medicalRecord.findUniqueOrThrow({
        where: { publicId: own[who].records[0] ?? '' },
        select: { id: true, hospitalId: true },
      });
    const [a, b] = [await row('tc-a'), await row('tc-b')];
    const at = <T>(hospitalId: string | null, work: () => Promise<T>): Promise<T> =>
      runWithTenantContext({ scope: 'hospital', hospitalId: hospitalId ?? '', userId: randomUUID() }, async () => await work());
    const where = { hospitalId: { in: [a.hospitalId ?? '', b.hospitalId ?? ''] } };

    for (const [first, second] of [[a, b], [b, a]] as const) {
      const [mine, theirs, foreign, afterSystem] = await Promise.all([
        at(first.hospitalId, () => app.db.medicalRecord.findUnique({ where: { id: first.id }, select: { id: true } })),
        at(second.hospitalId, () => app.db.medicalRecord.findUnique({ where: { id: second.id }, select: { id: true } })),
        at(second.hospitalId, () => app.db.medicalRecord.findUnique({ where: { id: first.id }, select: { id: true } })),
        runAsSystem(async () => await app.db.medicalRecord.findUnique({ where: { id: first.id }, select: { id: true } })),
      ]);
      expect([mine?.id, theirs?.id, afterSystem?.id]).toEqual([first.id, second.id, first.id]);
      if (restricted) expect(foreign).toBeNull();

      const [inFirst, inSecond] = await Promise.all(
        [first, second].map(({ hospitalId }) =>
          at(hospitalId, () =>
            app.db.$transaction([
              app.db.medicalRecord.findMany({ where, select: { hospitalId: true } }),
              app.db.medicalRecord.count({ where }),
            ]),
          ),
        ),
      );
      if (restricted) {
        for (const [answer, { hospitalId }] of [[inFirst, first], [inSecond, second]] as const) {
          expect(answer?.[1]).toBe(PER_HOSPITAL);
          expect(new Set(answer?.[0].map((item) => item.hospitalId))).toEqual(new Set([hospitalId]));
        }
      }
    }
  });

  it('the pool is still clean afterwards: no context survives on an idle connection', async () => {
    // Every connection the requests used is back in the pool. A query
    // outside any request runs with no tenant context: as the runtime role
    // it sees none of either hospital's patients; as the owner the GUC is
    // simply unset.
    const app = harness.app.get(PrismaService);
    const all = [...own['tc-a'].patients, ...own['tc-b'].patients];
    const settings = await Promise.all(
      Array.from({ length: 8 }, () =>
        app.$queryRawUnsafe<{ hospital: string | null; visible: number }[]>(
          `SELECT current_setting('app.hospital_id', true) AS hospital,
                  (SELECT count(*)::int FROM patients WHERE public_id = ANY($1::text[])) AS visible`,
          all,
        ),
      ),
    );
    for (const [row] of settings) {
      expect(row?.hospital ?? '').toBe('');
      if ((process.env['E2E_RUNTIME_DATABASE_URL'] ?? '') !== '') expect(row?.visible).toBe(0);
    }
  });
});
