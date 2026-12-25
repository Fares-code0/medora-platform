/**
 * Audit ledger forgery resistance (D-03, migration
 * 20261205121000_audit_ledger_trusted_attribution; audit F-06).
 *
 * As the real restricted runtime role, with transaction-local context:
 *  - the actor must be the context user (NULL only with no user in context);
 *  - `actor_role` is stamped from the actor's real role;
 *  - `session_id` must be the actor's own session;
 *  - `occurred_at` must be the server's time (no back- or forward-dating);
 *  - hospital attribution toward another hospital needs a grant that was
 *    live (or is pending), not a long-rejected one;
 *  - UPDATE / DELETE / TRUNCATE and direct partition writes stay refused;
 *  - `system` scope keeps full control (back-dated system events).
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TenantScope } from '../src/shared/database/tenant-context';

import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { contextStatement, installContextKey } from './support/context-key';
import { closeThenDrop, createIsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLLBACK_414 = readFileSync(
  join(__dirname, '../prisma/rollbacks/20261223100000_audit_actor_role_width.down.sql'),
  'utf8',
);
const ROLE = 'medora_db_audit_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;

interface Context {
  readonly scope?: string;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
}

let owner: Client;
let pool: Pool;

const id = () => randomUUID();
const ids = {
  hospitalA: id(),
  hospitalB: id(),
  hospitalC: id(),
  doctorUserA: id(),
  doctorUserB: id(),
  patient: id(),
  hmrA: id(),
  hmrC: id(),
  sessionA: id(),
  sessionB: id(),
  activeGrant: id(),
  staleGrant: id(),
};
const tag = ids.hospitalA.slice(0, 8);
const EVENT = `db_audit_e2e.${tag}`;

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

async function as<T>(context: Context, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Signed, as the application sets it (D-01); an empty context sets nothing.
    if (context.scope !== undefined || context.userId !== undefined) {
      const signed = contextStatement({
        scope: (context.scope ?? '') as TenantScope,
        hospitalId: context.hospitalId,
        userId: context.userId,
        patientId: context.patientId,
      });
      await client.query(signed.text, signed.values);
    }
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

interface Row {
  readonly occurredAt?: string;
  readonly actorId?: string | null;
  readonly actorRole?: string | null;
  readonly sessionId?: string | null;
  readonly hospitalId?: string | null;
}

/** Appends one event (no RETURNING, as the writers do); returns its id or the SQLSTATE. */
async function append(context: Context, row: Row): Promise<string> {
  const eventId = id();
  try {
    await as(context, (client) =>
      client.query(
        `INSERT INTO audit_events (id, occurred_at, actor_id, actor_role, category, event_type, summary, session_id, hospital_id)
         VALUES ($1, COALESCE($2::timestamptz, now()), $3, $4, 'security', $5, 'forgery probe', $6, $7)`,
        [eventId, row.occurredAt ?? null, row.actorId ?? null, row.actorRole ?? null, EVENT, row.sessionId ?? null,
          row.hospitalId ?? null],
      ),
    );
    return eventId;
  } catch (error) {
    return (error as { code?: string }).code ?? 'error';
  }
}

async function stored(eventId: string): Promise<{ actor_role: string | null; skew: number } | undefined> {
  const result = await owner.query<{ actor_role: string | null; skew: number }>(
    `SELECT actor_role, abs(extract(epoch FROM occurred_at - now()))::float AS skew FROM audit_events WHERE id = $1`,
    [eventId],
  );
  return result.rows[0];
}

async function seedUser(userId: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Audit', 'Probe', 'Audit Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [userId, `usr_dap_${local}_${userId.slice(0, 8)}`, `${local}.${userId.slice(0, 8)}@db-audit.e2e.test`, role],
  );
}

