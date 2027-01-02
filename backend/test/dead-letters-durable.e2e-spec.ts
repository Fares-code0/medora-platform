import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DeadLetterJobs } from '../src/shared/jobs/dead-letter.jobs';
import { DeadLetterStore, InlineJobQueue, JOB_QUEUE } from '../src/shared/jobs';
import { makeHospital, seedAdminToken } from './support/hospital-admin-fixture';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  grantPlatformAdmin,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { nextCode } from './support/totp';

/**
 * Durable dead letters (ADR-051, #137) against PostgreSQL.
 *
 * Two Nest applications are booted over the same database: they are two
 * API replicas, and what one records the other must list and replay.
 * Entries are planted through the application's own `DeadLetterStore`, as
 * `background-jobs.e2e-spec.ts` does, because provoking a real failure
 * would mean sleeping through a 30-second backoff.
 */
let harness: AuthHarness;
let replica: AuthHarness;

const REGISTER = '/api/v1/auth/register';
const LOGIN = '/api/v1/auth/login';
const JOBS = '/api/v1/administration/jobs';
const PASSWORD = 'Medora123!';
const PLANTED = 'files.orphan-sweep';

let adminToken = '';
let adminUserId = '';
let doctorToken = '';

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

interface DeadLetterView {
  id: string;
  job: string;
  attempts: number;
  error: string;
  trigger: string;
  correlationId: string;
  replayedAt: string | null;
  replayedBy: string | null;
  replayCorrelationId: string | null;
}

function currentCode(secret: string): string {
  return new TOTP({
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate();
}

async function signUpDoctor(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);

  return dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;
}

/** ADR-035 §7's bootstrap: enrol a factor, take the role, step up. */
async function signUpAdmin(local: string): Promise<{ token: string; userId: string }> {
  const email = testEmail(local);
  await request(harness.server).post(REGISTER).send(registrationBody({ email }));
  await markVerified(harness.prisma, email);

  const bootstrap = dataOf<{ accessToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  ).accessToken;

  const secret = dataOf<{ secret: string }>(
    await request(harness.server).post('/api/v1/me/2fa/setup').set(as(bootstrap)).send({ password: PASSWORD }),
  ).secret;

  await request(harness.server)
    .post('/api/v1/me/2fa/enable')
    .set(as(bootstrap))
    .send({ code: currentCode(secret) });

  const adminRole = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  await harness.prisma.user.update({ where: { email }, data: { roleId: adminRole.id } });
  await grantPlatformAdmin(harness.prisma, email);

  const otpToken = dataOf<{ otpToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD }),
  ).otpToken;

  const token = dataOf<{ accessToken: string }>(
    await request(harness.server)
      .post('/api/v1/auth/otp/verify')
      .send({ otpToken, code: nextCode(secret) }),
  ).accessToken;

  const user = await harness.prisma.user.findUniqueOrThrow({
    where: { email },
    select: { id: true },
  });

  return { token, userId: user.id };
}


const plant = (overrides: Partial<Parameters<DeadLetterStore['record']>[0]> = {}) =>
  harness.app.get(DeadLetterStore).record({
    job: PLANTED,
    failedAt: new Date(),
    attempts: 3,
    error: 'store refused',
    correlationId: 'c-e2e',
    trigger: 'schedule',
    ...overrides,
  });

const settle = () => harness.app.get<InlineJobQueue>(JOB_QUEUE).settle();

beforeAll(async () => {
  harness = await createAuthHarness('dlq-137');
  replica = await createAuthHarness('dlq-137-replica');

  const admin = await signUpAdmin('dlq-admin');
  adminToken = admin.token;
  adminUserId = admin.userId;
  doctorToken = await signUpDoctor('dlq-doctor');
}, 120_000);

afterAll(async () => {
  await harness.prisma.jobDeadLetter.deleteMany({ where: { correlationId: { startsWith: 'c-e2e' } } });
  await replica.close();
  await harness.close();
});

