/**
 * Global Hospital Policy (D1) and the remaining Row-Level Security (D9) —
 * migrations 20261206100000_global_hospital_policy and
 * 20261206101000_remaining_rls, ADR-053.
 *
 * Every assertion runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS, owns
 * nothing) with the signed, transaction-local context the application's
 * adapter sends. Every transaction is rolled back. Fixture rows are written
 * by the owner, which RLS exempts by design.
 *
 * Proves behaviour, not policy text:
 *  - cross-hospital clinical access is denied, own-hospital doctor access kept;
 *  - a receptionist, a Hospital Admin and a Platform Admin read and write no
 *    clinical content through the database (an approved exceptional grant
 *    still reads, read-only — controlled-access semantics unchanged), while
 *    their non-clinical tables (appointments, hospital_medical_records) are
 *    unchanged;
 *  - a hospital-local configuration cannot widen the global policy: a custom
 *    role cannot exceed its category ceiling or derive from admin/patient, a
 *    hospital scope cannot touch system roles or per-user overrides, and no
 *    non-admin system role can hold a platform-only capability;
 *  - the eight newly protected tables are isolated per scope;
 *  - 20261205192000's catalog invariants still hold.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { categoryOf, ceilingFor, type RoleCategory } from '../src/shared/authz/authz-policy';
import type { TenantScope } from '../src/shared/database/tenant-context';

import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { contextStatement, installContextKey } from './support/context-key';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_runtime_ghp_e2e';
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
  patientA: id(),
  hmrA: id(),
  doctorUserA: id(),
  doctorUserB: id(),
  receptionUser: id(),
  adminHA: id(),
  adminGranted: id(),
  adminPA: id(),
  doctorA: id(),
  doctorB: id(),
  employmentA: id(),
  visitType: id(),
  test: id(),
  appointmentA: id(),
  recordA: id(),
  recordNoteA: id(),
  patientNoteA: id(),
  allergyA: id(),
  labOrderA: id(),
  labResultA: id(),
  grant: id(),
  customA: id(),
  fileA: id(),
  verificationA: id(),
  adminProfile: id(),
  integration: id(),
  deadLetter: id(),
  staff: id(),
};
const tag = ids.hospitalA.slice(0, 8);
const customCodes = [`ghp_c1_${tag}`, `ghp_c2_${tag}`, `ghp_c3_${tag}`, `ghp_c4_${tag}`];

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

/** Runs `work` as the runtime role under `context`, then ROLLS BACK. */
async function as<T>(context: Context | null, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (context !== null) {
      const signed = contextStatement({
        scope: (context.scope ?? '') as TenantScope,
        hospitalId: context.hospitalId,
        userId: context.userId,
        patientId: context.patientId,
      });
      await client.query(signed.text, signed.values);
    }
    return await work(client);
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

async function rows(context: Context | null, sql: string, params: unknown[] = []): Promise<number> {
  return as(context, async (client) => (await client.query(sql, params)).rowCount ?? 0);
}

/** The SQLSTATE a statement fails with, or 'ok'. */
async function outcome(context: Context | null, sql: string, params: unknown[] = []): Promise<string> {
  return as(context, async (client) => {
    try {
      await client.query(sql, params);
      return 'ok';
    } catch (error) {
      return (error as { code?: string }).code ?? 'error';
    }
  });
}

async function seedUser(userId: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Policy', 'Probe', 'Policy Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [userId, `usr_ghp_${local}_${userId.slice(0, 8)}`, `${local}.${userId.slice(0, 8)}@ghp.e2e.test`, role],
  );
}