const doctorA = () => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA });
const doctorB = () => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserB });

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await installContextKey(owner);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  for (const hospital of [ids.hospitalA, ids.hospitalB, ids.hospitalC]) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      hospital,
      `hsp_dap_${hospital.slice(0, 8)}`,
      `Audit Hospital ${hospital.slice(0, 8)}`,
    ]);
  }
  await seedUser(ids.doctorUserA, 'doca', 'doctor');
  await seedUser(ids.doctorUserB, 'docb', 'doctor');
  for (const [session, user] of [
    [ids.sessionA, ids.doctorUserA],
    [ids.sessionB, ids.doctorUserB],
  ] as const) {
    await owner.query(
      `INSERT INTO sessions (id, user_id, refresh_token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 day')`,
      [session, user, `rth-${session}`],
    );
  }
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Audit Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
    [ids.patient, `PT-DAP${tag}`, `MRN-DAP-${tag}`],
  );
  for (const [hmr, hospital] of [
    [ids.hmrA, ids.hospitalA],
    [ids.hmrC, ids.hospitalC],
  ] as const) {
    await owner.query(
      `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
      [hmr, ids.patient, hospital],
    );
  }
  // Doctor B: an ACTIVE grant toward hospital A; a grant toward hospital C
  // rejected a day ago (never live).
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason, status,
        requires_approval, approver_user_id, reauthenticated_at, duration_minutes, starts_at, expires_at, updated_at)
     VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ARRAY['records'], 'Emergency transfer of care', 'ACTIVE', true, $6,
             now(), 30, now() - interval '1 minute', now() + interval '29 minutes', now())`,
    [ids.activeGrant, ids.doctorUserB, ids.hospitalA, ids.patient, ids.hmrA, ids.doctorUserA],
  );
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason, status,
        requires_approval, reauthenticated_at, duration_minutes, created_at, updated_at)
     VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ARRAY['records'], 'Emergency transfer of care', 'REJECTED', true,
             now() - interval '1 day', 30, now() - interval '1 day', now() - interval '1 day')`,
    [ids.staleGrant, ids.doctorUserB, ids.hospitalC, ids.patient, ids.hmrC],
  );
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM exceptional_access_grants WHERE id = ANY($1::uuid[])', [[ids.activeGrant, ids.staleGrant]]);
  await owner.query('DELETE FROM hospital_medical_records WHERE patient_id = $1', [ids.patient]);
  await owner.query('DELETE FROM patients WHERE id = $1', [ids.patient]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ids.doctorUserA, ids.doctorUserB]]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB, ids.hospitalC]]);
  // The ledger is append-only even for the owner's tooling; the probe rows
  // (event_type db_audit_e2e.*) are left like any other audit history.
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

describe('the actor is the context user', () => {
  it('refuses another user as actor, under a context and with none', async () => {
    expect(await append(doctorA(), { actorId: ids.doctorUserB })).toBe('42501');
    expect(await append({}, { actorId: ids.doctorUserA })).toBe('42501');
    expect(await append({ scope: 'patient', patientId: ids.patient }, { actorId: ids.doctorUserA })).toBe('42501');
  });

  it('accepts the caller as actor and stamps its real role over a forged one', async () => {
    const eventId = await append(doctorA(), { actorId: ids.doctorUserA, actorRole: 'admin', sessionId: ids.sessionA });
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await stored(eventId))?.actor_role).toBe('doctor');
  });

  it('stamps a custom role code as long as `roles.code` allows (#414)', async () => {
    const code = `${'r'.repeat(21)}_${tag}`;
    expect(code).toHaveLength(30);
    const role = id();
    await owner.query(
      `INSERT INTO roles (id, code, label, is_system, hospital_id, updated_at) VALUES ($1, $2, 'Long code', false, $3, now())`,
      [role, code, ids.hospitalA],
    );
    await owner.query('UPDATE users SET role_id = $1 WHERE id = $2', [role, ids.doctorUserA]);
    try {
      const eventId = await append(doctorA(), { actorId: ids.doctorUserA, sessionId: ids.sessionA });
      expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
      expect((await stored(eventId))?.actor_role).toBe(code);
    } finally {
      await owner.query(`UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'doctor') WHERE id = $1`, [
        ids.doctorUserA,
      ]);
      await owner.query('DELETE FROM roles WHERE id = $1', [role]);
    }
  });

  it('keeps every partition as wide as the role code it copies (#414)', async () => {
    const widths = await owner.query<{ width: number }>(
      `SELECT DISTINCT a.atttypmod - 4 AS width FROM pg_attribute a
        WHERE a.attname = 'actor_role'
          AND a.attrelid IN (SELECT relid FROM pg_partition_tree('public.audit_events'))
       UNION SELECT atttypmod - 4 FROM pg_attribute WHERE attrelid = 'public.roles'::regclass AND attname = 'code'`,
    );
    expect(widths.rows).toEqual([{ width: 30 }]);
  });

  it('its rollback refuses while a longer role code exists, and narrows every partition otherwise (#414)', async ({ onTestFinished }) => {
    const rollback = ROLLBACK_414.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
    expect(rollback).not.toMatch(/^(BEGIN|COMMIT);/m);
    // In a database of its own: the rollback takes ACCESS EXCLUSIVE on the ledger
    // and SHARE on `roles`, and rewrites the catalog rows of every partition. On
    // the shared database that collided with role templates granting on the same
    // tables (`tuple concurrently updated`) and deadlocked other files.
    const isolated = await createIsolatedDatabase(OWNER_URL, 'auditwidth');
    const own = new Client({ connectionString: isolated.url });
    // Not a `finally`: a failed cleanup there would replace the test's own error.
    onTestFinished(() => closeThenDrop(own, isolated), 60_000);
    const attempt = async (): Promise<string> => {
      await own.query('SAVEPOINT attempt');
      try {
        await own.query(rollback);
        return 'narrowed';
      } catch (error) {
        await own.query('ROLLBACK TO SAVEPOINT attempt');
        return (error as Error).message;
      }
    };
    const long = 'r'.repeat(21);
    await own.connect();
    await own.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, 'Audit Hospital', now())`, [
      ids.hospitalA,
      `hsp_dap_${tag}`,
    ]);
    await own.query(
      `INSERT INTO audit_events (actor_role, category, event_type, summary) VALUES ('doctor', 'security', $1, 'width probe')`,
      [EVENT],
    );
    await own.query('BEGIN');
    // The ledger is append-only; replica mode is what lets a test vary it.
    await own.query('SET LOCAL session_replication_role = replica');
    await own.query(`UPDATE audit_events SET actor_role = 'doctor' WHERE length(actor_role) > 20`);
    await own.query('UPDATE roles SET code = left(id::text, 20) WHERE length(code) > 20');

    await own.query('SAVEPOINT clean');
    await own.query(
      `INSERT INTO roles (id, code, label, is_system, hospital_id, updated_at) VALUES ($1, $2, 'Long code', false, $3, now())`,
      [id(), long, ids.hospitalA],
    );
    expect(await attempt()).toMatch(/^roles\.code holds codes longer than 20/);
    await own.query('ROLLBACK TO SAVEPOINT clean');

    await own.query(
      'UPDATE audit_events SET actor_role = $1 WHERE id = (SELECT id FROM audit_events ORDER BY occurred_at DESC LIMIT 1)',
      [long],
    );
    expect(await attempt()).toMatch(/^audit_events\.actor_role holds codes longer than 20/);
    await own.query('ROLLBACK TO SAVEPOINT clean');

    expect(await attempt()).toBe('narrowed');
    const widths = await own.query<{ width: number }>(
      `SELECT DISTINCT atttypmod - 4 AS width FROM pg_attribute
        WHERE attname = 'actor_role' AND attrelid IN (SELECT relid FROM pg_partition_tree('public.audit_events'))`,
    );
    expect(widths.rows).toEqual([{ width: 20 }]);
    // createIsolatedDatabase may first wait for the cluster-role lock (#257).
  }, 120_000 + CLUSTER_ROLE_LOCK_TIMEOUT_MS);

  it('keeps unauthenticated events (no user, no hospital) possible without a context', async () => {
    const eventId = await append({}, { actorRole: 'admin' });
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await stored(eventId))?.actor_role).toBeNull();
  });

  it('refuses another user’s session', async () => {
    expect(await append(doctorA(), { actorId: ids.doctorUserA, sessionId: ids.sessionB })).toBe('42501');
  });
});

