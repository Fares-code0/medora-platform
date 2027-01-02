import { createHash, randomBytes } from 'node:crypto';

import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import type { Prisma } from '../src/generated/prisma/client';
import { ApiKeyService } from '../src/modules/platform-settings/services/api-key.service';

import {
  type AuthHarness,
  createAuthHarness,
  makeClinicalDoctor,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { makeHospital } from './support/hospital-admin-fixture';

/**
 * OD-003 (#411): a key belongs to one hospital, with an owner, scopes and an end
 * date. The database keeps the binding; `verify` accepts nothing else. The rows
 * are written here directly, past the API's own checks; issue and rotation
 * through the API are in `api-key-rotation.e2e-spec.ts`.
 */
let harness: AuthHarness;
let hospitalId: string;
let otherHospitalId: string;
let ownerId: string;

const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR);
const verify = (key: string) => harness.app.get(ApiKeyService).verify(key);

async function accountId(local: string): Promise<string> {
  const email = testEmail(local);
  await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email })).expect(201);
  const data = { status: 'ACTIVE' } as const;
  return (await harness.prisma.user.update({ where: { email }, data, select: { id: true } })).id;
}

function secretPair() {
  const prefix = `mdra_live_${randomBytes(3).toString('hex')}`;
  const secret = randomBytes(32).toString('base64url');
  const keyHash = createHash('sha256').update(secret, 'utf8').digest('hex');
  return { key: `${prefix}.${secret}`, row: { label: 'e2e-binding', prefix, keyHash } };
}
async function issue(overrides: Partial<Prisma.ApiKeyUncheckedCreateInput> = {}) {
  const { key, row } = secretPair();
  const binding = { hospitalId, ownerId, scopes: ['example.scope'], expiresAt: inHours(1) };
  const { id } = await harness.prisma.apiKey.create({ data: { ...row, ...binding, ...overrides } });
  return { id, key };
}
/** As issued before the rule: no hospital, owner, scopes or end date. */
async function issueUnbound() {
  const { key, row } = secretPair();
  return { id: (await harness.prisma.apiKey.create({ data: row })).id, key };
}
const change = (id: string, data: Prisma.ApiKeyUncheckedUpdateInput) =>
  harness.prisma.apiKey.update({ where: { id }, data });

async function clearKeys(): Promise<void> {
  const where = { label: 'e2e-binding' };
  // Replacements first: a key cannot be deleted while another names it.
  await harness.prisma.apiKey.deleteMany({ where: { ...where, rotatedFromId: { not: null } } });
  await harness.prisma.apiKey.deleteMany({ where });
}

beforeAll(async () => {
  harness = await createAuthHarness('api-key-binding');
  hospitalId = await makeHospital(harness, 'Key hospital');
  otherHospitalId = await makeHospital(harness, 'Other hospital');
}, 120_000);

beforeEach(async () => {
  await clearKeys();
  await harness.reset();
  await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'ACTIVE' } });
  ownerId = await accountId('owner');
  // The owner works at the hospital: `verify` asks for that too.
  await makeClinicalDoctor(harness.prisma, testEmail('owner'), hospitalId);
});

afterAll(async () => {
  await clearKeys();
  await harness.reset();
  await harness.prisma.hospital.deleteMany({ where: { id: { in: [hospitalId, otherHospitalId] } } });
  await harness.close();
});

