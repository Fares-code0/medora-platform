/**
 * A patient's position is not retained anywhere (DSC-02, OD-10; patient app
 * `docs/STORE_PRIVACY.md` §6), over HTTP with real tokens, a real database
 * and a real Redis.
 *
 * The position is sent the ways a client could send it: to the discovery
 * search (accepted, rejected as malformed, unauthenticated, from the wrong
 * role) and, as stray parameters and body fields, to other patient
 * endpoints. Then every place the API can keep anything is read back:
 *
 * - **every table in the database**, each row cast to text (the audit
 *   ledger's JSON payloads, outbox and job rows included);
 * - **the audit ledger**, which must hold no event for the searches;
 * - **every Redis key and value** (rate-limit buckets, caches and the
 *   BullMQ queues all live there).
 *
 * The position below is deliberately precise (six decimals) so that no
 * other row can contain it by coincidence; the patient app itself sends two.
 * What the access log and the 5xx log write is pinned in
 * `src/modules/doctors/discovery/discovery.location-privacy.spec.ts`, which
 * runs the real logger configuration.
 */

import { randomUUID } from 'node:crypto';

import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runAsSystem } from '../src/shared/database';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  markVerified,
  patientRegistrationBody,
  registrationBody,
  testEmail,
  tokenFromLink,
} from './support/auth-app';
import { createTestDoctor, destroyTestDoctor } from './support/doctor-fixture';
import { body as mailBody } from './support/smtp-sink';

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const VERIFY = '/api/v1/auth/verify-email';
const SEARCH = '/api/v1/patient/discovery/search';

const LATITUDE = '13.579135';
const LONGITUDE = '24.681357';
const NEAR = `${LATITUDE},${LONGITUDE}`;
const MARKERS = [LATITUDE, LONGITUDE] as const;

const HOSPITAL_PUBLIC_ID = 'hsp_dlr_a';
const TAG = 'dlrA';

let harness: AuthHarness;
let redis: Redis;
let hospitalId: string;
let doctorId: string;

async function cleanup(): Promise<void> {
  const prisma = harness.prisma;
  const hospital = await prisma.hospital.findFirst({
    where: { publicId: HOSPITAL_PUBLIC_ID },
    select: { id: true },
  });
  await destroyTestDoctor(prisma, TAG);
  if (hospital === null) return;
  await prisma.hospitalLocation.deleteMany({ where: { hospitalId: hospital.id } });
  await prisma.hospital.deleteMany({ where: { id: hospital.id } });
}

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

async function login(email: string): Promise<{ token: string; userId: string }> {
  const response = await request(harness.server)
    .post(LOGIN)
    .send({ email, password: 'Medora123!' })
    .expect(200);
  const row = await harness.prisma.user.findUniqueOrThrow({ where: { email } });
  return { token: dataOf<{ accessToken: string }>(response).accessToken, userId: row.id };
}

async function patientToken(local: string) {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(patientRegistrationBody({ email })).expect(201);
  await request(harness.server)
    .post(VERIFY)
    .send({ token: tokenFromLink(mailBody(harness.sink.lastTo(email)!)) })
    .expect(204);
  return login(email);
}

async function doctorToken(local: string) {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  return login(email);
}

/** Every ordinary table, as `"schema"."table"`, partitions included. */
async function allTables(): Promise<string[]> {
  const rows = await runAsSystem(() =>
    harness.prisma.$queryRawUnsafe<{ name: string }[]>(`
      SELECT format('%I.%I', n.nspname, c.relname) AS name
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relkind = 'r'
         AND n.nspname NOT IN ('pg_catalog', 'information_schema')
         AND n.nspname NOT LIKE 'pg\\_%'
    `),
  );
  return rows.map((row) => row.name);
}

/** `true` when the table no longer exists. */
async function isGone(table: string): Promise<boolean> {
  const [row] = await runAsSystem(() =>
    harness.prisma.$queryRawUnsafe<{ gone: boolean }[]>('SELECT to_regclass($1) IS NULL AS gone', table),
  );
  return row?.gone === true;
}