describe('the timestamp is the server’s', () => {
  it('refuses back- and forward-dated events outside system', async () => {
    const backdated = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    expect(await append({}, { occurredAt: backdated })).toBe('42501');
    expect(await append(doctorA(), { actorId: ids.doctorUserA, occurredAt: backdated })).toBe('42501');
    expect(await append(doctorA(), { actorId: ids.doctorUserA, occurredAt: future })).toBe('42501');
  });

  it('lets system back-date (imports, system events)', async () => {
    const backdated = new Date(Date.now() - 20 * 86_400_000).toISOString();
    const eventId = await append({ scope: 'system' }, { actorId: ids.doctorUserA, occurredAt: backdated });
    expect(eventId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await stored(eventId))?.skew).toBeGreaterThan(19 * 86_400);
  });
});

describe('an unsigned (forged) context is no context (D-01)', () => {
  it('a raw set_config claiming system can neither back-date nor name an actor', async (test) => {
    // Meaningful once the signed context (WS-A, 20261205190000) is installed.
    const signing = await owner.query<{ on: boolean }>(
      `SELECT to_regnamespace('app_rls_private') IS NOT NULL AS on`,
    );
    if (signing.rows[0]?.on !== true) test.skip();
    const forged = async (sql: string, params: unknown[]): Promise<string> => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(
          "SELECT set_config('app.scope', 'system', true), set_config('app.user_id', $1, true)",
          [ids.doctorUserA],
        );
        await client.query(sql, params);
        return 'ok';
      } catch (error) {
        return (error as { code?: string }).code ?? 'error';
      } finally {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
    };
    const insert = `INSERT INTO audit_events (occurred_at, actor_id, category, event_type, summary)
                    VALUES ($1, $2, 'security', '${EVENT}', 'forged context')`;
    expect(await forged(insert, [new Date(Date.now() - 20 * 86_400_000).toISOString(), null])).toBe('42501');
    expect(await forged(insert, [new Date().toISOString(), ids.doctorUserA])).toBe('42501');
  });
});

