/**
 * Mandatory PHI-read audit (multi-hospital §2.13; audit findings F-02, F-03).
 *
 * 1. **Inventory.** Every authenticated read route carries an explicit
 *    classification — `@PhiRead(…)` or `@NotPhi(…)`, never both, never
 *    neither. A new read endpoint cannot ship unaudited by omission: this
 *    suite fails until someone states what it returns.
 * 2. **Exactly one event per PHI read**, attributed to the reader's
 *    hospital, naming the route and the resource; nested patient resources
 *    included.
 * 3. **No false event** for a route classified `@NotPhi`.
 * 4. **Fail-closed.** When the ledger refuses the write, the read answers
 *    503 `audit_unavailable` and the data is never sent — for the
 *    interceptor-audited routes and for a handler-audited one alike.
 *
 * Break-Glass and information-request reads are asserted in
 * `controlled-access.e2e-spec.ts`; downloads (`file.download`) in
 * `patient-documents.e2e-spec.ts` and `record-attachments.e2e-spec.ts`.
 */

import { RequestMethod, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Client } from 'pg';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { IS_PUBLIC_KEY, NOT_PHI_METADATA, PHI_READ_METADATA } from '../src/shared/authz';
import {
  type AuthHarness,
  createAuthHarness,
  dataOf,
  makeClinicalDoctor,
  markVerified,
  recordPatientAt,
  registrationBody,
  testEmail,
} from './support/auth-app';
import { beginWithBriefLock } from './support/brief-table-lock';
import { createPatientRecords, destroyPatientRecords } from './support/patient-fixture';

const TAG = 'phr';
const PASSWORD = 'Medora123!';

let harness: AuthHarness;
let token = '';
let doctorUserId = '';
let hospitalId = '';
let patientPublicId = '';

const as = () => ({ Authorization: `Bearer ${token}` });
const reflector = new Reflector();

interface ReadRoute {
  readonly key: string;
  readonly phi: boolean;
  readonly notPhi: boolean;
}

function asList(value: unknown): string[] {
  if (value === undefined) return [''];
  return Array.isArray(value) ? (value as string[]) : [value as string];
}

function readRoutes(): ReadRoute[] {
  const routes: ReadRoute[] = [];
  const seen = new Set<Type>();
  for (const module of harness.app.get(ModulesContainer).values()) {
    for (const wrapper of module.controllers.values()) {
      const controller = wrapper.metatype as Type | null;
      if (controller === null || seen.has(controller)) continue;
      seen.add(controller);
      const prototype = controller.prototype as Record<string, unknown>;
      for (const name of Object.getOwnPropertyNames(prototype)) {
        const handler = prototype[name];
        if (name === 'constructor' || typeof handler !== 'function') continue;
        if (Reflect.getMetadata(PATH_METADATA, handler) === undefined) continue;
        if (Reflect.getMetadata(METHOD_METADATA, handler) !== RequestMethod.GET) continue;
        const targets = [handler, controller];
        if (reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, targets) === true) continue;
        for (const base of asList(Reflect.getMetadata(PATH_METADATA, controller))) {
          for (const own of asList(Reflect.getMetadata(PATH_METADATA, handler))) {
            routes.push({
              key: `GET /${[base, own].filter((part) => part !== '' && part !== '/').join('/')} (${controller.name}.${name})`,
              phi: reflector.getAllAndOverride(PHI_READ_METADATA, targets) !== undefined,
              notPhi: reflector.getAllAndOverride(NOT_PHI_METADATA, targets) !== undefined,
            });
          }
        }
      }
    }
  }
  return routes.sort((a, b) => a.key.localeCompare(b.key));
}

const phiReads = () =>
  harness.prisma.auditEvent.findMany({
    where: { eventType: 'phi.read', actorId: doctorUserId },
    orderBy: { occurredAt: 'asc' },
  });

/*
 * The ledger refusal is a BEFORE INSERT trigger on the shared `audit_events`,
 * which every parallel spec file writes. Installing it takes SHARE ROW
 * EXCLUSIVE and dropping it ACCESS EXCLUSIVE on the table and every
 * partition: each waits for every in-flight audit write of every other file
 * and, while it waits, holds up every new audit write and read behind it
 * (#257). So the trigger is installed once, before the first case, and
 * dropped once, after the last. Between them it is armed by a test-owned
 * advisory lock (this file's key, one per event type), which locks nothing
 * any other file uses and changes no catalog: unarmed, the trigger refuses
 * nothing; armed, only this file's doctor's rows of that event type.
 *
 * `audit_events` is partitioned, and DROP TRIGGER on it removes each
 * partition's cloned trigger first, locking the partitions before the
 * parent. A concurrent ledger query takes the parent first, then the
 * partitions. The two orders deadlocked (40P01) in CI, with either side
 * chosen as the victim, so the failure surfaced in this file or in
 * audit-ledger. `LOCK TABLE audit_events`, in the same transaction, takes
 * the parent first and then every partition: the order every other session
 * uses. The DDL now waits for in-flight queries instead of deadlocking, in
 * short attempts, so that no other file waits behind it (`brief-table-lock.ts`).
 */