describe('durability across API instances', () => {
  it('shows a dead letter recorded by one replica to another, and keeps every field', async () => {
    const planted = await plant({ correlationId: 'c-e2e-shared', trigger: 'manual', attempts: 2 });

    const listed = dataOf<DeadLetterView[]>(
      await request(replica.server).get(`${JOBS}/dead-letters`).set(as(adminToken)),
    );
    const seen = listed.find((entry) => entry.id === planted.id);

    expect(seen).toMatchObject({
      job: PLANTED,
      attempts: 2,
      trigger: 'manual',
      correlationId: 'c-e2e-shared',
      // Classification only (ADR-051): the planted message is not kept.
      error: 'Error',
      replayedAt: null,
      replayedBy: null,
      replayCorrelationId: null,
    });

    const view = dataOf<{ deadLettersDurable: boolean; processLocal: boolean }>(
      await request(replica.server).get(JOBS).set(as(adminToken)),
    );
    expect(view.deadLettersDurable).toBe(true);
    expect(view.processLocal).toBe(true);
  });

  it('survives a restart: recorded by an instance that is then shut down, listed by one booted after', async () => {
    const before = await createAuthHarness('dlq-137-restart-a');
    const planted = await before.app.get(DeadLetterStore).record({
      job: PLANTED,
      failedAt: new Date(),
      attempts: 3,
      error: new Error('store refused'),
      correlationId: 'c-e2e-restart',
      trigger: 'schedule',
    });
    await before.close();

    const after = await createAuthHarness('dlq-137-restart-b');
    try {
      const listed = dataOf<DeadLetterView[]>(
        await request(after.server).get(`${JOBS}/dead-letters`).set(as(adminToken)),
      );

      expect(listed.find((entry) => entry.id === planted.id)).toMatchObject({
        job: PLANTED,
        correlationId: 'c-e2e-restart',
        replayedAt: null,
      });
    } finally {
      await after.close();
    }
  }, 60_000);

  it('is read from the table, not from memory: a fresh store instance sees the same row', async () => {
    const planted = await plant({ correlationId: 'c-e2e-fresh' });
    const other = replica.app.get(DeadLetterStore);

    expect(other).not.toBe(harness.app.get(DeadLetterStore));
    expect((await other.find(planted.id))?.correlationId).toBe('c-e2e-fresh');
  });
});

describe('replay', () => {
  it('lets a replica replay what another recorded, once, and records who and when', async () => {
    const planted = await plant({ correlationId: 'c-e2e-replay' });

    const first = await request(replica.server)
      .post(`${JOBS}/dead-letters/${planted.id}/replay`)
      .set(as(adminToken))
      .set('X-Correlation-Id', 'req-e2e-replay');
    expect(first.status).toBe(202);

    const second = await request(harness.server)
      .post(`${JOBS}/dead-letters/${planted.id}/replay`)
      .set(as(adminToken));
    expect(second.status).toBe(404);

    const row = await harness.prisma.jobDeadLetter.findUniqueOrThrow({ where: { id: planted.id } });
    expect(row.replayedBy).toBe(adminUserId);
    expect(row.replayedAt).not.toBeNull();
    expect(row.replayCorrelationId).toBe('req-e2e-replay');

    // Gone from the default listing, present in the history.
    const pending = dataOf<DeadLetterView[]>(
      await request(harness.server).get(`${JOBS}/dead-letters`).set(as(adminToken)),
    );
    expect(pending.map((entry) => entry.id)).not.toContain(planted.id);

    const history = dataOf<DeadLetterView[]>(
      await request(harness.server).get(`${JOBS}/dead-letters?includeReplayed=true`).set(as(adminToken)),
    );
    expect(history.find((entry) => entry.id === planted.id)?.replayedBy).toBe(adminUserId);

    await settle();
  });

  it('lets exactly one of five concurrent replays win, and audits it once', async () => {
    const planted = await plant({ correlationId: 'c-e2e-race' });
    const before = await harness.prisma.db.auditEvent.count({
      where: { actorId: adminUserId, eventType: 'job.replay' },
    });

    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, index) =>
        request(index % 2 === 0 ? harness.server : replica.server)
          .post(`${JOBS}/dead-letters/${planted.id}/replay`)
          .set(as(adminToken)),
      ),
    );

    expect(responses.filter((response) => response.status === 202)).toHaveLength(1);
    expect(responses.filter((response) => response.status === 404)).toHaveLength(4);

    const after = await harness.prisma.db.auditEvent.count({
      where: { actorId: adminUserId, eventType: 'job.replay' },
    });
    expect(after - before).toBe(1);

    await settle();
  });

  it('refuses a non-admin, and leaves the entry unreplayed', async () => {
    const planted = await plant({ correlationId: 'c-e2e-doctor' });

    const response = await request(harness.server)
      .post(`${JOBS}/dead-letters/${planted.id}/replay`)
      .set(as(doctorToken));
    expect(response.status).toBe(403);

    const anonymous = await request(harness.server).post(`${JOBS}/dead-letters/${planted.id}/replay`);
    expect(anonymous.status).toBe(401);

    const row = await harness.prisma.jobDeadLetter.findUniqueOrThrow({ where: { id: planted.id } });
    expect(row.replayedAt).toBeNull();
  });

  it('answers 404 for a malformed id, as it does for an unknown one', async () => {
    const response = await request(harness.server)
      .post(`${JOBS}/dead-letters/not-a-uuid/replay`)
      .set(as(adminToken));

    expect(response.status).toBe(404);
  });
});