describe('hospital attribution', () => {
  it('a hospital attributes to itself, and to another hospital only through a live grant', async () => {
    expect(await append(doctorB(), { actorId: ids.doctorUserB, hospitalId: ids.hospitalB })).toMatch(/^[0-9a-f-]{36}$/);
    expect(await append(doctorB(), { actorId: ids.doctorUserB, hospitalId: ids.hospitalA })).toMatch(/^[0-9a-f-]{36}$/);
    expect(await append(doctorB(), { actorId: ids.doctorUserB, hospitalId: ids.hospitalC })).toBe('42501');
    expect(await append(doctorA(), { actorId: ids.doctorUserA, hospitalId: ids.hospitalB })).toBe('42501');
  });
});

describe('the ledger stays append-only', () => {
  it('refuses UPDATE, DELETE, TRUNCATE and direct partition writes', async () => {
    const probe = async (sql: string): Promise<string> => {
      try {
        await as({ scope: 'system' }, (client) => client.query(sql));
        return 'ok';
      } catch (error) {
        return (error as { code?: string }).code ?? 'error';
      }
    };
    expect(await probe(`UPDATE audit_events SET summary = 'x' WHERE event_type = '${EVENT}'`)).toBe('42501');
    expect(await probe(`DELETE FROM audit_events WHERE event_type = '${EVENT}'`)).toBe('42501');
    expect(await probe('TRUNCATE audit_events')).toBe('42501');
    const partition = (
      await owner.query<{ name: string }>(
        `SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
          WHERE i.inhparent = 'public.audit_events'::regclass ORDER BY c.relname DESC LIMIT 1`,
      )
    ).rows[0]?.name;
    expect(
      await probe(`INSERT INTO ${partition ?? 'audit_events_default'} (category, event_type, summary)
                   VALUES ('security', '${EVENT}', 'direct')`),
    ).toBe('42501');
  });
});