const doctorA = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA });
const doctorB = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserB });
const reception = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.receptionUser });
const hospitalAdmin = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.adminHA });
const grantedAdmin = (): Context => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.adminGranted });
const platformAdmin = (): Context => ({ scope: 'platform', userId: ids.adminPA });
const system = (): Context => ({ scope: 'system' });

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
      `hsp_ghp_${hospital.slice(0, 8)}`,
      `Policy Hospital ${name} ${hospital.slice(0, 8)}`,
    ]);
  }
  await seedUser(ids.doctorUserA, 'doca', 'doctor');
  await seedUser(ids.doctorUserB, 'docb', 'doctor');
  await seedUser(ids.receptionUser, 'recep', 'reception');
  await seedUser(ids.adminHA, 'ha', 'admin');
  await seedUser(ids.adminGranted, 'hag', 'admin');
  await seedUser(ids.adminPA, 'pa', 'admin');

  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Policy Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
    [ids.patientA, `PT-GHP${tag}`, `MRN-GHP-${tag}`],
  );
  await owner.query(
    `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.hmrA, ids.patientA, ids.hospitalA],
  );
  for (const [doctor, user, n] of [
    [ids.doctorA, ids.doctorUserA, 'a'],
    [ids.doctorB, ids.doctorUserB, 'b'],
  ] as const) {
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
       VALUES ($1, $2, 'Policy Doctor', 'GP', $3, $4, '+1 555 000 0002', now())`,
      [doctor, user, `LIC-GHP-${n}-${tag}`, `doctor.${n}.${tag}@ghp.e2e.test`],
    );
  }
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    ids.employmentA,
    ids.doctorA,
    ids.hospitalA,
  ]);
  await owner.query(`INSERT INTO visit_types (id, name, position, updated_at) VALUES ($1, $2, 901, now())`, [
    ids.visitType,
    `Policy visit ${tag}`,
  ]);
  await owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason,
                               hospital_id, hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '400 days', 'Policy reason', $6, $7, $8, now())`,
    [ids.appointmentA, `APT-GHP${tag}`, ids.patientA, ids.doctorA, ids.visitType, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, hospital_id,
                                  hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, now(), 'Consult', 'cc', 'hpi', 'pe', $5, $6, $7, now())`,
    [ids.recordA, `MR-GHP${tag}`, ids.patientA, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO record_notes (id, record_id, author_id, title, body, updated_at)
     VALUES ($1, $2, $3, 'Private', 'doctor-only note', now())`,
    [ids.recordNoteA, ids.recordA, ids.doctorUserA],
  );
  await owner.query(
    `INSERT INTO patient_notes (id, patient_id, author_id, title, body, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, $2, $3, 'Private', 'internal note', $4, $5, now())`,
    [ids.patientNoteA, ids.patientA, ids.doctorUserA, ids.hospitalA, ids.hmrA],
  );
  await owner.query(
    `INSERT INTO patient_allergies (id, patient_id, allergen, severity, reaction, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, $2, 'Penicillin', 'severe', 'Rash', $3, $4, now())`,
    [ids.allergyA, ids.patientA, ids.hospitalA, ids.hmrA],
  );
  await owner.query(
    `INSERT INTO lab_test_catalogue (id, name, code, category, specimen_type, container, updated_at)
     VALUES ($1, $2, $3, 'Hematology', 'Whole blood', 'EDTA', now())`,
    [ids.test, `Policy CBC ${tag}`, `GHP${tag}`],
  );
  await owner.query(
    `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                             hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'indication', $6, $7, $8, now())`,
    [ids.labOrderA, `LAB-GHP${tag}`, ids.patientA, ids.test, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO lab_results (id, lab_order_id, analyte, value_text, unit, ref_text, updated_at)
     VALUES ($1, $2, 'Hb', '13', 'g/dL', '12-16', now())`,
    [ids.labResultA, ids.labOrderA],
  );
  // One Hospital Admin of A holds an ACTIVE exceptional grant on the patient
  // (approved by another admin); the other holds nothing.
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories,
        reason, status, requires_approval, approver_user_id, reauthenticated_at, duration_minutes,
        starts_at, expires_at, updated_at)
     VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ARRAY['records'], 'Complaint investigation',
             'ACTIVE', true, $6, now(), 30, now() - interval '1 minute', now() + interval '29 minutes', now())`,
    [ids.grant, ids.adminGranted, ids.hospitalA, ids.patientA, ids.hmrA, ids.adminHA],
  );
  // A custom role of hospital A derived from reception.
  await owner.query(
    `INSERT INTO roles (id, code, label, is_system, base_role_id, hospital_id, updated_at)
     SELECT $1, $2, 'Policy front desk', false, r.id, $3, now() FROM roles r WHERE r.code = 'reception'`,
    [ids.customA, customCodes[0], ids.hospitalA],
  );
  await owner.query(
    `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind)
     VALUES ($1, $2, 'licence.pdf', 'application/pdf', 1, repeat('a', 64), 'verification_document')`,
    [ids.fileA, `ghp/${tag}/licence.pdf`],
  );
  await owner.query(
    `INSERT INTO doctor_verification_documents (id, doctor_id, kind, file_id, updated_at) VALUES ($1, $2, 'medical_license', $3, now())`,
    [ids.verificationA, ids.doctorA, ids.fileA],
  );
  await owner.query(
    `INSERT INTO admin_profiles (id, user_id, full_name, contact_email, updated_at) VALUES ($1, $2, 'Policy HA', $3, now())`,
    [ids.adminProfile, ids.adminHA, `ha.${tag}@ghp.e2e.test`],
  );
  await owner.query(`INSERT INTO platform_integrations (id, name, updated_at) VALUES ($1, $2, now())`, [
    ids.integration,
    `ghp-${tag}`,
  ]);
  await owner.query(
    `INSERT INTO job_dead_letters (id, job, trigger, attempts, error, correlation_id, failed_at)
     VALUES ($1, $2, 'schedule', 1, 'Error', 'corr', now())`,
    [ids.deadLetter, `ghp.job.${tag}`],
  );
  await owner.query(
    `INSERT INTO job_schedule_leases (job_name, slot_start, owner_instance, expires_at)
     VALUES ($1, now(), 'ghp', now() + interval '1 minute')`,
    [`ghp.job.${tag}`],
  );
  await owner.query(
    `INSERT INTO staff_members (id, name, role, title, department_id, phone, email, working_hours, updated_at)
     SELECT $1, 'Policy Staff', 'receptionist', 'Front desk', d.id, '+1 555 000 0003', $2, '9-5', now()
       FROM departments d ORDER BY d.id LIMIT 1`,
    [ids.staff, `staff.${tag}@ghp.e2e.test`],
  );

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM staff_members WHERE id = $1', [ids.staff]);
  await owner.query('DELETE FROM job_schedule_leases WHERE job_name = $1', [`ghp.job.${tag}`]);
  await owner.query('DELETE FROM job_dead_letters WHERE id = $1', [ids.deadLetter]);
  await owner.query('DELETE FROM platform_integrations WHERE id = $1', [ids.integration]);
  await owner.query('DELETE FROM admin_profiles WHERE id = $1', [ids.adminProfile]);
  await owner.query('DELETE FROM doctor_verification_documents WHERE id = $1', [ids.verificationA]);
  await owner.query('DELETE FROM files WHERE id = $1', [ids.fileA]);
  await owner.query('DELETE FROM roles WHERE code = ANY($1::text[])', [customCodes]);
  await owner.query('DELETE FROM exceptional_access_grants WHERE id = $1', [ids.grant]);
  await owner.query('DELETE FROM lab_results WHERE lab_order_id = $1', [ids.labOrderA]);
  await owner.query('DELETE FROM lab_orders WHERE id = $1', [ids.labOrderA]);
  await owner.query('DELETE FROM lab_test_catalogue WHERE id = $1', [ids.test]);
  await owner.query('DELETE FROM record_notes WHERE record_id = $1', [ids.recordA]);
  await owner.query('DELETE FROM medical_records WHERE id = $1', [ids.recordA]);
  await owner.query('DELETE FROM patient_notes WHERE id = $1', [ids.patientNoteA]);
  await owner.query('DELETE FROM patient_allergies WHERE id = $1', [ids.allergyA]);
  await owner.query('DELETE FROM appointment_events WHERE appointment_id = $1', [ids.appointmentA]);
  await owner.query('DELETE FROM appointments WHERE id = $1', [ids.appointmentA]);
  await owner.query('DELETE FROM visit_types WHERE id = $1', [ids.visitType]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [ids.employmentA]);
  await owner.query('DELETE FROM doctors WHERE id = ANY($1::uuid[])', [[ids.doctorA, ids.doctorB]]);
  await owner.query('DELETE FROM hospital_medical_records WHERE id = $1', [ids.hmrA]);
  await owner.query('DELETE FROM patients WHERE id = $1', [ids.patientA]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [
    [ids.doctorUserA, ids.doctorUserB, ids.receptionUser, ids.adminHA, ids.adminGranted, ids.adminPA],
  ]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

const CLINICAL_READS: readonly [string, () => string][] = [
  ['medical_records', () => ids.recordA],
  ['record_notes', () => ids.recordNoteA],
  ['patient_notes', () => ids.patientNoteA],
  ['patient_allergies', () => ids.allergyA],
  ['lab_orders', () => ids.labOrderA],
  ['lab_results', () => ids.labResultA],
];

describe('clinical content needs a clinical actor (D1)', () => {
  it('keeps the own-hospital doctor’s read and write', async () => {
    for (const [table, row] of CLINICAL_READS) {
      expect(await rows(doctorA(), `SELECT 1 FROM ${table} WHERE id = $1`, [row()]), table).toBe(1);
    }
    expect(await rows(doctorA(), `UPDATE patient_notes SET title = 'x' WHERE id = $1`, [ids.patientNoteA])).toBe(1);
  });

  it('denies a doctor of another hospital (cross-hospital)', async () => {
    for (const [table, row] of CLINICAL_READS) {
      expect(await rows(doctorB(), `SELECT 1 FROM ${table} WHERE id = $1`, [row()]), table).toBe(0);
    }
    expect(
      await outcome(
        doctorB(),
        `INSERT INTO patient_notes (patient_id, author_id, title, body, hospital_id, hospital_medical_record_id, updated_at)
         VALUES ($1, $2, 't', 'b', $3, $4, now())`,
        [ids.patientA, ids.doctorUserB, ids.hospitalA, ids.hmrA],
      ),
    ).toBe('42501');
  });

  for (const [who, context] of [
    ['a receptionist', reception],
    ['a Hospital Admin', hospitalAdmin],
    ['a Platform Admin', platformAdmin],
  ] as const) {
    it(`gives ${who} no clinical row and no clinical write`, async () => {
      for (const [table, row] of CLINICAL_READS) {
        expect(await rows(context(), `SELECT 1 FROM ${table} WHERE id = $1`, [row()]), table).toBe(0);
      }
      expect(await rows(context(), `UPDATE medical_records SET chief_complaint = 'x' WHERE id = $1`, [ids.recordA])).toBe(0);
      expect(
        await outcome(
          context(),
          `INSERT INTO patient_notes (patient_id, author_id, title, body, hospital_id, hospital_medical_record_id, updated_at)
           VALUES ($1, $2, 't', 'b', $3, $4, now())`,
          [ids.patientA, context().userId, ids.hospitalA, ids.hmrA],
        ),
      ).toBe('42501');
    });
  }

  it('keeps the non-clinical tables reception and Hospital Admin work with', async () => {
    for (const context of [reception, hospitalAdmin]) {
      expect(await rows(context(), 'SELECT 1 FROM appointments WHERE id = $1', [ids.appointmentA])).toBe(1);
      expect(await rows(context(), 'SELECT 1 FROM hospital_medical_records WHERE id = $1', [ids.hmrA])).toBe(1);
      expect(await rows(context(), 'SELECT 1 FROM patients WHERE id = $1', [ids.patientA])).toBe(1);
    }
  });

  it('leaves controlled access as it was: an approved grant reads, read-only', async () => {
    expect(await rows(grantedAdmin(), 'SELECT 1 FROM medical_records WHERE id = $1', [ids.recordA])).toBe(1);
    expect(await rows(grantedAdmin(), 'SELECT 1 FROM record_notes WHERE id = $1', [ids.recordNoteA])).toBe(1);
    expect(await rows(grantedAdmin(), `UPDATE medical_records SET chief_complaint = 'x' WHERE id = $1`, [ids.recordA])).toBe(0);
  });

  it('composes with category-scoped break-glass whichever migration runs first (review G-M2)', async () => {
    // Re-runs this migration inside a rolled-back owner transaction after a
    // stand-in for 20261206161000's helper is created: the exceptional-access
    // path must then be the category-checked one, and nothing may keep the
    // uncategorised helper. The stand-in reads the real grant but covers
    // `records` only, as the fixture grant's categories do.
    const migration = readFileSync(
      join(__dirname, '../prisma/migrations/20261206100000_global_hospital_policy/migration.sql'),
      'utf8',
    ).replace(/^(BEGIN|COMMIT);\s*$/gm, '');
    const policyText = async (): Promise<Map<string, string>> =>
      new Map(
        (
          await owner.query<{ n: string; q: string }>(
            `SELECT polname AS n, pg_get_expr(polqual, polrelid) AS q FROM pg_policy WHERE polname ~ '_clinical_actor_read$'`,
          )
        ).rows.map((r) => [r.n, r.q]),
      );
    await owner.query('BEGIN');
    try {
      // Once 20261206161000 is deployed too (both branches on main), the real
      // category helper already exists: re-run this migration against it
      // instead of a stand-in, so the test holds in either state.
      const realHelper = (
        await owner.query<{ h: boolean }>(
          `SELECT to_regprocedure('app_rls.has_controlled_category_access_ctx(uuid,uuid,uuid,text)') IS NOT NULL AS h`,
        )
      ).rows[0]?.h;
      if (realHelper !== true) {
        expect((await policyText()).get('medical_records_clinical_actor_read')).toContain('has_controlled_access_ctx');
        await owner.query(`
          CREATE FUNCTION app_rls.has_controlled_category_access_ctx(ctx_user uuid, p_patient uuid, p_hospital uuid, p_category text)
          RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog
          AS $$ SELECT p_category = 'records' AND app_rls.has_controlled_access_ctx(ctx_user, p_patient, p_hospital) $$`);
      }
      await owner.query(migration);
      const after = await policyText();
      expect(after.get('medical_records_clinical_actor_read')).toContain(`has_controlled_category_access_ctx`);
      expect(after.get('medical_records_clinical_actor_read')).toContain(`'records'::text`);
      expect(after.get('lab_orders_clinical_actor_read')).toContain(`'labs'::text`);
      for (const [name, qual] of after) expect(qual, name).not.toMatch(/has_controlled_access_ctx/);
      // Behaviour as the runtime role: the records grant reads records (and
      // their children), never another category; a plain admin still nothing.
      await owner.query(`SET LOCAL ROLE ${ROLE}`);
      const read = async (context: Context, sql: string, params: unknown[]): Promise<number> => {
        const signed = contextStatement({
          scope: (context.scope ?? '') as TenantScope,
          hospitalId: context.hospitalId,
          userId: context.userId,
          patientId: context.patientId,
        });
        await owner.query(signed.text, signed.values);
        return (await owner.query(sql, params)).rowCount ?? 0;
      };
      expect(await read(grantedAdmin(), 'SELECT 1 FROM medical_records WHERE id = $1', [ids.recordA])).toBe(1);
      expect(await read(grantedAdmin(), 'SELECT 1 FROM record_notes WHERE id = $1', [ids.recordNoteA])).toBe(1);
      expect(await read(grantedAdmin(), 'SELECT 1 FROM lab_orders WHERE id = $1', [ids.labOrderA])).toBe(0);
      expect(await read(hospitalAdmin(), 'SELECT 1 FROM medical_records WHERE id = $1', [ids.recordA])).toBe(0);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('still lets system scope reach everything', async () => {
    for (const [table, row] of CLINICAL_READS) {
      expect(await rows(system(), `SELECT 1 FROM ${table} WHERE id = $1`, [row()]), table).toBe(1);
    }
  });
});

describe('local configuration cannot weaken the global policy (D1)', () => {
  const grant = (roleCode: string, permission: string) =>
    `INSERT INTO role_permissions (role_id, permission_id)
     SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = '${roleCode}' AND p.code = '${permission}'
     ON CONFLICT DO NOTHING`;

  it('lets a hospital grant its custom role a permission inside the ceiling (stricter is allowed)', async () => {
    expect(await outcome(hospitalAdmin(), grant(customCodes[0]!, 'patients.view'))).toBe('ok');
  });

  it('refuses a custom-role grant beyond its category ceiling, in any scope', async () => {
    expect(await outcome(hospitalAdmin(), grant(customCodes[0]!, 'records.view'))).toBe('42501');
    expect(await outcome(platformAdmin(), grant(customCodes[0]!, 'records.view'))).toBe('42501');
    expect(await outcome(system(), grant(customCodes[0]!, 'roles.manage'))).toBe('42501');
  });

  it('refuses a custom role derived from admin or patient, and a change of base', async () => {
    for (const base of ['admin', 'patient']) {
      expect(
        await outcome(
          hospitalAdmin(),
          `INSERT INTO roles (code, label, is_system, base_role_id, hospital_id, updated_at)
           SELECT $1, 'x', false, r.id, $2, now() FROM roles r WHERE r.code = $3`,
          [customCodes[1], ids.hospitalA, base],
        ),
        base,
      ).toBe('42501');
    }
    expect(
      await outcome(
        hospitalAdmin(),
        `UPDATE roles SET base_role_id = (SELECT id FROM roles WHERE code = 'doctor') WHERE id = $1`,
        [ids.customA],
      ),
    ).toBe('42501');
    expect(
      await outcome(
        hospitalAdmin(),
        `INSERT INTO roles (code, label, is_system, base_role_id, hospital_id, updated_at)
         SELECT $1, 'x', false, r.id, $2, now() FROM roles r WHERE r.code = 'nurse'`,
        [customCodes[2], ids.hospitalA],
      ),
    ).toBe('ok');
  });

  it('keeps a hospital out of other hospitals’ roles, system roles and per-user overrides', async () => {
    expect(
      await outcome(
        hospitalAdmin(),
        `INSERT INTO roles (code, label, is_system, base_role_id, hospital_id, updated_at)
         SELECT $1, 'x', false, r.id, $2, now() FROM roles r WHERE r.code = 'reception'`,
        [customCodes[3], ids.hospitalB],
      ),
    ).toBe('42501');
    expect(await outcome(hospitalAdmin(), grant('doctor', 'logs.view'))).toBe('42501');
    expect(await rows(hospitalAdmin(), `DELETE FROM role_permissions WHERE role_id = (SELECT id FROM roles WHERE code = 'doctor')`)).toBe(0);
    expect(
      await outcome(
        hospitalAdmin(),
        `INSERT INTO user_permissions (user_id, permission_id) SELECT $1, p.id FROM permissions p WHERE p.code = 'records.view'`,
        [ids.receptionUser],
      ),
    ).toBe('42501');
  });

  it('never lets a non-admin system role hold a platform-only capability', async () => {
    for (const permission of ['roles.manage', 'settings.manageSystem', 'integrations.manage']) {
      expect(await outcome(platformAdmin(), grant('doctor', permission)), permission).toBe('42501');
      expect(await outcome(system(), grant('reception', permission)), permission).toBe('42501');
    }
  });

  it('mirrors the API ceiling exactly (authz-policy.ts)', async () => {
    const categories: RoleCategory[] = ['admin', 'doctor', 'nurse', 'reception', 'laboratory', 'pharmacy', 'patient'];
    for (const category of categories) {
      const db = (
        await owner.query<{ c: string[] }>('SELECT app_rls.permission_ceiling($1) AS c', [category])
      ).rows[0]!.c;
      expect([...db].sort(), category).toEqual([...ceilingFor(categoryOf(category, null))].sort());
    }
  });
});

describe('remaining Row-Level Security (D9)', () => {
  it('confines job dead letters and schedule leases to system scope', async () => {
    for (const table of ['job_dead_letters', 'job_schedule_leases']) {
      const where = table === 'job_dead_letters' ? 'job' : 'job_name';
      expect(await rows(system(), `SELECT 1 FROM ${table} WHERE ${where} = $1`, [`ghp.job.${tag}`]), table).toBe(1);
      for (const context of [platformAdmin, hospitalAdmin, doctorA]) {
        expect(await rows(context(), `SELECT 1 FROM ${table} WHERE ${where} = $1`, [`ghp.job.${tag}`]), table).toBe(0);
      }
      expect(await rows(null, `SELECT 1 FROM ${table} WHERE ${where} = $1`, [`ghp.job.${tag}`]), table).toBe(0);
    }
    expect(
      await outcome(
        hospitalAdmin(),
        `INSERT INTO job_dead_letters (job, trigger, attempts, error, correlation_id, failed_at) VALUES ('x', 'schedule', 1, 'E', 'c', now())`,
      ),
    ).toBe('42501');
  });

  it('confines platform integrations to platform and system scope', async () => {
    expect(await rows(platformAdmin(), 'SELECT 1 FROM platform_integrations WHERE id = $1', [ids.integration])).toBe(1);
    expect(await rows(hospitalAdmin(), 'SELECT 1 FROM platform_integrations WHERE id = $1', [ids.integration])).toBe(0);
    expect(await rows(hospitalAdmin(), `UPDATE platform_integrations SET connected = true WHERE id = $1`, [ids.integration])).toBe(0);
  });

  it('lets any verified context read platform settings, only the platform write them', async () => {
    expect(await rows(null, 'SELECT 1 FROM platform_settings')).toBe(0);
    expect(await rows(doctorA(), 'SELECT 1 FROM platform_settings')).toBeGreaterThan(0);
    expect(await rows(hospitalAdmin(), `UPDATE platform_settings SET value = value WHERE key = 'security'`)).toBe(0);
    expect(await rows(platformAdmin(), `UPDATE platform_settings SET value = value WHERE key = 'security'`)).toBe(1);
  });

  it('shows an admin profile to its owner and the platform only', async () => {
    expect(await rows(hospitalAdmin(), 'SELECT 1 FROM admin_profiles WHERE id = $1', [ids.adminProfile])).toBe(1);
    expect(await rows(grantedAdmin(), 'SELECT 1 FROM admin_profiles WHERE id = $1', [ids.adminProfile])).toBe(0);
    expect(await rows(platformAdmin(), 'SELECT 1 FROM admin_profiles WHERE id = $1', [ids.adminProfile])).toBe(1);
    expect(await rows(hospitalAdmin(), `UPDATE admin_profiles SET full_name = 'x' WHERE id = $1`, [ids.adminProfile])).toBe(0);
  });

  it('shows verification documents to the doctor they describe and the platform only', async () => {
    const own = { scope: 'self', userId: ids.doctorUserA };
    expect(await rows(own, 'SELECT 1 FROM doctor_verification_documents WHERE id = $1', [ids.verificationA])).toBe(1);
    expect(await rows(doctorB(), 'SELECT 1 FROM doctor_verification_documents WHERE id = $1', [ids.verificationA])).toBe(0);
    expect(await rows(hospitalAdmin(), 'SELECT 1 FROM doctor_verification_documents WHERE id = $1', [ids.verificationA])).toBe(0);
    expect(await rows(platformAdmin(), 'SELECT 1 FROM doctor_verification_documents WHERE id = $1', [ids.verificationA])).toBe(1);
    expect(
      await outcome(
        doctorB(),
        `INSERT INTO doctor_verification_documents (doctor_id, kind, file_id, updated_at) VALUES ($1, 'medical_license', $2, now())`,
        [ids.doctorA, ids.fileA],
      ),
    ).toBe('42501');
  });

  it('keeps the doctor directory readable, but writable only by its owner and the platform', async () => {
    expect(await rows(null, 'SELECT 1 FROM doctors WHERE id = $1', [ids.doctorA])).toBe(0);
    expect(await rows(reception(), 'SELECT 1 FROM doctors WHERE id = $1', [ids.doctorA])).toBe(1);
    // The schedule lock taken by booking / reassignment in any scope still locks the row.
    expect(await rows(reception(), 'SELECT id FROM doctors WHERE id = $1 FOR NO KEY UPDATE', [ids.doctorA])).toBe(1);
    expect(await outcome(reception(), `UPDATE doctors SET full_name = 'x' WHERE id = $1`, [ids.doctorA])).toBe('42501');
    expect(await outcome(doctorB(), `UPDATE doctors SET full_name = 'x' WHERE id = $1`, [ids.doctorA])).toBe('42501');
    expect(await outcome(doctorA(), `UPDATE doctors SET full_name = 'Own' WHERE id = $1`, [ids.doctorA])).toBe('ok');
    // …but cannot be re-pointed at another account, nor claim someone else's row.
    expect(await outcome(doctorA(), `UPDATE doctors SET user_id = $2 WHERE id = $1`, [ids.doctorA, ids.doctorUserB])).toBe('42501');
    expect(await outcome(doctorA(), `UPDATE doctors SET user_id = $2 WHERE id = $1`, [ids.doctorB, ids.doctorUserA])).toBe('42501');
    expect(await outcome(platformAdmin(), `UPDATE doctors SET full_name = 'x' WHERE id = $1`, [ids.doctorA])).toBe('ok');
    expect(await rows(hospitalAdmin(), 'DELETE FROM doctors WHERE id = $1', [ids.doctorB])).toBe(0);
  });

  it('never lets a doctor verify, un-suspend or decide for themselves (review G-M1)', async () => {
    const own = (): Context => ({ scope: 'self', userId: ids.doctorUserA });
    for (const context of [doctorA, own]) {
      for (const set of [
        `verification_status = 'verified'`,
        `verification_status = 'rejected'`,
        `verified_at = now()`,
        `verified_by = '${ids.adminPA}'`,
        `practice_status = 'suspended'`,
      ]) {
        expect(await outcome(context(), `UPDATE doctors SET ${set} WHERE id = $1`, [ids.doctorA]), set).toBe('42501');
      }
      // The own profile and the self-service re-verification still work.
      expect(await outcome(context(), `UPDATE doctors SET title = 'Own' WHERE id = $1`, [ids.doctorA])).toBe('ok');
      expect(
        await outcome(
          context(),
          `UPDATE doctors SET verification_status = 'pending', verified_at = NULL, license_number = license_number WHERE id = $1`,
          [ids.doctorA],
        ),
      ).toBe('ok');
      // Documents: no self-decision, no pre-decided filing; an undecided filing is fine.
      for (const set of [
        `decision = 'approved'`,
        `decided_by = '${ids.doctorUserA}'`,
        `decided_at = now()`,
        `reject_reason = 'x'`,
        'check_authentic = true',
        'check_current = true',
        'check_identity_match = true',
      ]) {
        expect(
          await outcome(context(), `UPDATE doctor_verification_documents SET ${set} WHERE id = $1`, [ids.verificationA]),
          set,
        ).toBe('42501');
      }
      expect(
        await outcome(
          context(),
          `INSERT INTO doctor_verification_documents (doctor_id, kind, file_id, decision, updated_at)
           VALUES ($1, 'medical_license', $2, 'approved', now())`,
          [ids.doctorA, ids.fileA],
        ),
      ).toBe('42501');
      expect(
        await outcome(
          context(),
          `INSERT INTO doctor_verification_documents (doctor_id, kind, file_id, updated_at) VALUES ($1, 'medical_license', $2, now())`,
          [ids.doctorA, ids.fileA],
        ),
      ).toBe('ok');
    }
    // The platform's verification path is unchanged.
    expect(
      await outcome(
        platformAdmin(),
        `UPDATE doctors SET verification_status = 'verified', verified_at = now(), verified_by = $2, practice_status = 'suspended' WHERE id = $1`,
        [ids.doctorA, ids.adminPA],
      ),
    ).toBe('ok');
    expect(
      await outcome(
        platformAdmin(),
        `UPDATE doctor_verification_documents SET decision = 'approved', decided_by = $2, decided_at = now(), check_authentic = true WHERE id = $1`,
        [ids.verificationA, ids.adminPA],
      ),
    ).toBe('ok');
    expect(await outcome(system(), `UPDATE doctors SET verification_status = 'verified' WHERE id = $1`, [ids.doctorA])).toBe('ok');
  });

  it('keeps the staff pool readable, writable only by the platform', async () => {
    expect(await rows(null, 'SELECT 1 FROM staff_members WHERE id = $1', [ids.staff])).toBe(0);
    expect(await rows(hospitalAdmin(), 'SELECT 1 FROM staff_members WHERE id = $1', [ids.staff])).toBe(1);
    expect(await rows(hospitalAdmin(), `UPDATE staff_members SET title = 'x' WHERE id = $1`, [ids.staff])).toBe(0);
    expect(await rows(platformAdmin(), `UPDATE staff_members SET title = 'x' WHERE id = $1`, [ids.staff])).toBe(1);
  });

  it('refuses a forged (unsigned) context on the new tables', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.scope', 'system', true)`);
      expect((await client.query('SELECT 1 FROM job_dead_letters')).rowCount).toBe(0);
      expect((await client.query('SELECT 1 FROM platform_integrations')).rowCount).toBe(0);
      expect((await client.query('SELECT 1 FROM doctors')).rowCount).toBe(0);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });
});

