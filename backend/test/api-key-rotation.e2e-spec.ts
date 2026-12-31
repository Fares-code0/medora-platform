import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Logger as NestPinoLogger, PinoLogger } from 'nestjs-pino';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import type { Prisma } from '../src/generated/prisma/client';
import {
  API_KEY_MAX_LIFETIME_DAYS,
  API_KEY_ROTATION_MAX_OVERLAP_MINUTES,
  API_KEY_ROTATION_OVERLAP_MINUTES,
} from '../src/modules/platform-settings/dto/platform-settings.schema';
import { ApiKeyService } from '../src/modules/platform-settings/services/api-key.service';
import { type AuditEvent, TransactionalAuditWriter } from '../src/shared/audit';
import type { TenantContext } from '../src/shared/database';

import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  errorBody,
  makeClinicalDoctor,
  makeClinicalStaff,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { contextStatement, installContextKey } from './support/context-key';
import {
  as,
  cleanupAdmins,
  makeHospital,
  seedAdminToken,
  seedDoctorToken,
  seedPatientToken,
} from './support/hospital-admin-fixture';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { raceOnRow } from './support/row-race';

/**
 * Issue, rotation and revocation of an API key that belongs to one hospital
 * (#411, OD-003), and the two things that must stay true around them: no route
 * accepts a key, and a key's secret and hash are nowhere but in the one answer
 * that shows it and in `api_keys.key_hash`. What the database keeps on its own
 * is in `api-key-hospital-binding.e2e-spec.ts`.
 */
const KEYS = '/api/v1/platform-settings/api-keys';
const LABEL = 'e2e-rotation';
const SCOPES = ['example.read', 'example.write'];
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

interface Peer {
  id: string;
  prefix: string;
  revoked: boolean;
}
interface KeyView {
  id: string;
  label: string;
  prefix: string;
  revoked: boolean;
  hospitalId: string | null;
  ownerId: string | null;
  scopes: string[];
  expiresAt: string | null;
  rotatedFrom: Peer | null;
  rotatedTo: Peer | null;
}
type Issued = KeyView & { key: string };
type Rotated = Issued & { replaced: KeyView };

let harness: AuthHarness;
let admin: { token: string; userId: string };
let hospitalAdmin: { email: string; token: string; userId: string };
let doctorToken: string;
let patientToken: string;
let hospitalId: string;
let otherHospitalId: string;
let owner: { id: string; publicId: string };
let doctorId: string;

const post = (path: string, body: object = {}, token = admin.token) =>
  request(harness.server).post(`${KEYS}${path}`).set(as(token)).send(body);
const verify = (key: string) => harness.app.get(ApiKeyService).verify(key);
const inDays = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const binding = (overrides: object = {}) => ({
  label: LABEL,
  hospitalId,
  ownerId: owner.publicId,
  scopes: SCOPES,
  expiresAt: inDays(30),
  ...overrides,
});
const stored = (id: string) => harness.prisma.apiKey.findUniqueOrThrow({ where: { id } });
const keyCount = () => harness.prisma.apiKey.count({ where: { label: LABEL } });
const list = async () => dataOf<KeyView[]>(await request(harness.server).get(KEYS).set(as(admin.token)));

async function issue(overrides: object = {}): Promise<Issued> {
  const response = await post('', binding(overrides));
  expect(response.status, response.text).toBe(201);
  return dataOf<Issued>(response);
}
async function rotate(id: string, body: object = {}): Promise<Rotated> {
  const response = await post(`/${id}/rotate`, body);
  expect(response.status, response.text).toBe(201);
  return dataOf<Rotated>(response);
}
async function publicIdOf(email: string): Promise<string> {
  return (await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { publicId: true } })).publicId;
}
const auditRows = (id: string, eventType: string) =>
  harness.prisma.auditEvent.findMany({ where: { target: `api_key:${id}`, eventType } });

async function clearKeys(): Promise<void> {
  // The newest of a chain first: a key cannot be deleted while another names it.
  for (;;) {
    const { count } = await harness.prisma.apiKey.deleteMany({ where: { label: LABEL, rotatedTo: { is: null } } });
    if (count === 0) return;
  }
}