/** This file's advisory-lock key space (`phr1`); the second key is `hashtext(event_type)`. */
const ARM_KEY = 0x70687231;
let armed: Client | undefined;

/** Runs `ddl` as the owner under a lock on the ledger, in one transaction. */
async function changeLedger(mode: string, ddl: readonly string[]): Promise<void> {
  const owner = new Client({ connectionString: (process.env['DATABASE_URL'] ?? '').replace(/\?.*$/, '') });
  await owner.connect();
  try {
    await beginWithBriefLock(owner, () => owner.query(`LOCK TABLE public.audit_events IN ${mode} MODE`));
    for (const statement of ddl) await owner.query(statement);
    await owner.query('COMMIT');
  } finally {
    await owner.end();
  }
}

/** Makes the ledger refuse this doctor's `event_type` rows, as an outage would. */
async function refuseLedger(eventType: string): Promise<void> {
  armed = new Client({ connectionString: (process.env['DATABASE_URL'] ?? '').replace(/\?.*$/, '') });
  await armed.connect();
  await armed.query('SELECT pg_advisory_lock($1, hashtext($2))', [ARM_KEY, eventType]);
}

async function restoreLedger(): Promise<void> {
  const client = armed;
  armed = undefined;
  if (client === undefined) return;
  try {
    // Released explicitly: a closed session's locks go only when its backend exits.
    await client.query('SELECT pg_advisory_unlock_all()');
  } finally {
    await client.end();
  }
}

/** Installs the (unarmed) refusal trigger, once for the file. */
async function installLedgerTrigger(): Promise<void> {
  await removeLedgerTrigger();
  await changeLedger('SHARE ROW EXCLUSIVE', [
    `
    CREATE FUNCTION test_phr_refuse_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF NEW.actor_id = '${doctorUserId}'::uuid THEN
        IF EXISTS (
          SELECT 1 FROM pg_locks
           WHERE locktype = 'advisory' AND granted AND objsubid = 2
             AND classid = ${String(ARM_KEY)}::oid AND objid = hashtext(NEW.event_type)::oid
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
        ) THEN
          RAISE EXCEPTION 'ledger unavailable (test)';
        END IF;
      END IF;
      RETURN NEW;
    END $$`,
    'CREATE TRIGGER phr_refuse BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION test_phr_refuse_ledger()',
  ]);
}

/**
 * Drops the trigger and its function. The table lock is taken only when the
 * trigger is there (this file's own, or one a killed run left behind).
 */
async function removeLedgerTrigger(): Promise<void> {
  const installed = await harness.prisma.$queryRawUnsafe<unknown[]>(
    `SELECT 1 FROM pg_trigger WHERE tgname = 'phr_refuse' AND tgrelid = 'public.audit_events'::regclass`,
  );
  if (installed.length > 0) {
    await changeLedger('ACCESS EXCLUSIVE', ['DROP TRIGGER IF EXISTS phr_refuse ON audit_events']);
  }
  await harness.prisma.$executeRawUnsafe('DROP FUNCTION IF EXISTS test_phr_refuse_ledger()');
}

beforeAll(async () => {
  harness = await createAuthHarness('phi-read-audit');
  const email = testEmail('phr-doctor');
  expect((await request(harness.server).post('/api/v1/auth/register').send(registrationBody({ email }))).status).toBe(
    201,
  );
  await markVerified(harness.prisma, email);
  hospitalId = (await makeClinicalDoctor(harness.prisma, email)).hospitalId;
  doctorUserId = (await harness.prisma.user.findUniqueOrThrow({ where: { email }, select: { id: true } })).id;
  const login = await request(harness.server)
    .post('/api/v1/auth/login')
    .send({ email, password: PASSWORD, rememberMe: false });
  expect(login.status, JSON.stringify(login.body)).toBe(200);
  token = dataOf<{ accessToken: string }>(login).accessToken;
  await installLedgerTrigger();

  const [patient] = await createPatientRecords(harness.prisma, TAG, 1);
  if (patient === undefined) throw new Error('fixture patient missing');
  await recordPatientAt(harness.prisma, patient.id, hospitalId);
  patientPublicId = patient.publicId;
}, 120_000);

