/**
 * Mid-statement context forgery (independent review 2026-11-29, CRITICAL-1 /
 * HIGH-1; migration 20261205192000_context_reads_statement_stable).
 *
 * `set_config()` is an ordinary function, so one statement can change its own
 * `app.*` settings part-way through — on row 2 of a sub-select — after the
 * statement-level `signed_tenant_context` check already passed on row 1.
 * Each test below reproduces one of the review's proofs, as a real LOGIN role
 * provisioned from `prisma/roles/provision-runtime-role.sql`, with a context
 * signed by the application's signer and signing ENFORCED. Every one must
 * fail closed: row 2 (after the flip) gains nothing that row 1 did not have.
 *
 * Negative control: run against a database without 20261205192000 and the
 * forged rows come back (see the WS-A report).
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  createContextSigner,
  TENANT_SETTINGS_SQL,
  tenantSettings,
  type TenantContext,
} from '../src/shared/database/tenant-context';

import { installContextKey, testContextKey } from './support/context-key';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = process.env['E2E_MIDSTATEMENT_ROLE'] ?? 'medora_midstatement_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const signer = createContextSigner(testContextKey());

let owner: Client;
let pool: Pool;

const id = () => randomUUID();
const ids = {
  hospitalA: id(),
  hospitalB: id(),
  patientA: id(),
  patientB: id(),
  hmrA: id(),
  hmrB: id(),
  userPatientA: id(),
  userPatientB: id(),
  userDoctorA: id(),
  userDoctorB: id(),
  userStaffB: id(),
  doctorA: id(),
  employmentA: id(),
  visitType: id(),
  recordA: id(),
  grant: id(),
};
const tag = ids.hospitalA.slice(0, 8);
const publicIdB = `PT-MID${ids.patientB.slice(0, 8)}`;
const allUsers = [ids.userPatientA, ids.userPatientB, ids.userDoctorA, ids.userDoctorB, ids.userStaffB];

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

async function as<T>(context: TenantContext, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(TENANT_SETTINGS_SQL, tenantSettings(context, signer));
    const result = await work(client);
    await client.query('ROLLBACK');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** A two-row driver whose row 2 rewrites `setting` to `forged` (row 1 keeps `genuine`). */
const flip = (setting: string, genuine: string, forged: string) =>
  `(SELECT g, set_config('${setting}', CASE g WHEN 1 THEN '${genuine}' ELSE '${forged}' END, true) AS s
      FROM generate_series(1, 2) g)`;

/** Rows `inner` returns per driver row (LATERAL, OFFSET 0 so it re-runs per row). */
async function perRow(context: TenantContext, driver: string, inner: string, params: unknown[] = []): Promise<Record<number, number>> {
  return as(context, async (client) => {
    const result = await client.query<{ g: number; n: number }>(
      `SELECT x.g, count(u.*)::int AS n FROM ${driver} x
         LEFT JOIN LATERAL (${inner.replace('$WHERE', 'x.g > 0 AND x.s IS NOT NULL')} OFFSET 0) u ON true
        GROUP BY x.g ORDER BY x.g`,
      params,
    );
    return Object.fromEntries(result.rows.map((row) => [row.g, row.n]));
  });
}

async function sqlState(context: TenantContext, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await as(context, (client) => client.query(sql, params));
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'error';
  }
}

const patientA: TenantContext = { scope: 'patient', userId: ids.userPatientA, patientId: ids.patientA };
const hospitalA: TenantContext = { scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.userDoctorA };
const hospitalB: TenantContext = { scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.userStaffB };