/** The real writer and transaction, handed an event PostgreSQL rejects. */
function breakAudit(): void {
  const writer = harness.app.get(TransactionalAuditWriter, { strict: false });
  const original = writer.recordWithin.bind(writer);
  vi.spyOn(writer, 'recordWithin').mockImplementation((tx: Prisma.TransactionClient, event: AuditEvent) =>
    original(tx, { ...event, actor: { ...event.actor, sessionId: 'not-a-uuid' } }),
  );
}

beforeAll(async () => {
  harness = await createAuthHarness('api-key-rotation');
  // The production logger, so the log search reads what production writes.
  harness.app.useLogger(harness.app.get(NestPinoLogger));
  hospitalId = await makeHospital(harness, 'Rotation hospital');
  otherHospitalId = await makeHospital(harness, 'Rotation other hospital');
  admin = await seedAdminToken(harness, 'key-admin', { platform: true });
  hospitalAdmin = await seedAdminToken(harness, 'key-hospital-admin', { hospitalId });
  patientToken = await seedPatientToken(harness, 'key-patient');
  doctorToken = await seedDoctorToken(harness, 'key-owner');
  doctorId = (await makeClinicalDoctor(harness.prisma, testEmail('key-owner'), hospitalId)).doctorId;
  owner = await harness.prisma.user.findUniqueOrThrow({
    where: { email: testEmail('key-owner') },
    select: { id: true, publicId: true },
  });
}, 120_000);

beforeEach(async () => {
  await clearKeys();
  await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'ACTIVE' } });
  await harness.prisma.user.update({ where: { id: owner.id }, data: { status: 'ACTIVE' } });
  await harness.prisma.doctorEmployment.updateMany({ where: { doctorId }, data: { endedAt: null } });
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  await clearKeys();
  await cleanupAdmins(harness);
  await harness.reset();
  await harness.prisma.hospital.deleteMany({ where: { id: { in: [hospitalId, otherHospitalId] } } });
  await harness.close();
});