afterAll(async () => {
  if (harness === undefined) return;
  try {
    await restoreLedger();
  } finally {
    await removeLedgerTrigger();
  }
  await destroyPatientRecords(harness.prisma, TAG);
  await harness.reset();
  await harness.close();
});

describe('PHI-read classification inventory', () => {
  it('discovers the read routes', () => {
    expect(readRoutes().length).toBeGreaterThan(100);
  });

  it('classifies every authenticated read route explicitly', () => {
    const unclassified = readRoutes()
      .filter((route) => !route.phi && !route.notPhi)
      .map((route) => route.key);
    expect(unclassified).toEqual([]);
  });

  it('never classifies a route both ways', () => {
    const both = readRoutes()
      .filter((route) => route.phi && route.notPhi)
      .map((route) => route.key);
    expect(both).toEqual([]);
  });
});

describe('PHI-read audit events', () => {
  it('writes exactly one phi.read per successful PHI read, attributed and named', async () => {
    const before = (await phiReads()).length;
    const response = await request(harness.server).get(`/api/v1/patients/${patientPublicId}/vitals`).set(as());
    expect(response.status, JSON.stringify(response.body)).toBe(200);

    const rows = await phiReads();
    expect(rows.length).toBe(before + 1);
    const row = rows.at(-1);
    expect(row?.hospitalId).toBe(hospitalId);
    expect(row?.target).toBe(`vital_signs:${patientPublicId}`);
    expect(row?.payload).toMatchObject({ route: '/api/v1/patients/:patientId/vitals', method: 'GET' });
  });

  it('audits each nested patient resource it serves', async () => {
    for (const tab of ['notes', 'medications', 'documents', 'history']) {
      const before = (await phiReads()).length;
      const response = await request(harness.server).get(`/api/v1/patients/${patientPublicId}/${tab}`).set(as());
      expect(response.status, `${tab}: ${JSON.stringify(response.body)}`).toBe(200);
      expect((await phiReads()).length, tab).toBe(before + 1);
    }
  });

  it('attributes a handler-written disclosure (patient.view) to the reader’s hospital and session, once', async () => {
    const views = () =>
      harness.prisma.auditEvent.findMany({ where: { eventType: 'patient.view', actorId: doctorUserId } });
    const before = (await views()).length;
    const phiBefore = (await phiReads()).length;
    expect((await request(harness.server).get(`/api/v1/patients/${patientPublicId}`).set(as())).status).toBe(200);
    const rows = await views();
    expect(rows.length).toBe(before + 1);
    expect(rows.every((row) => row.hospitalId === hospitalId)).toBe(true);
    expect(rows.every((row) => row.sessionId !== null)).toBe(true);
    // Handler-audited: no second, interceptor-written event for the same read.
    expect((await phiReads()).length).toBe(phiBefore);
  });

  it('writes no phi.read for a route classified @NotPhi', async () => {
    const before = (await phiReads()).length;
    const response = await request(harness.server).get('/api/v1/medications').set(as());
    expect(response.status, JSON.stringify(response.body)).toBe(200);
    expect((await phiReads()).length).toBe(before);
  });

  it('writes nothing for a refused read: no disclosure happened', async () => {
    const before = (await phiReads()).length;
    const response = await request(harness.server).get('/api/v1/patients/PT-DOES-NOT-EXIST/vitals').set(as());
    expect(response.status).toBe(404);
    expect((await phiReads()).length).toBe(before);
  });
});

describe('fail-closed when the ledger refuses the write', () => {
  it('answers 503 and withholds the data of an interceptor-audited read', async () => {
    await refuseLedger('phi.read');
    try {
      const response = await request(harness.server).get(`/api/v1/patients/${patientPublicId}/vitals`).set(as());
      expect(response.status).toBe(503);
      expect(JSON.stringify(response.body)).toContain('audit_unavailable');
      expect(response.body).not.toHaveProperty('data');
    } finally {
      await restoreLedger();
    }
  });

  it('answers 503 and withholds the patient of a handler-audited read', async () => {
    await refuseLedger('patient.view');
    try {
      const response = await request(harness.server).get(`/api/v1/patients/${patientPublicId}`).set(as());
      expect(response.status).toBe(503);
      expect(JSON.stringify(response.body)).not.toContain(patientPublicId);
    } finally {
      await restoreLedger();
    }
    // And the read works again once the ledger does.
    expect((await request(harness.server).get(`/api/v1/patients/${patientPublicId}`).set(as())).status).toBe(200);
  });
});