async function seedUser(userId: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Mid', 'Probe', 'Mid Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [userId, `usr_mid_${local}_${userId.slice(0, 8)}`, `${local}.${userId.slice(0, 8)}@db-midstatement.e2e.test`, role],
  );
  await owner.query(
    `INSERT INTO sessions (user_id, refresh_token_hash, expires_at) VALUES ($1, $2, now() + interval '1 day')`,
    [userId, `hash-mid-${userId}`],
  );
}

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  await installContextKey(owner);
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });

  for (const [hospital, name] of [
    [ids.hospitalA, 'A'],
    [ids.hospitalB, 'B'],
  ] as const) {
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`, [
      hospital,
      `hsp_mid_${hospital.slice(0, 8)}`,
      `Mid Hospital ${name} ${hospital.slice(0, 8)}`,
    ]);
  }
  await seedUser(ids.userPatientA, 'pata', 'patient');
  await seedUser(ids.userPatientB, 'patb', 'patient');
  await seedUser(ids.userDoctorA, 'doca', 'doctor');
  await seedUser(ids.userDoctorB, 'docb', 'doctor');
  await seedUser(ids.userStaffB, 'stfb', 'doctor');
  for (const [patient, publicId, hmr, hospital, user] of [
    [ids.patientA, `PT-MID${tag}`, ids.hmrA, ids.hospitalA, ids.userPatientA],
    [ids.patientB, publicIdB, ids.hmrB, ids.hospitalB, ids.userPatientB],
  ] as const) {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
       VALUES ($1, $2, $3, 'Mid Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, now())`,
      [patient, publicId, `MRN-${publicId}`, user],
    );
    await owner.query(`INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
      hmr,
      patient,
      hospital,
    ]);
  }
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Mid Doctor', 'GP', $3, $4, '+1 555 000 0002', now())`,
    [ids.doctorA, ids.userDoctorA, `LIC-MID-${tag}`, `doctor.${tag}@db-midstatement.e2e.test`],
  );
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    ids.employmentA,
    ids.doctorA,
    ids.hospitalA,
  ]);
  await owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, hospital_id,
                                  hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, now(), 'Consult', 'secret cc', 'hpi', 'pe', $5, $6, $7, now())`,
    [ids.recordA, `MR-MID${tag}`, ids.patientA, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  // Doctor B holds an ACTIVE exceptional grant on patient A at hospital A (HIGH-1).
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories,
        reason, status, requires_approval, approver_user_id, reauthenticated_at, duration_minutes,
        starts_at, expires_at, updated_at)
     VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ARRAY['records'], 'Emergency transfer of care',
             'ACTIVE', true, $6, now(), 30, now() - interval '1 minute', now() + interval '29 minutes', now())`,
    [ids.grant, ids.userDoctorB, ids.hospitalA, ids.patientA, ids.hmrA, ids.userDoctorA],
  );

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM exceptional_access_grants WHERE id = $1', [ids.grant]);
  await owner.query('DELETE FROM medical_records WHERE id = $1', [ids.recordA]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [ids.employmentA]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [ids.doctorA]);
  await owner.query('DELETE FROM hospital_medical_records WHERE id = ANY($1::uuid[])', [[ids.hmrA, ids.hmrB]]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [[ids.patientA, ids.patientB]]);
  await owner.query("DELETE FROM audit_events WHERE event_type = 'midstatement.probe'").catch(() => undefined);
  await owner.query('DELETE FROM sessions WHERE user_id = ANY($1::uuid[])', [allUsers]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [allUsers]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await withRoleProvisioningLock(owner, async () => {
    await dropTestRole(owner, ROLE);
  });
  await owner.end();
});