describe('issue', () => {
  it('a label alone still works, and gives a key that is never accepted', async () => {
    const response = await post('', { label: LABEL });
    expect(response.status).toBe(201);
    const issued = dataOf<Issued>(response);
    expect(issued).toMatchObject({ label: LABEL, revoked: false, lastUsedAt: null, hospitalId: null, ownerId: null });
    expect(issued).toMatchObject({ scopes: [], expiresAt: null });
    expect(await verify(issued.key)).toBeNull();
  });

  it('with a hospital, owner, scopes and end date, gives a key bound to them', async () => {
    const expiresAt = inDays(30);
    const issued = await issue({ expiresAt });
    expect(issued).toMatchObject({ hospitalId, ownerId: owner.publicId, scopes: SCOPES, expiresAt });
    expect(await stored(issued.id)).toMatchObject({ hospitalId, ownerId: owner.id, createdBy: admin.userId });
    expect(await verify(issued.key)).toEqual({ id: issued.id, hospitalId, ownerId: owner.id, scopes: SCOPES });

    const [row, ...more] = await auditRows(issued.id, 'platform_settings.api_key_issued');
    expect(more).toEqual([]);
    expect(row).toMatchObject({ actorId: admin.userId, severity: 'WARNING', hospitalId: null });
    expect(row?.payload).toMatchObject({ prefix: issued.prefix, boundHospitalId: hospitalId, ownerId: owner.publicId });
  });

  it('for a Hospital Admin or a staff member of the hospital too', async () => {
    const email = testEmail('key-nurse');
    await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email })).expect(201);
    await makeClinicalStaff(harness.prisma, email, hospitalId);
    await harness.prisma.user.update({ where: { email }, data: { status: 'ACTIVE' } });
    for (const account of [hospitalAdmin.email, email]) {
      const issued = await issue({ ownerId: await publicIdOf(account) });
      expect(await verify(issued.key), account).not.toBeNull();
    }
  });

  it.each([['hospitalId'], ['ownerId'], ['scopes'], ['expiresAt']])('refuses a binding without its %s', async (field) => {
    const response = await post('', binding({ [field]: undefined }));
    expect(response.status).toBe(422);
    expect(Object.keys(errorBody(response).fieldErrors ?? {})).toEqual([field]);
    expect(await keyCount()).toBe(0);
  });

  it.each([
    ['no scope', { scopes: [] }],
    ['a scope twice', { scopes: ['example.read', 'example.read'] }],
    ['a wildcard', { scopes: ['example.*'] }],
    ['a single word', { scopes: ['example'] }],
    ['capitals', { scopes: ['Example.Read'] }],
    ['a space', { scopes: ['example.read example.write'] }],
    ['too many scopes', { scopes: Array.from({ length: 21 }, (_, n) => `example.s${String(n)}`) }],
    ['an end date that has passed', { expiresAt: new Date(Date.now() - 1000).toISOString() }],
    ['an end date past the longest lifetime', { expiresAt: inDays(API_KEY_MAX_LIFETIME_DAYS + 0.01) }],
    ['an unknown hospital', { hospitalId: UNKNOWN }],
    ['an unknown owner', { ownerId: 'usr_nobody' }],
  ])('refuses %s', async (_case, overrides) => {
    const response = await post('', binding(overrides));
    expect(response.status, response.text).toBe(422);
    // `scopes[0]` for one entry, `scopes` for the list.
    const [field] = Object.keys(errorBody(response).fieldErrors ?? {});
    expect(field?.replace(/\[\d+\]$/, '')).toBe(Object.keys(overrides)[0]);
    expect(await keyCount()).toBe(0);
  });

  it('refuses a hospital that is not active, and an owner who does not work there or is not active', async () => {
    const refused = async (overrides: object, field: string) => {
      const response = await post('', binding(overrides));
      expect(response.status, response.text).toBe(422);
      expect(errorBody(response).fieldErrors).toHaveProperty(field);
    };
    await refused({ hospitalId: otherHospitalId }, 'ownerId');
    await refused({ ownerId: await publicIdOf(testEmail('key-patient')) }, 'ownerId');
    await refused({ ownerId: await publicIdOf(testEmail('key-admin')) }, 'ownerId');

    await harness.prisma.user.update({ where: { id: owner.id }, data: { status: 'SUSPENDED' } });
    await refused({}, 'ownerId');
    await harness.prisma.user.update({ where: { id: owner.id }, data: { status: 'ACTIVE' } });
    await harness.prisma.doctorEmployment.updateMany({ where: { doctorId }, data: { endedAt: new Date() } });
    await refused({}, 'ownerId');
    await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'SUSPENDED' } });
    await refused({}, 'hospitalId');
    expect(await keyCount()).toBe(0);
  });

  it('issues nothing that cannot be recorded', async () => {
    breakAudit();
    const response = await post('', binding());
    expect(response.status).toBe(503);
    expect(errorBody(response).code).toBe('audit_unavailable');
    expect(await keyCount()).toBe(0);
  });
});