describe('what verify accepts', () => {
  it('a bound, live key, and says what it is bound to', async () => {
    const { id, key } = await issue();
    expect(await verify(key)).toEqual({ id, hospitalId, ownerId, scopes: ['example.scope'] });
    expect(await verify(`${key}x`)).toBeNull();
    // The right prefix and a well-formed secret that is not its own.
    expect(await verify(`${key.split('.')[0]}.${randomBytes(32).toString('base64url')}`)).toBeNull();
  });

  it('not a key issued before the rule: it has no hospital', async () => {
    const { key } = await issueUnbound();
    expect(await verify(key)).toBeNull();
  });

  it('not a revoked one, nor one whose end date has come', async () => {
    const revoked = await issue();
    await change(revoked.id, { revokedAt: new Date() });
    expect(await verify(revoked.key)).toBeNull();

    const ended = await issue();
    await change(ended.id, { expiresAt: new Date(Date.now() - 1) });
    expect(await verify(ended.key)).toBeNull();
  });

  it('not when its hospital or its owner is no longer active', async () => {
    const { key } = await issue();
    await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'SUSPENDED' } });
    expect(await verify(key)).toBeNull();
    await harness.prisma.hospital.update({ where: { id: hospitalId }, data: { status: 'ACTIVE' } });
    expect(await verify(key)).not.toBeNull();

    await harness.prisma.user.update({ where: { id: ownerId }, data: { status: 'SUSPENDED' } });
    expect(await verify(key)).toBeNull();
  });
});

describe('what the database refuses', () => {
  it.each([
    ['no owner', { ownerId: null }],
    ['no hospital', { hospitalId: null }],
    ['no end date', { expiresAt: null }],
    ['no scopes', { scopes: [] }],
  ])('a key with %s but the rest of a binding', async (_, missing) => {
    await expect(issue(missing)).rejects.toThrow(/api_keys_/);
  });

  it('moving a key to another hospital, owner, scope or secret', async () => {
    const { id, key } = await issue();
    const other = await accountId('other');
    const changes: Prisma.ApiKeyUncheckedUpdateInput[] = [
      { hospitalId: otherHospitalId },
      { ownerId: other },
      { scopes: ['example.scope', 'example.more'] },
      { keyHash: 'f'.repeat(64) },
      { hospitalId: null, ownerId: null, scopes: [], expiresAt: null },
    ];
    for (const data of changes) {
      await expect(change(id, data)).rejects.toThrow(/fixed when it is issued|api_keys_/);
    }
    expect(await verify(key)).toMatchObject({ hospitalId, ownerId });
  });

  it('giving a hospital to a key that was issued without one', async () => {
    const { id } = await issueUnbound();
    const binding = { hospitalId, ownerId, scopes: ['example.scope'], expiresAt: inHours(1) };
    await expect(change(id, binding)).rejects.toThrow(/fixed when it is issued/);
    // It can still be revoked.
    await change(id, { revokedAt: new Date() });
  });

  it('un-revoking a key, with or without a hospital', async () => {
    for (const { id, key } of [await issue(), await issueUnbound()]) {
      const revokedAt = new Date(Date.now() - HOUR);
      await change(id, { revokedAt });
      await expect(change(id, { revokedAt: null })).rejects.toThrow(/revoked key stays revoked/);
      expect(await harness.prisma.apiKey.findUniqueOrThrow({ where: { id } })).toMatchObject({ revokedAt });
      expect(await verify(key)).toBeNull();
      // Its other columns can still be written.
      await change(id, { label: 'e2e-binding' });
    }
  });

  it('a later end date; an earlier one is allowed, for the overlap of a rotation', async () => {
    const { id } = await issue();
    await expect(change(id, { expiresAt: inHours(2) })).rejects.toThrow(/only move earlier/);
    await change(id, { expiresAt: inHours(0.5) });
  });

  it('a rotation to another hospital or owner, or a second one', async () => {
    const { id } = await issue();
    await expect(issue({ rotatedFromId: id, hospitalId: otherHospitalId })).rejects.toThrow(/same hospital and owner/);
    await expect(issue({ rotatedFromId: id, ownerId: await accountId('other') })).rejects.toThrow(
      /same hospital and owner/,
    );
    const next = await issue({ rotatedFromId: id });
    // Both work until the first one ends.
    expect(await verify(next.key)).not.toBeNull();
    await expect(issue({ rotatedFromId: id })).rejects.toThrow(/Unique constraint/);
  });
});