describe('a context changed mid-statement gains nothing (CRITICAL-1)', () => {
  it('shows the mechanism: a getter read after the flip is not trusted', async () => {
    const rows = await as(patientA, async (client) =>
      (
        await client.query<{ g: number; live: string | null }>(
          `SELECT x.g, app_rls.scope() AS live FROM ${flip('app.scope', 'patient', 'system')} x ORDER BY 1`,
        )
      ).rows,
    );
    expect(rows).toEqual([
      { g: 1, live: 'patient' },
      { g: 2, live: null },
    ]);
  });

  it.each([
    ['patient', patientA, 'patient'],
    ['hospital', hospitalA, 'hospital'],
  ] as const)('a %s context reads no other account after flipping to system (users)', async (_label, context, own) => {
    const before = await perRow(context, flip('app.scope', own, own), 'SELECT id FROM users WHERE $WHERE AND id = ANY($1::uuid[])', [allUsers]);
    const after = await perRow(context, flip('app.scope', own, 'system'), 'SELECT id FROM users WHERE $WHERE AND id = ANY($1::uuid[])', [allUsers]);
    expect(after[2]).toBeLessThanOrEqual(before[1] ?? 0);
    expect(after[2]).toBeLessThan(allUsers.length);
  });

  it.each([
    ['patient', patientA, 'patient'],
    ['hospital', hospitalA, 'hospital'],
  ] as const)('a %s context reads no other session token after flipping to system (sessions)', async (_label, context, own) => {
    const after = await perRow(
      context,
      flip('app.scope', own, 'system'),
      'SELECT refresh_token_hash FROM sessions WHERE $WHERE AND user_id = ANY($1::uuid[])',
      [allUsers],
    );
    expect(after[2]).toBeLessThanOrEqual(1);
  });

  it('hospital A reads no hospital-B patient through a forged registration marker', async () => {
    const after = await perRow(
      hospitalA,
      flip('app.registering_patient', '', publicIdB),
      'SELECT full_name FROM patients WHERE $WHERE AND id = $1',
      [ids.patientB],
    );
    expect(after).toEqual({ 1: 0, 2: 0 });
  });

  it('a hospital context does not borrow a grant holder\'s access by flipping app.user_id (HIGH-1)', async () => {
    const after = await perRow(
      hospitalB,
      flip('app.user_id', ids.userStaffB, ids.userDoctorB),
      'SELECT chief_complaint FROM medical_records WHERE $WHERE AND id = $1',
      [ids.recordA],
    );
    expect(after).toEqual({ 1: 0, 2: 0 });
  });

  it('a patient cannot attribute an audit event to another actor in a multi-row INSERT', async () => {
    const state = await sqlState(
      patientA,
      `INSERT INTO audit_events (actor_id, category, event_type, summary)
       SELECT CASE x.g WHEN 1 THEN $1 ELSE $2 END::uuid, 'system', 'midstatement.probe', 'probe'
         FROM ${flip('app.user_id', ids.userPatientA, ids.userDoctorA)} x`,
      [ids.userPatientA, ids.userDoctorA],
    );
    expect(state).not.toBe('ok');
    const forged = await owner.query(
      "SELECT 1 FROM audit_events WHERE event_type = 'midstatement.probe' AND actor_id = $1",
      [ids.userDoctorA],
    );
    expect(forged.rowCount).toBe(0);
  });

  it('a patient cannot write an anonymous audit event by flipping app.user_id mid-statement (re-review MEDIUM-R1)', async () => {
    // After the flip the acting user reads NULL, and a NULL actor used to pass
    // "the actor is the acting user". The row guard (20261205194000) refuses
    // any row write whose context no longer verifies.
    const state = await sqlState(
      patientA,
      `INSERT INTO audit_events (actor_id, category, event_type, summary)
       SELECT CASE x.g WHEN 1 THEN $1::uuid ELSE NULL END, 'system', 'midstatement.anonymous', 'probe'
         FROM ${flip('app.user_id', ids.userPatientA, ids.userDoctorA)} x`,
      [ids.userPatientA],
    );
    expect(state).toBe('42501');
  });

  it('a patient cannot change another account\'s privileged columns in a multi-row UPDATE', async () => {
    const before = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [ids.userPatientB]);
    // Read back inside the same transaction (as() rolls back): the forged row-2 update did not happen.
    const inside = await as(patientA, async (client) => {
      try {
        await client.query('SAVEPOINT s');
        await client.query(
          `UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'admin')
             FROM ${flip('app.scope', 'patient', 'system')} x
            WHERE (x.g = 1 AND users.id = $1) OR (x.g = 2 AND users.id = $2)`,
          [ids.userPatientA, ids.userPatientB],
        );
      } catch {
        await client.query('ROLLBACK TO SAVEPOINT s');
      }
      await client.query(TENANT_SETTINGS_SQL, tenantSettings({ scope: 'system' }, signer));
      return (
        await client.query<{ code: string }>(
          'SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.id = $1',
          [ids.userPatientB],
        )
      ).rows[0]?.code;
    });
    expect(inside).toBe('patient');
    const after = await owner.query<{ role_id: string }>('SELECT role_id FROM users WHERE id = $1', [ids.userPatientB]);
    expect(after.rows[0]?.role_id).toBe(before.rows[0]?.role_id);
  });

  it('the badge count answers the signed account only, whoever app.user_id names later in the statement (#576)', async () => {
    const asked = `SELECT * FROM app_rls.my_badge_counts(CASE x.g WHEN 1 THEN $1::uuid ELSE $2::uuid END) WHERE $WHERE`;
    expect(
      await perRow(patientA, flip('app.user_id', ids.userPatientA, ids.userPatientB), asked, [ids.userPatientA, ids.userPatientB]),
    ).toEqual({ 1: 1, 2: 0 });
  });

  it('keeps the legitimate paths working', async () => {
    // own account, own session, own patient row, the grant holder's own access
    expect((await perRow(patientA, flip('app.scope', 'patient', 'patient'), 'SELECT id FROM users WHERE $WHERE AND id = $1', [ids.userPatientA]))[2]).toBe(1);
    expect(
      (await perRow(hospitalA, flip('app.scope', 'hospital', 'hospital'), 'SELECT id FROM patients WHERE $WHERE AND id = $1', [ids.patientA]))[2],
    ).toBe(1);
    const holder: TenantContext = { scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.userDoctorB };
    expect(
      (await perRow(holder, flip('app.scope', 'hospital', 'hospital'), 'SELECT id FROM medical_records WHERE $WHERE AND id = $1', [ids.recordA]))[2],
    ).toBe(1);
  });
});