describe('rotate', () => {
  it('gives a new key for the same hospital, owner and scopes, and ends the old one after the overlap', async () => {
    const first = await issue();
    const before = Date.now();
    const next = await rotate(first.id);
    const after = Date.now();

    expect(next.id).not.toBe(first.id);
    expect(next.key).not.toBe(first.key);
    expect(next).toMatchObject({ label: LABEL, hospitalId, ownerId: owner.publicId, scopes: SCOPES, revoked: false });
    expect(next.rotatedFrom).toEqual({ id: first.id, prefix: first.prefix, revoked: false });
    expect(next.replaced.rotatedTo).toEqual({ id: next.id, prefix: next.prefix, revoked: false });
    expect(next.replaced).not.toHaveProperty('key');

    const overlap = API_KEY_ROTATION_OVERLAP_MINUTES * MINUTE;
    const oldEnd = Date.parse(next.replaced.expiresAt ?? '');
    expect(oldEnd).toBeGreaterThanOrEqual(before + overlap);
    expect(oldEnd).toBeLessThanOrEqual(after + overlap);
    // As long a life as the first key was given.
    expect(Math.abs(Date.parse(next.expiresAt ?? '') - (before + 30 * DAY))).toBeLessThan(MINUTE);

    // Both work now; the old one stops at its end.
    expect(await verify(first.key)).toMatchObject({ id: first.id });
    expect(await verify(next.key)).toEqual({ id: next.id, hospitalId, ownerId: owner.id, scopes: SCOPES });
    vi.spyOn(Date, 'now').mockReturnValue(oldEnd);
    expect(await verify(first.key)).toBeNull();
    expect(await verify(next.key)).not.toBeNull();
  });

  it('is recorded, with both keys named and neither shown', async () => {
    const first = await issue();
    const next = await rotate(first.id);
    const [row, ...more] = await auditRows(first.id, 'platform_settings.api_key_rotated');
    expect(more).toEqual([]);
    expect(row).toMatchObject({ actorId: admin.userId, severity: 'WARNING', category: 'ADMIN_ACTIVITY', hospitalId: null });
    expect(row?.payload).toMatchObject({
      prefix: first.prefix,
      rotatedToId: next.id,
      boundHospitalId: hospitalId,
      expiresAt: next.replaced.expiresAt,
      replacementExpiresAt: next.expiresAt,
    });
  });

  it('takes an overlap, none included, and an end date', async () => {
    const first = await issue();
    const expiresAt = inDays(API_KEY_MAX_LIFETIME_DAYS - 0.01);
    const next = await rotate(first.id, { overlapMinutes: 0, expiresAt });
    expect(next.expiresAt).toBe(expiresAt);
    expect(await verify(first.key)).toBeNull();
    expect(await verify(next.key)).not.toBeNull();
  });

  it('never gives the old key more time', async () => {
    const first = await issue({ expiresAt: new Date(Date.now() + 5 * MINUTE).toISOString() });
    const next = await rotate(first.id, { overlapMinutes: API_KEY_ROTATION_MAX_OVERLAP_MINUTES });
    expect(next.replaced.expiresAt).toBe(first.expiresAt);
    expect((await stored(first.id)).expiresAt?.toISOString()).toBe(first.expiresAt);
  });

  it.each([
    ['a longer overlap than allowed', { overlapMinutes: API_KEY_ROTATION_MAX_OVERLAP_MINUTES + 1 }],
    ['a negative overlap', { overlapMinutes: -1 }],
    ['an end date that has passed', { expiresAt: new Date(Date.now() - 1000).toISOString() }],
    ['an end date past the longest lifetime', { expiresAt: inDays(API_KEY_MAX_LIFETIME_DAYS + 0.01) }],
    ['other scopes', { scopes: ['example.more'] }],
    ['another hospital', { hospitalId: UNKNOWN }],
  ])('refuses %s and changes nothing', async (_case, body) => {
    const first = await issue();
    expect((await post(`/${first.id}/rotate`, body)).status).toBe(422);
    expect(await keyCount()).toBe(1);
    expect((await stored(first.id)).expiresAt?.toISOString()).toBe(first.expiresAt);
  });

  it('refuses a key that is revoked, expired, already rotated or without a hospital', async () => {
    const refused = async (id: string, code: string) => {
      const before = await stored(id);
      const count = await keyCount();
      const response = await post(`/${id}/rotate`);
      expect(response.status, response.text).toBe(409);
      expect(errorBody(response).code).toBe(code);
      expect(await stored(id)).toEqual(before);
      expect(await keyCount()).toBe(count);
    };

    const revoked = await issue();
    await post(`/${revoked.id}/revoke`).expect(200);
    await refused(revoked.id, 'api_key_revoked');

    const expired = await issue();
    await harness.prisma.apiKey.update({ where: { id: expired.id }, data: { expiresAt: new Date(Date.now() - 1) } });
    await refused(expired.id, 'api_key_expired');

    const rotated = await issue();
    const next = await rotate(rotated.id);
    await refused(rotated.id, 'api_key_already_rotated');
    // The new key can be rotated in its turn.
    await rotate(next.id);

    await refused(dataOf<Issued>(await post('', { label: LABEL })).id, 'api_key_unbound');
  });

  it('refuses when the hospital is closed, or its owner is disabled or has left', async () => {
    const first = await issue();
    const code = async () => errorBody(await post(`/${first.id}/rotate`).expect(409)).code;

    await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'SUSPENDED' } });
    expect(await code()).toBe('api_key_hospital_inactive');
    await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'ACTIVE' } });
    await harness.prisma.user.update({ where: { id: owner.id }, data: { status: 'SUSPENDED' } });
    expect(await code()).toBe('api_key_owner_inactive');
    await harness.prisma.user.update({ where: { id: owner.id }, data: { status: 'ACTIVE' } });
    await harness.prisma.doctorEmployment.updateMany({ where: { doctorId }, data: { endedAt: new Date() } });
    expect(await code()).toBe('api_key_owner_inactive');
    expect(await keyCount()).toBe(1);
  });

  it('answers 404 for a key that does not exist', async () => {
    expect((await post(`/${UNKNOWN}/rotate`)).status).toBe(404);
    expect((await post('/not-an-id/rotate')).status).toBe(404);
  });

  it('leaves both keys as they were when it cannot be recorded', async () => {
    const first = await issue();
    breakAudit();
    const response = await post(`/${first.id}/rotate`);
    expect(response.status).toBe(503);
    expect(errorBody(response).code).toBe('audit_unavailable');
    expect(await keyCount()).toBe(1);
    expect((await stored(first.id)).expiresAt?.toISOString()).toBe(first.expiresAt);
    expect(await verify(first.key)).not.toBeNull();
  });
});

