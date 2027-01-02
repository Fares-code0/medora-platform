/**
 * Two requests that change the same thing at the same time, where each has
 * already read a state the other is about to change.
 *
 * Every case parks the requests on one row that the test itself holds locked,
 * waits until PostgreSQL reports them blocked there, and then lets go: both are
 * past their own reads when the first of them commits. Nothing depends on
 * elapsed time.
 */

import { randomUUID } from 'node:crypto';

import { Client } from 'pg';
import { Secret, TOTP } from 'otpauth';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  fixtureHospital,
  grantPlatformAdmin,
  makeClinicalDoctor,
  markVerified,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { waitUntil } from './support/barrier';
import { nextCode } from './support/totp';

const LOGIN = '/api/v1/auth/login';
const PASSWORD = 'Medora123!';
const REASON = 'Staffing change recorded by the e2e suite';

let harness: AuthHarness;
let holder: Client;
let platformToken = '';
const hospitals: string[] = [];
const departments: string[] = [];

const as = (token: string) => ({ Authorization: `Bearer ${token}` });

type LockedTable =
  | 'doctors'
  | 'resources'
  | 'doctor_employments'
  | 'hospital_staff_affiliations'
  | 'hospital_role_assignments';

/** Requests blocked, directly or behind one another, by the holder's transaction. */
async function blockedByHolder(): Promise<number> {
  const rows = await harness.prisma.$queryRaw<{ n: number }[]>`
    WITH RECURSIVE waiting(pid) AS (
      SELECT a.pid FROM pg_stat_activity a WHERE ${holderPid} = ANY (pg_blocking_pids(a.pid))
      UNION
      SELECT a.pid FROM pg_stat_activity a JOIN waiting w ON w.pid = ANY (pg_blocking_pids(a.pid))
    )
    SELECT count(*)::int AS n FROM waiting`;
  return rows[0]!.n;
}
let holderPid = 0;

/**
 * Holds `table`'s row, sends the requests one after another (each once the one
 * before it is blocked), optionally changes the row, commits, and returns every
 * response in the order sent.
 */
async function overlapping(
  table: LockedTable,
  id: string,
  requests: readonly (() => request.Test)[],
  meanwhile?: string,
): Promise<request.Response[]> {
  await holder.query('BEGIN');
  const sent: Promise<request.Response>[] = [];
  try {
    await holder.query(`SELECT 1 FROM ${table} WHERE id = $1 FOR UPDATE`, [id]);
    for (const send of requests) {
      sent.push(Promise.resolve(send()));
      await waitUntil(
        async () => ((await blockedByHolder()) >= sent.length ? true : undefined),
        `${String(sent.length)} request(s) blocked on ${table}`,
        4_000,
      );
    }
    if (meanwhile !== undefined) await holder.query(meanwhile, [id]);
  } finally {
    await holder.query('COMMIT');
  }
  return Promise.all(sent);
}

function currentCode(secret: string): string {
  return new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(secret) }).generate();
}

async function register(local: string): Promise<{ email: string; doctorId: string; userId: string }> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }));
  await markVerified(harness.prisma, email);
  const doctor = await harness.prisma.doctor.findFirstOrThrow({
    where: { user: { email } },
    select: { id: true, userId: true },
  });
  return { email, doctorId: doctor.id, userId: doctor.userId };
}

async function signIn(email: string): Promise<string> {
  const response = await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false });
  return dataOf<{ accessToken: string }>(response).accessToken;
}

/** An administrator with a second factor: of one hospital, or of the platform. */
async function admin(local: string, hospitalId?: string): Promise<{ token: string; userId: string; publicId: string }> {
  const { email } = await register(local);
  const bootstrap = await signIn(email);
  const { secret } = dataOf<{ secret: string }>(
    await request(harness.server).post('/api/v1/me/2fa/setup').set(as(bootstrap)).send({ password: PASSWORD }),
  );
  await request(harness.server).post('/api/v1/me/2fa/enable').set(as(bootstrap)).send({ code: currentCode(secret) });
  const role = await harness.prisma.role.findUniqueOrThrow({ where: { code: 'admin' } });
  const user = await harness.prisma.user.update({
    where: { email },
    data: { roleId: role.id },
    select: { id: true, publicId: true },
  });
  if (hospitalId === undefined) await grantPlatformAdmin(harness.prisma, email);
  else await harness.prisma.hospitalRoleAssignment.create({ data: { userId: user.id, hospitalId, roleId: role.id } });
  const { otpToken } = dataOf<{ otpToken: string }>(
    await request(harness.server).post(LOGIN).send({ email, password: PASSWORD, rememberMe: false }),
  );
  const verified = await request(harness.server)
    .post('/api/v1/auth/otp/verify')
    .send({ otpToken, code: nextCode(secret) });
  return { token: dataOf<{ accessToken: string }>(verified).accessToken, userId: user.id, publicId: user.publicId };
}

async function hospital(name: string): Promise<string> {
  const row = await harness.prisma.hospital.create({
    data: { publicId: 'hsp_' + randomUUID(), name: `${name} ${randomUUID().slice(0, 8)}` },
    select: { id: true },
  });
  hospitals.push(row.id);
  return row.id;
}

const post = (token: string, path: string, body: object) => () =>
  request(harness.server).post(path).set(as(token)).send(body);

