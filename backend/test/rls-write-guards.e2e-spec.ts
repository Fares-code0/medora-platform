/**
 * RLS write guards (migration 20261205100000_rls_write_guards; database
 * security audit 2026-11-28 F-03, F-04, F-05, patient-app audit P-1).
 *
 * Every assertion runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS, owns
 * nothing) with transaction-local context, exactly as the application runs.
 * Fixture rows are written by the owner, which RLS exempts by design.
 *
 * It proves behaviour, not policy text:
 *  - read-only controlled access (an ACTIVE exceptional grant) can read a
 *    child clinical row of another hospital but never write it;
 *  - the patient's own hospital still writes as before;
 *  - patient scope reads none of the internal clinical record and writes
 *    none of its status / identity rows, while keeping what the patient app
 *    uses (own patient row, appointments incl. cancellation, lab order status);
 *  - communication-content access cannot be self-approved.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bypassReasons, ROLE_FACTS_SQL, type RoleFacts } from '../src/shared/database/runtime-role.check';

import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import { contextStatement } from './support/context-key';
import type { TenantScope } from '../src/shared/database/tenant-context';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_runtime_guards_e2e';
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
  patientUserA: id(),
  adminX: id(),
  adminY: id(),
  doctorA: id(),
  employmentA: id(),
  visitType: id(),
  test: id(),
  provider: id(),
  appointmentA: id(),
  recordA: id(),
  recordNoteA: id(),
  patientNoteA: id(),
  labOrderA: id(),
  labResultA: id(),
  insuranceA: id(),
  conversation: id(),
  grant: id(),
};
const tag = ids.hospitalA.slice(0, 8);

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
    const signed = contextStatement({
      scope: (context.scope ?? '') as TenantScope,
      hospitalId: context.hospitalId,
      userId: context.userId,
      patientId: context.patientId,
    });
    await client.query(signed.text, signed.values);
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

async function count(context: Context, sql: string, params: unknown[]): Promise<number> {
  return as(context, async (client) => (await client.query(sql, params)).rowCount ?? 0);
}

async function seedUser(userId: string, local: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Guard', 'Probe', 'Guard Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [userId, `usr_grd_${local}_${userId.slice(0, 8)}`, `${local}.${userId.slice(0, 8)}@rls-guards.e2e.test`, role],
  );
}

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();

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
      `hsp_grd_${hospital.slice(0, 8)}`,
      `Guard Hospital ${name} ${hospital.slice(0, 8)}`,
    ]);
  }
  await seedUser(ids.doctorUserA, 'doca', 'doctor');
  await seedUser(ids.doctorUserB, 'docb', 'doctor');
  await seedUser(ids.adminX, 'adminx', 'admin');
  await seedUser(ids.adminY, 'adminy', 'admin');
  await seedUser(ids.patientUserA, 'pata', 'patient');

  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
     VALUES ($1, $2, $3, 'Guard Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
    [ids.patientA, `PT-GRD${tag}`, `MRN-GRD-${tag}`],
  );
  await owner.query(
    `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
    [ids.hmrA, ids.patientA, ids.hospitalA],
  );
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Guard Doctor', 'GP', $3, $4, '+1 555 000 0002', now())`,
    [ids.doctorA, ids.doctorUserA, `LIC-GRD-${tag}`, `doctor.${tag}@rls-guards.e2e.test`],
  );
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    ids.employmentA,
    ids.doctorA,
    ids.hospitalA,
  ]);
  await owner.query(`INSERT INTO visit_types (id, name, position, updated_at) VALUES ($1, $2, 900, now())`, [
    ids.visitType,
    `Guard visit ${tag}`,
  ]);
  await owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason,
                               hospital_id, hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '400 days', 'Guard reason', $6, $7, $8, now())`,
    [ids.appointmentA, `APT-GRD${tag}`, ids.patientA, ids.doctorA, ids.visitType, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, hospital_id,
                                  hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, now(), 'Consult', 'cc', 'hpi', 'pe', $5, $6, $7, now())`,
    [ids.recordA, `MR-GRD${tag}`, ids.patientA, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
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
    `INSERT INTO lab_test_catalogue (id, name, code, category, specimen_type, container, updated_at)
     VALUES ($1, $2, $3, 'Hematology', 'Whole blood', 'EDTA', now())`,
    [ids.test, `Guard CBC ${tag}`, `GRD${tag}`],
  );
  await owner.query(
    `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                             hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'indication', $6, $7, $8, now())`,
    [ids.labOrderA, `LAB-GRD${tag}`, ids.patientA, ids.test, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO lab_results (id, lab_order_id, analyte, value_text, unit, ref_text, updated_at)
     VALUES ($1, $2, 'Hb', '13', 'g/dL', '12-16', now())`,
    [ids.labResultA, ids.labOrderA],
  );
  await owner.query(`INSERT INTO insurance_providers (id, name, updated_at) VALUES ($1, $2, now())`, [
    ids.provider,
    `Guard Insurer ${tag}`,
  ]);
  await owner.query(
    `INSERT INTO patient_insurance (id, patient_id, provider_id, policy_number, updated_at) VALUES ($1, $2, $3, 'POL-GRD', now())`,
    [ids.insuranceA, ids.patientA, ids.provider],
  );
  await owner.query(
    `INSERT INTO conversations (id, patient_id, hospital_id, hospital_medical_record_id, updated_at) VALUES ($1, $2, $3, $4, now())`,
    [ids.conversation, ids.patientA, ids.hospitalA, ids.hmrA],
  );
  // Doctor B (hospital B) holds an ACTIVE, unexpired exceptional grant on patient A at hospital A.
  await owner.query(
    `INSERT INTO exceptional_access_grants
       (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories,
        reason, status, requires_approval, approver_user_id, reauthenticated_at, duration_minutes,
        starts_at, expires_at, updated_at)
     VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ARRAY['identity','records','labs'], 'Emergency transfer of care',
             'ACTIVE', true, $6, now(), 30, now() - interval '1 minute', now() + interval '29 minutes', now())`,
    [ids.grant, ids.doctorUserB, ids.hospitalA, ids.patientA, ids.hmrA, ids.doctorUserA],
  );

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM communication_access_requests WHERE conversation_id = $1', [ids.conversation]);
  await owner.query('DELETE FROM conversations WHERE id = $1', [ids.conversation]);
  await owner.query('DELETE FROM exceptional_access_grants WHERE id = $1', [ids.grant]);
  await owner.query('DELETE FROM lab_results WHERE lab_order_id = $1', [ids.labOrderA]);
  await owner.query('DELETE FROM lab_orders WHERE id = $1', [ids.labOrderA]);
  await owner.query('DELETE FROM lab_test_catalogue WHERE id = $1', [ids.test]);
  await owner.query('DELETE FROM record_notes WHERE record_id = $1', [ids.recordA]);
  await owner.query('DELETE FROM medical_records WHERE id = $1', [ids.recordA]);
  await owner.query('DELETE FROM patient_notes WHERE id = $1', [ids.patientNoteA]);
  await owner.query('DELETE FROM patient_insurance WHERE id = $1', [ids.insuranceA]);
  await owner.query('DELETE FROM insurance_providers WHERE id = $1', [ids.provider]);
  await owner.query('DELETE FROM appointment_events WHERE appointment_id = $1', [ids.appointmentA]);
  await owner.query('DELETE FROM appointments WHERE id = $1', [ids.appointmentA]);
  await owner.query('DELETE FROM visit_types WHERE id = $1', [ids.visitType]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [ids.employmentA]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [ids.doctorA]);
  await owner.query('DELETE FROM hospital_medical_records WHERE id = $1', [ids.hmrA]);
  await owner.query('DELETE FROM patients WHERE id = $1', [ids.patientA]);
  await owner.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [[ids.doctorUserA, ids.doctorUserB, ids.adminX, ids.adminY, ids.patientUserA]]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await withRoleProvisioningLock(owner, dropRuntimeRole);
  await owner.end();
});

/**
 * Drops the runtime role, raising every failure.
 *
 * The template's `ALTER DEFAULT PRIVILEGES` gives the role a privilege on
 * every table (and sequence) the owner creates in `public` while it exists,
 * and other spec files create and drop such tables in the shared database
 * (`db-legacy-import-dry-run`'s `lid_probe`). Two races followed, both
 * reproduced beside a loop of owner `CREATE TABLE` / `DROP TABLE` (issue #257):
 *
 * - a table created while `DROP OWNED BY` runs still read the old default
 *   privileges and commits a grant the statement's snapshot never saw, so
 *   `DROP ROLE` fails with 2BP01 ("cannot be dropped because some objects
 *   depend on it"). The default privileges are therefore revoked first, in a
 *   statement of their own: once it has committed, a new table grants the
 *   role nothing;
 * - a table dropped between `DROP OWNED BY`'s catalogue scan and its REVOKE
 *   fails the whole statement with XX000 `cache lookup failed for relation
 *   <oid>`, revoking nothing. That error used to be ignored, and `DROP ROLE`
 *   then failed on every grant still in place (2BP01). The statements are
 *   idempotent, so that one error is retried, a bounded number of times,
 *   as is a 2BP01 from a table created in the instant before the revoke
 *   committed; anything else is raised.
 */