describe('two requests for one key at the same time', () => {
  const race = (id: string, ...actions: ('rotate' | 'revoke')[]) =>
    raceOnRow(
      harness.prisma,
      'api_keys',
      id,
      actions.map((action) => async () => await post(`/${id}/${action}`)),
    );

  it('two rotations give one new key', async () => {
    const first = await issue();
    const [won, lost] = await race(first.id, 'rotate', 'rotate');
    expect(won?.status).toBe(201);
    expect(lost?.status).toBe(409);
    expect(errorBody(lost!).code).toBe('api_key_already_rotated');
    expect(await harness.prisma.apiKey.count({ where: { rotatedFromId: first.id } })).toBe(1);
    expect(await auditRows(first.id, 'platform_settings.api_key_rotated')).toHaveLength(1);
  });

  it('a revocation that comes first stops the rotation', async () => {
    const first = await issue();
    const [revoked, rotated] = await race(first.id, 'revoke', 'rotate');
    expect(revoked?.status).toBe(200);
    expect(errorBody(rotated!).code).toBe('api_key_revoked');
    expect(await keyCount()).toBe(1);
  });

  it('a revocation that comes second names the new key it did not touch', async () => {
    const first = await issue();
    const [rotated, revoked] = await race(first.id, 'rotate', 'revoke');
    const next = dataOf<Rotated>(rotated!);
    expect(revoked?.status).toBe(200);
    expect(dataOf<KeyView>(revoked!).rotatedTo).toEqual({ id: next.id, prefix: next.prefix, revoked: false });
    expect(await verify(first.key)).toBeNull();
    expect(await verify(next.key)).not.toBeNull();
  });
});

describe('revoking one key of a rotation', () => {
  it.each(['old', 'new'] as const)('the %s one: the other keeps working, and the answer and the audit name it', async (which) => {
    const first = await issue();
    const next = await rotate(first.id);
    const [gone, kept] = which === 'old' ? [first, next] : [next, first];
    const side = which === 'old' ? 'rotatedTo' : 'rotatedFrom';

    const response = await post(`/${gone.id}/revoke`);
    expect(response.status).toBe(200);
    expect(dataOf<KeyView>(response)).toMatchObject({
      revoked: true,
      [side]: { id: kept.id, prefix: kept.prefix, revoked: false },
    });
    const [row] = await auditRows(gone.id, 'platform_settings.api_key_revoked');
    expect(row?.payload).toMatchObject({ [`${side}Id`]: kept.id, [`${side}Revoked`]: false });
    expect(await verify(gone.key)).toBeNull();
    expect(await verify(kept.key)).toMatchObject({ id: kept.id });

    // The other half is a revocation of its own, and says that both are gone now.
    const second = dataOf<KeyView>(await post(`/${kept.id}/revoke`));
    expect(second[side === 'rotatedTo' ? 'rotatedFrom' : 'rotatedTo']).toMatchObject({ id: gone.id, revoked: true });
    expect(await verify(kept.key)).toBeNull();
  });
});