describe('a Hospital Admin holds no platform-wide job authority (ADR-047 §3)', () => {
  it('is refused on the list and on replay, leaving the entry unreplayed', async () => {
    const hospitalId = await makeHospital(harness, 'DLQ Hospital');
    const hospitalAdmin = await seedAdminToken(harness, 'dlq-hospital-admin', { hospitalId });
    const planted = await plant({ correlationId: 'c-e2e-hospital-admin' });

    try {
      const list = await request(harness.server).get(`${JOBS}/dead-letters`).set(as(hospitalAdmin.token));
      const replay = await request(harness.server)
        .post(`${JOBS}/dead-letters/${planted.id}/replay`)
        .set(as(hospitalAdmin.token));

      expect(list.status).toBe(403);
      expect(replay.status).toBe(403);

      const row = await harness.prisma.jobDeadLetter.findUniqueOrThrow({ where: { id: planted.id } });
      expect(row.replayedAt).toBeNull();
    } finally {
      await harness.prisma.hospitalRoleAssignment.deleteMany({ where: { userId: hospitalAdmin.userId } });
      await harness.prisma.hospital.delete({ where: { id: hospitalId } }).catch(() => undefined);
    }
  });
});

describe('the durable row keeps a classification, never message text (ADR-051)', () => {
  const persisted = async (error: unknown): Promise<string> => {
    const planted = await plant({ correlationId: 'c-e2e-class', error });

    return (await harness.prisma.jobDeadLetter.findUniqueOrThrow({ where: { id: planted.id } })).error;
  };

  it('stores `Error` for a plain error whose message names a person', async () => {
    expect(await persisted(new Error('SMS to Maria Lopez failed'))).toBe('Error');
  });

  it('stores class, code and constraint for a Prisma-shaped error', async () => {
    const error = Object.assign(
      new Error('Invalid `prisma.patient.create()` invocation: { data: { firstName: "Maria" } }'),
      { name: 'PrismaClientKnownRequestError', code: 'P2002', meta: { target: ['patients_national_id_key'] } },
    );

    expect(await persisted(error)).toBe('PrismaClientKnownRequestError P2002 (patients_national_id_key)');
  });

  it('drops a meta.target that is not a database identifier', async () => {
    const error = Object.assign(new Error('x'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
      meta: { target: 'Maria Lopez' },
    });

    expect(await persisted(error)).toBe('PrismaClientKnownRequestError P2002');
  });

  it('stores nothing of a row-quoting message', async () => {
    expect(await persisted(new Error('Key (national_id)=(29901011234567), retrying'))).toBe('Error');
  });

  it('refuses an attacker-shaped error name', async () => {
    const error = new Error('x');
    error.name = 'Maria_Lopez_29901011234567';

    expect(await persisted(error)).toBe('Error');
  });

  it('stores a bare string throw as `Error`', async () => {
    expect(await persisted('password=hunter2 for jane@hospital.example')).toBe('Error');
  });
});

describe('retention sweep', () => {
  it('deletes dead letters past the window and keeps recent ones', async () => {
    const day = 24 * 60 * 60 * 1_000;
    const old = await plant({ correlationId: 'c-e2e-old', failedAt: new Date(Date.now() - 45 * day) });
    const recent = await plant({ correlationId: 'c-e2e-new', failedAt: new Date(Date.now() - 5 * day) });

    const sweeper = harness.app.get(DeadLetterJobs);
    expect(await sweeper.sweep(new Date())).toBeGreaterThanOrEqual(1);

    expect(await harness.prisma.jobDeadLetter.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await harness.prisma.jobDeadLetter.findUnique({ where: { id: recent.id } })).not.toBeNull();

    // Idempotent.
    expect(await sweeper.sweep(new Date())).toBe(0);
  });
});