async function dropRuntimeRole(): Promise<void> {
  const attempts = 5;
  for (let attempt = 1; ; attempt += 1) {
    try {
      // Absent only when provisioning failed before creating it; that failure is reported by beforeAll.
      const exists = await owner.query<{ e: boolean }>('SELECT to_regrole($1) IS NOT NULL AS e', [ROLE]);
      if (exists.rows[0]?.e !== true) return;
      await applyRoleStatement(
        owner,
        `ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA public REVOKE ALL ON TABLES FROM ${ROLE};
         ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${ROLE};`,
      );
      await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`);
      await owner.query(`DROP ROLE ${ROLE}`);
      return;
    } catch (error) {
      const { code, message } = error as { code?: string; message?: string };
      const droppedConcurrently = code === 'XX000' && /^cache lookup failed for relation /.test(message ?? '');
      // A table whose CREATE read the default privileges before the revoke committed, and that
      // committed after DROP OWNED BY's scan, still holds a grant: DROP OWNED BY again removes it.
      const grantedConcurrently = code === '2BP01';
      if (!(droppedConcurrently || grantedConcurrently) || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

describe('read-only controlled access never writes a child clinical row (F-03)', () => {
  const granted = () => ({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserB });
  const ownHospital = () => ({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA });

  it('reads the other hospital’s lab result and record note under the grant', async () => {
    expect(await count(granted(), 'SELECT 1 FROM lab_results WHERE id = $1', [ids.labResultA])).toBe(1);
    expect(await count(granted(), 'SELECT 1 FROM record_notes WHERE id = $1', [ids.recordNoteA])).toBe(1);
    expect(await count(granted(), 'SELECT 1 FROM patient_insurance WHERE id = $1', [ids.insuranceA])).toBe(1);
  });

  it('cannot update, delete or fabricate them', async () => {
    expect(await count(granted(), `UPDATE lab_results SET value_text = 'tampered' WHERE id = $1`, [ids.labResultA])).toBe(0);
    expect(await count(granted(), 'DELETE FROM lab_results WHERE id = $1', [ids.labResultA])).toBe(0);
    expect(await count(granted(), `UPDATE record_notes SET body = 'tampered' WHERE id = $1`, [ids.recordNoteA])).toBe(0);
    expect(await count(granted(), `UPDATE patient_insurance SET policy_number = 'tampered' WHERE id = $1`, [ids.insuranceA])).toBe(0);
    await expect(
      as(granted(), (client) =>
        client.query(
          `INSERT INTO lab_results (lab_order_id, analyte, value_text, unit, ref_text, updated_at)
           VALUES ($1, 'K', '9.9', 'mmol/L', '3.5-5', now())`,
          [ids.labOrderA],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
    const stored = await owner.query<{ v: string }>('SELECT value_text AS v FROM lab_results WHERE id = $1', [ids.labResultA]);
    expect(stored.rows[0]?.v).toBe('13');
  });

  it('leaves the owning hospital’s writes working', async () => {
    expect(await count(ownHospital(), `UPDATE lab_results SET updated_at = now() WHERE id = $1`, [ids.labResultA])).toBe(1);
    expect(await count(ownHospital(), `UPDATE record_notes SET updated_at = now() WHERE id = $1`, [ids.recordNoteA])).toBe(1);
    expect(await count(ownHospital(), `UPDATE patient_insurance SET updated_at = now() WHERE id = $1`, [ids.insuranceA])).toBe(1);
  });
});

describe('patient scope never reaches the internal clinical record (P-1, F-05)', () => {
  const patient = () => ({ scope: 'patient', patientId: ids.patientA, userId: ids.patientUserA });

  it.each([
    ['medical_records', 'id', () => ids.recordA],
    ['record_notes', 'id', () => ids.recordNoteA],
    ['patient_notes', 'id', () => ids.patientNoteA],
    ['lab_results', 'id', () => ids.labResultA],
  ])('reads none of its own %s', async (table, column, value) => {
    expect(await count(patient(), `SELECT 1 FROM ${table} WHERE ${column} = $1`, [value()])).toBe(0);
  });

  it('writes none of its clinical, status or identity rows', async () => {
    expect(await count(patient(), `UPDATE lab_results SET value_text = 'self-edited' WHERE id = $1`, [ids.labResultA])).toBe(0);
    expect(await count(patient(), `UPDATE medical_records SET chief_complaint = 'self-edited' WHERE id = $1`, [ids.recordA])).toBe(0);
    expect(await count(patient(), `UPDATE patients SET medical_notes = 'self-edited' WHERE id = $1`, [ids.patientA])).toBe(0);
    expect(await count(patient(), `UPDATE lab_orders SET clinical_indication = 'self-edited' WHERE id = $1`, [ids.labOrderA])).toBe(0);
    expect(await count(patient(), `UPDATE patient_insurance SET policy_number = 'self-edited' WHERE id = $1`, [ids.insuranceA])).toBe(0);
    expect(await count(patient(), 'DELETE FROM appointments WHERE id = $1', [ids.appointmentA])).toBe(0);
    await expect(
      as(patient(), (client) =>
        client.query(
          `INSERT INTO patient_notes (patient_id, author_id, title, body, hospital_id, hospital_medical_record_id, updated_at)
           VALUES ($1, $2, 't', 'b', $3, $4, now())`,
          [ids.patientA, ids.doctorUserA, ids.hospitalA, ids.hmrA],
        ),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('keeps what the patient app uses: its own patient row, lab order status, appointments and cancelling one (not the HMR)', async () => {
    expect(await count(patient(), 'SELECT 1 FROM patients WHERE id = $1', [ids.patientA])).toBe(1);
    expect(await count(patient(), 'SELECT status FROM lab_orders WHERE id = $1', [ids.labOrderA])).toBe(1);
    // #84 (pending owner confirmation): no patient-scope reader of hospital_medical_records exists, so it is denied.
    expect(await count(patient(), 'SELECT 1 FROM hospital_medical_records WHERE id = $1', [ids.hmrA])).toBe(0);
    expect(await count(patient(), 'SELECT 1 FROM appointments WHERE id = $1', [ids.appointmentA])).toBe(1);
    expect(
      await count(
        patient(),
        // As patient-booking cancel() writes it: the patient's own user as
        // `updated_by` (20261204140000 refuses an unattributed cancel).
        `UPDATE appointments SET status = 'cancelled', cancelled_reason = 'patient request', updated_by = $2 WHERE id = $1`,
        [ids.appointmentA, ids.patientUserA],
      ),
    ).toBe(1);
  });
});

describe('communication-content access is never self-approved (F-04)', () => {
  const platform = (userId: string) => ({ scope: 'platform', userId });
  const insert = (status: string, approvedBy: string | null) => (client: PoolClient) =>
    client.query(
      `INSERT INTO communication_access_requests
         (id, conversation_id, requested_by, justification_category, reason, status, approved_by,
          granted_at, expires_at, access_ref, updated_at)
       VALUES ($1, $2, $3, 'quality_audit', 'Guard probe', $4::varchar, $5::uuid,
               CASE WHEN $4::varchar = 'approved' THEN now() END, CASE WHEN $4::varchar = 'approved' THEN now() + interval '1 hour' END,
               $6, now())
       RETURNING id`,
      [id(), ids.conversation, ids.adminX, status, approvedBy, `CAR-GRD-${id().slice(0, 12)}`],
    );

  it('refuses a request inserted already approved', async () => {
    await expect(as(platform(ids.adminX), insert('approved', ids.adminY))).rejects.toThrow(/row-level security/);
  });

  it('lets only a different administrator approve, and the requester still terminate', async () => {
    const created = await as(platform(ids.adminX), insert('pending', null));
    const requestId = (created.rows[0] as { id: string }).id;
    const approve = (client: PoolClient, approver: string) =>
      client.query(
        `UPDATE communication_access_requests
            SET status = 'approved', approved_by = $2, granted_at = now(), expires_at = now() + interval '1 hour'
          WHERE id = $1`,
        [requestId, approver],
      );

    // The requester naming someone else as approver.
    await expect(as(platform(ids.adminX), (client) => approve(client, ids.adminY))).rejects.toThrow(/row-level security/);
    // A second administrator approving as themselves.
    expect((await as(platform(ids.adminY), (client) => approve(client, ids.adminY))).rowCount).toBe(1);
    expect(
      await count(platform(ids.adminX), `UPDATE communication_access_requests SET status = 'terminated' WHERE id = $1`, [
        requestId,
      ]),
    ).toBe(1);
  });
});

describe('the boot runtime-role check judges ownership by membership (F-07)', () => {
  it('passes the restricted runtime role', async () => {
    const [facts] = (await as({}, (client) => client.query<RoleFacts>(ROLE_FACTS_SQL))).rows;
    expect(facts).toBeDefined();
    expect(bypassReasons(facts as RoleFacts)).toEqual([]);
  });

  it('refuses a role that owns nothing by name but is a member of the owner role', async () => {
    const member = `medora_member_e2e_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const secret = `m_${randomUUID().replace(/-/g, '')}`;
    const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
    await owner.query(`CREATE ROLE ${member} LOGIN INHERIT NOSUPERUSER NOBYPASSRLS PASSWORD '${secret}'`);
    try {
      await owner.query(`GRANT ${ownerRole} TO ${member}`);
      const url = new URL(OWNER_URL);
      url.username = member;
      url.password = secret;
      url.searchParams.delete('schema');
      const client = new Client({ connectionString: url.toString() });
      await client.connect();
      try {
        const [facts] = (await client.query<RoleFacts>(ROLE_FACTS_SQL)).rows;
        // By name it owns nothing — the check this replaces looked only at that.
        const byName = await client.query<{ n: number }>(
          `SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tableowner = current_user`,
        );
        expect(byName.rows[0]?.n).toBe(0);
        expect(bypassReasons(facts as RoleFacts).length).toBeGreaterThan(0);
      } finally {
        await client.end();
      }
    } finally {
      await owner.query(`DROP ROLE IF EXISTS ${member}`);
    }
  });
});