describe('a key stops at the next check', () => {
  it('when its owner is disabled or leaves the hospital, or the hospital closes', async () => {
    const { key } = await issue();
    const refusedAfter = async (change: () => Promise<unknown>, undo: () => Promise<unknown>) => {
      expect(await verify(key)).not.toBeNull();
      await change();
      expect(await verify(key)).toBeNull();
      await undo();
    };
    const setOwner = (status: 'ACTIVE' | 'INACTIVE') => () =>
      harness.prisma.user.update({ where: { id: owner.id }, data: { status } });
    const setHospital = (status: string) => () =>
      harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status } });
    const setEnd = (endedAt: Date | null) => () =>
      harness.prisma.doctorEmployment.updateMany({ where: { doctorId }, data: { endedAt } });
    await refusedAfter(setOwner('INACTIVE'), setOwner('ACTIVE'));
    await refusedAfter(setHospital('SUSPENDED'), setHospital('ACTIVE'));
    await refusedAfter(setEnd(new Date()), setEnd(null));
  });
});

describe('who may manage keys', () => {
  it('a Platform Admin only: not the Hospital Admin of the key, its owner, or a patient', async () => {
    const issued = await issue();
    for (const token of [hospitalAdmin.token, doctorToken, patientToken]) {
      const answers = [
        await request(harness.server).get(KEYS).set(as(token)),
        await post('', binding(), token),
        await post(`/${issued.id}/rotate`, {}, token),
        await post(`/${issued.id}/revoke`, {}, token),
      ];
      expect(answers.map((answer) => answer.status)).toEqual([403, 403, 403, 403]);
      for (const answer of answers) expect(answer.text).not.toContain(issued.prefix);
    }
    expect(await verify(issued.key)).not.toBeNull();
    expect(await keyCount()).toBe(1);
  });
});

describe('a key opens no route', () => {
  /** Every route of the reviewed matrix that is not public. */
  const routes = readFileSync(join(__dirname, 'authz-route-matrix.snapshot.txt'), 'utf8')
    .split('\n')
    .map((line) => /^(GET|POST|PUT|PATCH|DELETE) (\S+)\s+\S+\s+(.+)$/.exec(line))
    .filter((match) => match !== null && match[3] !== 'public')
    .map((match) => ({ method: match![1]!.toLowerCase() as 'get', path: match![2]! }));

  it.each([
    ['Authorization: Bearer', (key: string) => ({ Authorization: `Bearer ${key}` })],
    ['Authorization: ApiKey', (key: string) => ({ Authorization: `ApiKey ${key}` })],
    ['X-Api-Key', (key: string) => ({ 'X-Api-Key': key })],
  ])('sent as %s', async (_header, headers) => {
    expect(routes.length).toBeGreaterThan(300);
    expect(routes.map(({ path }) => path)).toContain('/api/v1/patients/:patientId/profile');
    // A live key of a doctor who could read patients: the owner's standing does not carry over.
    const { key } = await issue();
    expect(await verify(key)).not.toBeNull();

    const opened: string[] = [];
    for (const { method, path } of routes) {
      const url = path.replace(/:[A-Za-z]+/g, UNKNOWN);
      const response = await request(harness.server)[method](url).set(headers(key));
      if (response.status !== 401) opened.push(`${method} ${path} ${String(response.status)}`);
      if (response.text?.includes(key)) opened.push(`${method} ${path} repeats the key`);
    }
    expect(opened).toEqual([]);
    expect((await stored((await list())[0]!.id)).lastUsedAt).toBeNull();
  }, 60_000);
});