beforeAll(async () => {
  harness = await createAuthHarness('overlapping-writes');
  const url = new URL(process.env['DATABASE_URL'] ?? '');
  url.searchParams.delete('schema');
  holder = new Client({ connectionString: url.toString() });
  await holder.connect();
  holderPid = (await holder.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
  platformToken = (await admin('ow-platform')).token;
}, 90_000);

afterAll(async () => {
  await holder?.end();
  if (harness === undefined) return;
  await harness.prisma.hospitalRoleAssignment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.doctorEmployment.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.hospitalStaffAffiliation.deleteMany({ where: { hospitalId: { in: hospitals } } });
  await harness.prisma.staffMember.deleteMany({ where: { departmentId: { in: departments } } });
  await harness.prisma.department.deleteMany({ where: { id: { in: departments } } });
  await harness.prisma.hospital.deleteMany({ where: { id: { in: hospitals } } });
  await harness.reset();
  await harness.close();
});

describe('PUT /me/availability twice at once', () => {
  it('leaves one of the two weeks, never both merged', async () => {
    const doctor = await register('ow-grid');
    await makeClinicalDoctor(harness.prisma, doctor.email);
    const token = await signIn(doctor.email);
    const week = (open: string) => ({
      week: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((weekday) => ({
        weekday,
        open: weekday === open,
        windows: weekday === open ? [{ start: '09:00', end: '12:00' }] : [],
        breaks: [],
      })),
      defaultDurationMin: 30,
      bufferMin: 0,
    });
    const put = (open: string) => () =>
      request(harness.server).put('/api/v1/me/availability').set(as(token)).send(week(open));

    const answers = await overlapping('doctors', doctor.doctorId, [put('Mon'), put('Tue')]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 200]);
    const rows = await harness.prisma.doctorAvailability.findMany({ where: { doctorId: doctor.doctorId } });
    expect(rows).toHaveLength(1);
  });
});

describe('PATCH /administration/resources while the count changes', () => {
  it('a rename does not write back the count it read', async () => {
    const hospitalId = await fixtureHospital(harness.prisma, 'owres');
    const { token } = await admin('ow-resource', hospitalId);
    const { id } = dataOf<{ id: string }>(
      await request(harness.server)
        .post('/api/v1/administration/resources')
        .set(as(token))
        .send({ name: 'Gauze', category: 'Consumables', location: 'Store', quantity: 100, reorderLevel: 10 })
        .expect(201),
    );

    const [renamed] = await overlapping(
      'resources',
      id,
      [() => request(harness.server).patch(`/api/v1/administration/resources/${id}`).set(as(token)).send({ name: 'Gauze, sterile' })],
      'UPDATE resources SET quantity = 3 WHERE id = $1',
    );

    expect(renamed!.status, JSON.stringify(renamed!.body)).toBe(200);
    expect(dataOf(renamed!)).toMatchObject({ name: 'Gauze, sterile', quantity: 3, status: 'low' });
    await harness.prisma.resource.deleteMany({ where: { id } });
  });
});

describe('ending the same assignment twice at once', () => {
  async function employed(local: string): Promise<{ doctorId: string; from: string; employmentId: string }> {
    const doctor = await register(local);
    const from = await hospital('From');
    const hired = await post(platformToken, `/api/v1/hospitals/${from}/doctor-employments`, {
      doctorId: doctor.doctorId,
      reason: REASON,
    })();
    expect(hired.status, JSON.stringify(hired.body)).toBe(201);
    return { doctorId: doctor.doctorId, from, employmentId: dataOf<{ id: string }>(hired).id };
  }
  const active = (doctorId: string) =>
    harness.prisma.doctorEmployment.findMany({ where: { doctorId, endedAt: null }, select: { hospitalId: true } });

  it('ends an employment once', async () => {
    const { from, employmentId, doctorId } = await employed('ow-end');
    const end = post(platformToken, `/api/v1/hospitals/${from}/doctor-employments/${employmentId}/end`, { reason: REASON });

    const answers = await overlapping('doctor_employments', employmentId, [end, end]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 409]);
    expect(await active(doctorId)).toEqual([]);
  });

  it('does not transfer out of an employment that has just ended', async () => {
    const { from, employmentId, doctorId } = await employed('ow-transfer');
    const to = await hospital('To');

    const answers = await overlapping('doctor_employments', employmentId, [
      post(platformToken, `/api/v1/hospitals/${from}/doctor-employments/${employmentId}/end`, { reason: REASON }),
      post(platformToken, `/api/v1/doctors/${doctorId}/transfer`, { toHospitalId: to, reason: REASON }),
    ]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 409]);
    expect(await active(doctorId)).toEqual([]);
  });

  it('ends a staff affiliation once', async () => {
    const department = await harness.prisma.department.create({
      data: { name: `Overlap ${randomUUID()}` },
      select: { id: true },
    });
    departments.push(department.id);
    const staff = await harness.prisma.staffMember.create({
      data: {
        name: 'Synthetic Nurse',
        role: 'NURSE',
        title: 'Nurse',
        departmentId: department.id,
        phone: '+1 555 000 0000',
        email: `${randomUUID()}@overlap.e2e.test`,
        workingHours: '08:00-16:00',
      },
      select: { id: true },
    });
    const at = await hospital('Affiliated');
    const { id } = await harness.prisma.hospitalStaffAffiliation.create({
      data: { staffId: staff.id, hospitalId: at },
      select: { id: true },
    });
    const end = post(platformToken, `/api/v1/hospitals/${at}/staff-affiliations/${id}/end`, { reason: REASON });

    const answers = await overlapping('hospital_staff_affiliations', id, [end, end]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 409]);
  });

  it('revokes a Hospital Admin once', async () => {
    const at = await hospital('Administered');
    const { userId, publicId } = await admin('ow-hospital-admin', at);
    const assignment = await harness.prisma.hospitalRoleAssignment.findFirstOrThrow({
      where: { userId, hospitalId: at },
      select: { id: true },
    });
    const revoke = post(platformToken, `/api/v1/hospitals/${at}/admins/${publicId}/revoke`, { reason: REASON });

    const answers = await overlapping('hospital_role_assignments', assignment.id, [revoke, revoke]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 404]);
  });
});