describe('catalog invariants (20261205192000) still hold', () => {
  it('no policy reads a setting, calls a getter per row, or calls a context-reading helper', async () => {
    const bad = await owner.query(`
      SELECT tablename || '.' || policyname AS p FROM pg_policies
       WHERE schemaname = 'public'
         AND ((coalesce(qual, '') || ' ' || coalesce(with_check, '')) ~ 'current_setting\\(''app\\.'
           OR (coalesce(qual, '') || ' ' || coalesce(with_check, ''))
              ~ '(?<!SELECT )app_rls\\.(scope|current_user_id|current_hospital_id|current_patient_id|registering_patient)\\(\\)')
      UNION ALL
      SELECT DISTINCT pol.tablename || '.' || pol.policyname || ' -> ' || p.proname
        FROM pg_policies pol
        JOIN pg_proc p ON p.pronamespace = 'app_rls'::regnamespace
         AND p.proname NOT IN ('scope', 'current_hospital_id', 'current_user_id', 'current_patient_id',
                               'registering_patient', 'context_ok')
         AND p.prosrc ~ 'app_rls\\.(scope|current_user_id|current_hospital_id|current_patient_id)\\(\\)|current_setting\\(''app\\.'
         AND (coalesce(pol.qual, '') || ' ' || coalesce(pol.with_check, '')) ~ ('app_rls\\.' || p.proname || '\\(')
       WHERE pol.schemaname = 'public'`);
    expect(bad.rows).toEqual([]);
  });

  it('every RLS table carries signed_tenant_context', async () => {
    const missing = await owner.query(`
      SELECT c.relname FROM pg_class c
       WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p') AND c.relrowsecurity
         AND NOT c.relispartition
         AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'signed_tenant_context')`);
    expect(missing.rows).toEqual([]);
  });
});