describe('the secret and the hash are nowhere else', () => {
  interface Destination {
    write(...args: unknown[]): unknown;
  }

  function captureLogs(): string[] {
    const root = PinoLogger.root as unknown as Record<symbol, Destination>;
    let holder: object | null = root;
    let stream: symbol | undefined;
    while (holder !== null && stream === undefined) {
      stream = Object.getOwnPropertySymbols(holder).find((symbol) => symbol.description === 'pino.stream');
      holder = Object.getPrototypeOf(holder) as object | null;
    }
    if (stream === undefined) throw new Error('pino destination not found');
    const lines: string[] = [];
    for (const target of [root[stream]!, process.stdout, process.stderr] as Destination[]) {
      const write = target.write.bind(target);
      vi.spyOn(target, 'write').mockImplementation((chunk: unknown, ...rest: unknown[]) => {
        lines.push(chunk instanceof Uint8Array ? Buffer.from(chunk).toString('utf8') : String(chunk));
        return write(chunk, ...rest);
      });
    }
    return lines;
  }

  it('not in another answer, an error, a log line, the audit ledger or any table', async () => {
    const logs = captureLogs();
    const replay = { 'Idempotency-Key': randomUUID() };
    const issueResponse = await post('', binding()).set(replay);
    const first = dataOf<Issued>(issueResponse);
    const next = await rotate(first.id);
    // The same Idempotency-Key gives another key, not the first answer again.
    const repeated = await post('', binding()).set(replay);
    expect(repeated.status).toBe(201);
    expect(dataOf<Issued>(repeated).key).not.toBe(first.key);
    expect(repeated.headers).not.toHaveProperty('idempotency-replayed');
    expect(issueResponse.headers['cache-control']).toContain('no-store');

    const answers: [string, number, { status: number; text: string }][] = [
      ['list', 200, await request(harness.server).get(KEYS).set(as(admin.token))],
      ['document', 200, await request(harness.server).get('/api/v1/platform-settings').set(as(admin.token))],
      ['rotated twice', 409, await post(`/${first.id}/rotate`).set({ 'Idempotency-Key': randomUUID() })],
      ['revoke', 200, await post(`/${first.id}/revoke`)],
      ['revoked twice', 409, await post(`/${first.id}/revoke`)],
      ['the key as an id', 404, await post(`/${encodeURIComponent(first.key)}/revoke`)],
      ['the key as an id, rotated', 404, await post(`/${first.key}/rotate`)],
      ['the key as a scope', 422, await post('', binding({ scopes: [first.key] }))],
      ['the key as an owner', 422, await post('', binding({ ownerId: first.key }))],
      ['the key as a token', 401, await post('', {}, first.key)],
      ['the key in the query', 401, await request(harness.server).get(`${KEYS}?api_key=${first.key}`)],
      ['the audit feed', 200, await request(harness.server).get('/api/v1/audit-events?q=api_key').set(as(admin.token))],
    ];
    breakAudit();
    answers.push(['not recorded', 503, await post(`/${next.id}/rotate`)]);

    const hashes = (await harness.prisma.apiKey.findMany({ where: { label: LABEL } })).map((row) => row.keyHash);
    const secrets = [first.key, next.key, dataOf<Issued>(repeated).key].map((key) => key.split('.')[1]!);
    expect(hashes).toHaveLength(3);
    const hidden = [...secrets, ...hashes];

    for (const [name, status, answer] of answers) {
      expect(answer.status, `${name}: ${answer.text}`).toBe(status);
      for (const value of hidden) expect(answer.text, name).not.toContain(value);
    }
    // `replaced` in the rotation's own answer shows the new key once and nothing of the old.
    const { key: _shown, ...rest } = next;
    for (const value of hidden) expect(JSON.stringify(rest)).not.toContain(value);

    const log = logs.join('\n');
    // Not vacuous: the requests left lines, the path that held the key among them.
    expect(log).toContain(`/api-keys/${first.prefix}.[redacted]/revoke`);
    expect(log).toContain(`/api-keys/${first.id}/rotate`);
    for (const value of hidden) expect(log).not.toContain(value);

    const tables = await harness.prisma.$queryRaw<{ name: string }[]>`
      SELECT table_name AS name FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'`;
    expect(tables.map(({ name }) => name)).toEqual(
      expect.arrayContaining(['audit_events', 'idempotency_records', 'job_dead_letters', 'domain_events']),
    );
    for (const { name } of tables) {
      const values = name === 'api_keys' ? secrets : hidden;
      const [row] = await harness.prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM "${name}" t WHERE t::text LIKE ANY ($1::text[])`,
        values.map((value) => `%${value}%`),
      );
      expect(row?.n, name).toBe(0);
    }
    expect(await harness.prisma.idempotencyRecord.count({ where: { userId: admin.userId } })).toBe(0);
  }, 60_000);
});

/** As a login role provisioned like the application's (no superuser, no RLS bypass), with the signed context. */
describe('the table under Row-Level Security', () => {
  const ROLE = 'medora_api_key_rotation_e2e';
  const PASSWORD = `rt_${randomUUID().replaceAll('-', '')}`;
  let ownerClient: Client;
  let runtime: Client;

  beforeAll(async () => {
    const url = process.env['DATABASE_URL'] ?? '';
    ownerClient = new Client({ connectionString: url });
    await ownerClient.connect();
    const [{ r: ownerRole } = { r: '' }] = (await ownerClient.query<{ r: string }>('SELECT current_user AS r')).rows;
    const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
      .replaceAll('__RUNTIME_ROLE__', ROLE)
      .replaceAll('__OWNER_ROLE__', ownerRole);
    await installContextKey(ownerClient);
    await withRoleProvisioningLock(ownerClient, async () => {
      await applyRoleStatement(ownerClient, template);
      await ownerClient.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
    });
    const runtimeUrl = new URL(url);
    runtimeUrl.username = ROLE;
    runtimeUrl.password = PASSWORD;
    runtimeUrl.searchParams.delete('schema');
    runtime = new Client({ connectionString: runtimeUrl.toString() });
    await runtime.connect();
  }, 60_000);

  afterAll(async () => {
    await runtime?.end();
    await withRoleProvisioningLock(ownerClient, () => dropTestRole(ownerClient, ROLE));
    await ownerClient.end();
  });

  /** Rows touched, or the SQLSTATE of the refusal. Always rolled back. */
  async function run(context: TenantContext | null, sql: string, values: unknown[] = []): Promise<number | string> {
    await runtime.query('BEGIN');
    try {
      if (context !== null) {
        const signed = contextStatement(context);
        await runtime.query(signed.text, signed.values);
      }
      return (await runtime.query(sql, values)).rowCount ?? 0;
    } catch (error) {
      return (error as { code?: string }).code ?? 'error';
    } finally {
      await runtime.query('ROLLBACK');
    }
  }
  const platform = () => ({ scope: 'platform', userId: admin.userId }) as TenantContext;
  const INSERT = `INSERT INTO api_keys (label, prefix, key_hash) VALUES ('${LABEL}', 'mdra_live_zzzzzz', repeat('a', 64))`;

  it('is seen and written by system and platform only', async () => {
    const { id } = await issue();
    const READ = 'SELECT 1 FROM api_keys WHERE id = $1';
    const REVOKE = 'UPDATE api_keys SET revoked_at = now() WHERE id = $1';
    for (const context of [platform(), { scope: 'system' } as TenantContext]) {
      expect(await run(context, READ, [id])).toBe(1);
      expect(await run(context, REVOKE, [id])).toBe(1);
      expect(await run(context, INSERT)).toBe(1);
    }
    const others = [
      { scope: 'hospital', hospitalId, userId: hospitalAdmin.userId },
      { scope: 'hospital', hospitalId, userId: owner.id },
      { scope: 'hospital', hospitalId: otherHospitalId, userId: owner.id },
      { scope: 'patient', patientId: UNKNOWN, userId: owner.id },
      { scope: 'self', userId: owner.id },
      null,
    ] as (TenantContext | null)[];
    for (const context of others) {
      const who = JSON.stringify(context);
      expect(await run(context, 'SELECT 1 FROM api_keys'), who).toBe(0);
      expect(await run(context, REVOKE, [id]), who).toBe(0);
      expect(await run(context, INSERT), who).toBe('42501');
    }
  });

  it('holds the application to the binding: fixed, an end date that only moves earlier, revoked for good', async () => {
    const { id } = await issue();
    const set = (assignment: string) => run(platform(), `UPDATE api_keys SET ${assignment} WHERE id = $1`, [id]);
    expect(await set(`hospital_id = '${otherHospitalId}'`)).toBe('23514');
    expect(await set(`owner_id = '${admin.userId}'`)).toBe('23514');
    expect(await set(`scopes = array_append(scopes, 'example.more')`)).toBe('23514');
    expect(await set(`key_hash = repeat('b', 64)`)).toBe('23514');
    expect(await set(`expires_at = expires_at + interval '1 minute'`)).toBe('23514');
    expect(await set(`expires_at = NULL`)).toBe('23514');
    expect(await set(`expires_at = now()`)).toBe(1);
    await post(`/${id}/revoke`).expect(200);
    expect(await set('revoked_at = NULL')).toBe('23514');
  });
});