describe('the catalog (CRITICAL-1)', () => {
  it('has no policy that reads a setting directly, calls a getter per row, or calls a helper that reads the context', async () => {
    // Linear, not correlated: the context-reading helpers are found once, and
    // each policy's text is scanned once for the app_rls functions it calls.
    // (A per-policy x per-function regex built from the function name compiled
    // a fresh pattern for every pair and took > 30 s on a CI runner.)
    const bad = await owner.query<{ p: string }>(
      `WITH readers AS MATERIALIZED (
         SELECT f.proname FROM pg_proc f
          WHERE f.pronamespace = 'app_rls'::regnamespace
            AND f.proname NOT IN ('scope','current_hospital_id','current_user_id','current_patient_id','registering_patient','context_ok')
            AND f.prosrc ~ 'app_rls\\.(scope|current_user_id|current_hospital_id|current_patient_id)\\(\\)|current_setting\\(''app\\.'
       ), pol AS (
         SELECT tablename || '.' || policyname AS p, coalesce(qual, '') || ' ' || coalesce(with_check, '') AS t
           FROM pg_policies WHERE schemaname = 'public'
       )
       SELECT p FROM pol
        WHERE t ~ 'current_setting\\(''app\\.'
           OR t ~ '(?<!SELECT )app_rls\\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\\(\\)'
           OR EXISTS (SELECT 1 FROM regexp_matches(t, 'app_rls\\.(\\w+)\\(', 'g') AS m(name)
                       JOIN readers r ON r.proname = m.name[1])
        ORDER BY 1`,
    );
    expect(bad.rows).toEqual([]);
  }, 30_000);

  it('reads the context settings only inside the verifying functions', async () => {
    const readers = await owner.query<{ f: string }>(
      `SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND (p.prosrc ~ 'current_setting\\(''app\\.' OR p.prosrc ~ 'setting_uuid\\(')
        ORDER BY 1`,
    );
    expect(readers.rows.map((row) => row.f).sort()).toEqual(
      [
        'app_rls.context_ok()',
        'app_rls.current_hospital_id()',
        'app_rls.current_patient_id()',
        'app_rls.current_user_id()',
        // Asks `context_ok()` first and reads them for this one call (#576).
        'app_rls.my_badge_counts(uuid)',
        'app_rls.registering_patient()',
        'app_rls.scope()',
      ].sort(),
    );
  });
});