describe('coverage', () => {
  it('guards writes on every child of a clinical parent and every identity child of patients', async () => {
    const rows = await owner.query<{ tablename: string; cmds: string[] }>(
      `SELECT tablename, array_agg(cmd::text ORDER BY cmd) AS cmds
         FROM pg_policies
        WHERE schemaname = 'public' AND permissive = 'RESTRICTIVE' AND policyname LIKE '%\\_guard\\_%'
        GROUP BY tablename`,
    );
    const guarded = new Map(rows.rows.map((r) => [r.tablename, r.cmds]));
    // The children: since 20261204130000 (#69, #85) each has a `<child>_read`
    // policy over its parent in place of the old `FOR ALL <child>_via_<parent>`.
    const children = await owner.query<{ tablename: string }>(
      `SELECT DISTINCT p.tablename FROM pg_policies p
        WHERE p.schemaname = 'public' AND p.cmd = 'SELECT' AND p.policyname = p.tablename || '_read'
          AND (p.qual ~ 'FROM (public\\.)?(medical_records|lab_orders|prescriptions|appointments|patients) p\\M')`,
    );
    expect(children.rows.length).toBeGreaterThanOrEqual(22);
    for (const { tablename } of children.rows) {
      expect(guarded.get(tablename), tablename).toEqual(expect.arrayContaining(['DELETE', 'INSERT', 'UPDATE']));
    }
  });
});