/**
 * The tables holding a row whose text contains the position.
 *
 * Other files create and drop tables of their own meanwhile
 * (`audit-ledger.e2e-spec.ts` drops the partition it made, #257), so a table
 * of the list may be gone when its turn comes. Only that is skipped: a read
 * that fails on a table that still exists fails the test.
 */
async function tablesHoldingThePosition(
  tables?: readonly string[],
): Promise<{ found: string[]; read: number }> {
  const found: string[] = [];
  let read = 0;
  for (const table of tables ?? (await allTables())) {
    let rows: { n: number }[];
    try {
      rows = await runAsSystem(() =>
        harness.prisma.$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${table} t WHERE t::text LIKE $1 OR t::text LIKE $2`,
          `%${MARKERS[0]}%`,
          `%${MARKERS[1]}%`,
        ),
      );
    } catch (error) {
      if (await isGone(table)) continue;
      throw error;
    }
    read += 1;
    if ((rows[0]?.n ?? 0) > 0) found.push(table);
  }
  return { found, read };
}

/** Redis keys whose name or serialised value contains the position. */
async function redisKeysHoldingThePosition(): Promise<string[]> {
  const found: string[] = [];
  let cursor = '0';
  do {
    const [next, keys] = await redis.scan(cursor, 'COUNT', 500);
    cursor = next;
    for (const key of keys) {
      // DUMP is type-agnostic: strings, hashes, lists, sets, sorted sets and
      // streams (BullMQ's jobs and events) all serialise their members, and
      // a decimal like these is stored as its text, never as an integer.
      const dumped = await redis.dumpBuffer(key);
      const text = `${key}\n${dumped?.toString('latin1') ?? ''}`;
      if (MARKERS.some((marker) => text.includes(marker))) found.push(key);
    }
  } while (cursor !== '0');
  return found;
}

beforeAll(async () => {
  harness = await createAuthHarness('location-retention');
  redis = new Redis(process.env['REDIS_URL'] ?? 'redis://localhost:6379');
  await cleanup();

  const hospital = await harness.prisma.hospital.create({
    data: {
      publicId: HOSPITAL_PUBLIC_ID,
      name: 'Location Retention Hospital',
      status: 'ACTIVE',
      timezone: 'Asia/Riyadh',
    },
    select: { id: true },
  });
  hospitalId = hospital.id;
  await harness.prisma.hospitalLocation.create({
    data: {
      hospitalId,
      name: 'Main',
      addressLine1: '1 Test Street',
      city: 'Testville',
      countryCode: 'SA',
      latitude: 13.5,
      longitude: 24.6,
    },
  });
  const doctor = await createTestDoctor(harness.prisma, TAG);
  doctorId = doctor.id;
  await harness.prisma.doctor.update({
    where: { id: doctorId },
    data: { verificationStatus: 'VERIFIED', practiceStatus: 'ACTIVE' },
  });
  await harness.prisma.doctorEmployment.create({ data: { doctorId, hospitalId } });
});

afterAll(async () => {
  await cleanup();
  await harness.reset();
  await harness.close();
  await redis.quit();
});

describe('a patient position sent to the API is not retained', () => {
  it('is used for the search, then found nowhere: database, audit ledger, Redis', async () => {
    // Nothing holds it before this suite sends it.
    expect(await tablesHoldingThePosition()).toMatchObject({ found: [] });
    expect(await redisKeysHoldingThePosition()).toEqual([]);

    const { token, userId } = await patientToken('nearby');
    const doctor = await doctorToken('nearby-doctor');
    const auditBefore = await harness.prisma.auditEvent.count({ where: { actorId: userId } });

    // 1. Accepted, and used: the distance comes back, the position does not.
    const accepted = await request(harness.server)
      .get(`${SEARCH}?near=${NEAR}&sort=distance&hospitalId=${hospitalId}`)
      .set(as(token))
      .expect(200);
    const rows = dataOf<{ items: { doctor: { id: string }; distanceKm: number | null }[] }>(
      accepted,
    ).items;
    expect(rows.map((row) => row.doctor.id)).toEqual([doctorId]);
    expect(rows[0]!.distanceKm).toBeGreaterThan(0);
    expect(JSON.stringify(accepted.body)).not.toContain(LATITUDE);
    expect(JSON.stringify(accepted.body)).not.toContain(LONGITUDE);
    // No browser or proxy keeps a copy of the response computed from it.
    expect(accepted.headers['cache-control']).toBe('no-store');

    // 2. Rejected as malformed: the error does not echo it.
    for (const near of [`${NEAR},1`, `${LATITUDE};${LONGITUDE}`, `9${LATITUDE},${LONGITUDE}`]) {
      const rejected = await request(harness.server)
        .get(`${SEARCH}?near=${near}`)
        .set(as(token))
        .expect(422);
      expect(JSON.stringify(rejected.body)).not.toContain(LATITUDE);
      expect(JSON.stringify(rejected.body)).not.toContain(LONGITUDE);
    }

    // 3. Refused before it is read: signed out, and the wrong role.
    await request(harness.server).get(`${SEARCH}?near=${NEAR}`).expect(401);
    await request(harness.server).get(`${SEARCH}?near=${NEAR}`).set(as(doctor.token)).expect(403);

    // The searches above wrote no audit event: the route is `@NotPhi`.
    expect(await harness.prisma.auditEvent.count({ where: { actorId: userId } })).toBe(auditBefore);

    // 4. Sent where it does not belong. The status does not matter here;
    //    what matters is that nothing below finds it afterwards.
    const stray = `near=${NEAR}&lat=${LATITUDE}&lng=${LONGITUDE}&latitude=${LATITUDE}&longitude=${LONGITUDE}`;
    await request(harness.server).get(`/api/v1/patient/hospitals?${stray}`).set(as(token));
    await request(harness.server).get(`/api/v1/patient/doctors?${stray}`).set(as(token));
    await request(harness.server)
      .patch('/api/v1/me/profile')
      .set(as(token))
      .send({ near: NEAR, latitude: Number(LATITUDE), longitude: Number(LONGITUDE) });

    expect(await tablesHoldingThePosition()).toMatchObject({ found: [] });
    expect(await redisKeysHoldingThePosition()).toEqual([]);
  });
});

describe('the search itself, while other files change the schema (#257)', () => {
  // A schema of its own: other files check every table of `public`.
  const schema = `dlr_${randomUUID().slice(0, 8)}`;
  const run = (sql: string) => harness.prisma.$executeRawUnsafe(sql);

  beforeAll(async () => {
    await run(`CREATE SCHEMA ${schema}`);
    await run(`CREATE TABLE ${schema}.doomed (note text)`);
    await run(`CREATE TABLE ${schema}.kept (note text)`);
    await run(`INSERT INTO ${schema}.kept VALUES ('${NEAR}')`);
    await run(`CREATE VIEW ${schema}.unreadable AS SELECT 1 / (length(note) - length(note)) AS n FROM ${schema}.kept`);
  });
  afterAll(async () => {
    await run(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  });

  it('skips a table dropped after it was listed, and still finds the position in the next one', async () => {
    const listed = [`${schema}.doomed`, `${schema}.kept`];
    expect(await tablesHoldingThePosition(listed)).toEqual({ found: [`${schema}.kept`], read: 2 });
    await run(`DROP TABLE ${schema}.doomed`);
    expect(await tablesHoldingThePosition(listed)).toEqual({ found: [`${schema}.kept`], read: 1 });
  });

  it('still fails when something that exists cannot be read', async () => {
    await expect(tablesHoldingThePosition([`${schema}.unreadable`])).rejects.toThrow(/division by zero/);
  });
});
