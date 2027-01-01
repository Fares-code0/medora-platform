/**
 * Database privilege architecture (owner decision D-01; security audit
 * 2026-11-28 F-01, F-08, F-11; integrity audit WS4-H2).
 *
 * Every attack runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` — NOSUPERUSER, NOBYPASSRLS,
 * NOINHERIT, owning nothing — exactly as the application connects. The
 * signing key from `test/setup-env.ts` is installed the way an operator
 * installs it, so signing is ENFORCED here.
 *
 * Proves, as that role:
 *  - only a context the application signed sees or writes anything; a
 *    forged `system`, another hospital / patient / user, an unsigned,
 *    tampered, replayed-with-altered-fields, expired, unknown-key or
 *    malformed context, and a session-level `set_config`, see and write
 *    nothing;
 *  - the registration marker is covered by the signature (F-08);
 *  - no SET ROLE to a privileged role, no read of the key or the trail, no
 *    privileged / maintenance function, no CREATE on public, no audit
 *    partition outside the application's window (F-11);
 *  - no scope hard-deletes a clinical root or its history, while soft
 *    delete still works (H2);
 *  - key rotation: a second key verifies, a retired key never does, and
 *    both operations are in the privileged-operation trail;
 *  - every RLS table carries the signed-context policy, and the signature
 *    covers every context setting any policy or helper reads.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  contextSettingsOf,
  createContextSigner,
  TENANT_SETTINGS_SQL,
  tenantSettings,
  type TenantContext,
} from '../src/shared/database/tenant-context';

import { installContextKey, testContextKey } from './support/context-key';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = process.env['E2E_PRIVILEGE_ROLE'] ?? 'medora_privilege_e2e';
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
  doctorUserA: id(),
  doctorA: id(),
  employmentA: id(),
  visitType: id(),
  appointmentA: id(),
  recordA: id(),
  test: id(),
  labOrderA: id(),
  labResultA: id(),
};
const tag = ids.hospitalA.slice(0, 8);
const publicIdB = `PT-PRV${ids.patientB.slice(0, 8)}`;

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

/** Raw settings: what an attacker with SQL can set. */
interface Raw {
  readonly scope?: string | undefined;
  readonly hospitalId?: string | undefined;
  readonly userId?: string | undefined;
  readonly patientId?: string | undefined;
  readonly registering?: string | undefined;
  readonly sig?: string | undefined;
}

/** Runs `work` in a transaction as the runtime role after `setup` set the context. */
async function as<T>(setup: (client: PoolClient) => Promise<unknown>, work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await setup(client);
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

/** The application's own signed context. */
const signed = (context: TenantContext) => (client: PoolClient) =>
  client.query(TENANT_SETTINGS_SQL, tenantSettings(context, signer));

/** Arbitrary settings, as forged SQL would set them. */
const raw = (settings: Raw) => (client: PoolClient) =>
  client.query(TENANT_SETTINGS_SQL, [
    settings.scope ?? '',
    settings.hospitalId ?? '',
    settings.userId ?? '',
    settings.patientId ?? '',
    settings.registering ?? '',
    settings.sig ?? '',
  ]);

/** The signature the application would issue for `context`. */
const signatureOf = (context: TenantContext) =>
  tenantSettings(context, signer)[5] ?? '';

async function patients(setup: (client: PoolClient) => Promise<unknown>): Promise<string[]> {
  return as(setup, async (client) =>
    (
      await client.query<{ id: string }>('SELECT id FROM patients WHERE id = ANY($1::uuid[]) ORDER BY id', [
        [ids.patientA, ids.patientB],
      ])
    ).rows.map((row) => row.id),
  );
}

async function sqlState(setup: (client: PoolClient) => Promise<unknown>, sql: string, params: unknown[] = []): Promise<string> {
  try {
    await as(setup, (client) => client.query(sql, params));
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? 'error';
  }
}

async function rows(setup: (client: PoolClient) => Promise<unknown>, sql: string, params: unknown[] = []): Promise<number> {
  return as(setup, async (client) => (await client.query(sql, params)).rowCount ?? 0);
}

const hospitalA: TenantContext = { scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA };
const hospitalB: TenantContext = { scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserA };
const patientA: TenantContext = { scope: 'patient', userId: id(), patientId: ids.patientA };
const system: TenantContext = { scope: 'system' };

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
      `hsp_prv_${hospital.slice(0, 8)}`,
      `Privilege Hospital ${name} ${hospital.slice(0, 8)}`,
    ]);
  }
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Priv', 'Probe', 'Priv Probe', $3, '+1 555 000 0000', r.id, now(), now(), now()
       FROM roles r WHERE r.code = 'doctor'`,
    [ids.doctorUserA, `usr_prv_${tag}`, `doc.${tag}@db-privilege.e2e.test`],
  );
  for (const [patient, publicId, hmr, hospital] of [
    [ids.patientA, `PT-PRV${tag}`, ids.hmrA, ids.hospitalA],
    [ids.patientB, publicIdB, ids.hmrB, ids.hospitalB],
  ] as const) {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
       VALUES ($1, $2, $3, 'Privilege Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
      [patient, publicId, `MRN-${publicId}`],
    );
    await owner.query(
      `INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`,
      [hmr, patient, hospital],
    );
  }
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Priv Doctor', 'GP', $3, $4, '+1 555 000 0002', now())`,
    [ids.doctorA, ids.doctorUserA, `LIC-PRV-${tag}`, `doctor.${tag}@db-privilege.e2e.test`],
  );
  await owner.query(`INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())`, [
    ids.employmentA,
    ids.doctorA,
    ids.hospitalA,
  ]);
  await owner.query(`INSERT INTO visit_types (id, name, position, updated_at) VALUES ($1, $2, 901, now())`, [
    ids.visitType,
    `Priv visit ${tag}`,
  ]);
  await owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, visit_type_id, starts_at, reason,
                               hospital_id, hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, now() + interval '401 days', 'Priv reason', $6, $7, $8, now())`,
    [ids.appointmentA, `APT-PRV${tag}`, ids.patientA, ids.doctorA, ids.visitType, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO medical_records (id, public_id, patient_id, doctor_id, visit_date, visit_type, chief_complaint,
                                  history_of_present_illness, physical_examination, hospital_id,
                                  hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, now(), 'Consult', 'cc', 'hpi', 'pe', $5, $6, $7, now())`,
    [ids.recordA, `MR-PRV${tag}`, ids.patientA, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO lab_test_catalogue (id, name, code, category, specimen_type, container, updated_at)
     VALUES ($1, $2, $3, 'Hematology', 'Whole blood', 'EDTA', now())`,
    [ids.test, `Priv CBC ${tag}`, `PRV${tag}`],
  );
  await owner.query(
    `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                             hospital_medical_record_id, doctor_employment_id, updated_at)
     VALUES ($1, $2, $3, $4, $5, 'indication', $6, $7, $8, now())`,
    [ids.labOrderA, `LAB-PRV${tag}`, ids.patientA, ids.test, ids.doctorA, ids.hospitalA, ids.hmrA, ids.employmentA],
  );
  await owner.query(
    `INSERT INTO lab_results (id, lab_order_id, analyte, value_text, unit, ref_text, updated_at)
     VALUES ($1, $2, 'Hb', '13', 'g/dL', '12-16', now())`,
    [ids.labResultA, ids.labOrderA],
  );

  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 60_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  // The owner is exempt from the hard-delete guard (H2): fixture cleanup works.
  await owner.query('DELETE FROM lab_results WHERE lab_order_id = $1', [ids.labOrderA]);
  await owner.query('DELETE FROM lab_orders WHERE id = $1', [ids.labOrderA]);
  await owner.query('DELETE FROM lab_test_catalogue WHERE id = $1', [ids.test]);
  await owner.query('DELETE FROM medical_records WHERE id = $1', [ids.recordA]);
  await owner.query('DELETE FROM appointment_events WHERE appointment_id = $1', [ids.appointmentA]);
  await owner.query('DELETE FROM appointments WHERE id = $1', [ids.appointmentA]);
  await owner.query('DELETE FROM visit_types WHERE id = $1', [ids.visitType]);
  await owner.query('DELETE FROM doctor_employments WHERE id = $1', [ids.employmentA]);
  await owner.query('DELETE FROM doctors WHERE id = $1', [ids.doctorA]);
  await owner.query('DELETE FROM hospital_medical_records WHERE id = ANY($1::uuid[])', [[ids.hmrA, ids.hmrB]]);
  await owner.query('DELETE FROM patients WHERE id = ANY($1::uuid[])', [[ids.patientA, ids.patientB]]);
  await owner.query('DELETE FROM users WHERE id = $1', [ids.doctorUserA]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[ids.hospitalA, ids.hospitalB]]);
  await withRoleProvisioningLock(owner, async () => {
    await dropTestRole(owner, ROLE);
  });
  await owner.end();
});

describe('the runtime role is restricted', () => {
  it('is not a superuser, does not bypass RLS, inherits nothing and is a member of no role', async () => {
    const facts = await owner.query<{ s: boolean; b: boolean; i: boolean; m: number }>(
      `SELECT rolsuper AS s, rolbypassrls AS b, rolinherit AS i,
              (SELECT count(*)::int FROM pg_auth_members WHERE member = r.oid) AS m
         FROM pg_roles r WHERE rolname = $1`,
      [ROLE],
    );
    expect(facts.rows[0]).toEqual({ s: false, b: false, i: false, m: 0 });
  });
});

describe('signed tenant context (D-01, F-01)', () => {
  it('is enforced: a key is installed', async () => {
    expect(await as(raw({}), async (c) => (await c.query<{ e: boolean }>('SELECT app_rls.context_signing_enforced() AS e')).rows[0])).toEqual({
      e: true,
    });
  });

  it('admits the contexts the application signs', async () => {
    expect(await patients(signed(hospitalA))).toEqual([ids.patientA]);
    expect(await patients(signed(hospitalB))).toEqual([ids.patientB]);
    expect(await patients(signed(patientA))).toEqual([ids.patientA]);
    expect(await patients(signed(system))).toEqual([ids.patientA, ids.patientB].sort());
    expect(await as(signed({ scope: 'self', userId: id() }), async (c) => (await c.query<{ ok: boolean }>('SELECT app_rls.context_ok() AS ok')).rows[0])).toEqual({ ok: true });
  });

  it('refuses a forged system scope, and any hospital / patient / user claimed without a signature', async () => {
    expect(await patients(raw({ scope: 'system' }))).toEqual([]);
    expect(await patients(raw({ scope: 'hospital', hospitalId: ids.hospitalB }))).toEqual([]);
    expect(await patients(raw({ scope: 'patient', patientId: ids.patientB }))).toEqual([]);
    // Writes too: an UPDATE affects nothing, an INSERT is refused.
    expect(await rows(raw({ scope: 'system' }), "UPDATE lab_results SET value_text = 'forged' WHERE id = $1", [ids.labResultA])).toBe(0);
    expect(
      await sqlState(
        raw({ scope: 'system' }),
        `INSERT INTO lab_results (lab_order_id, analyte, value_text, unit, ref_text, updated_at) VALUES ($1, 'K', '9', 'x', 'y', now())`,
        [ids.labOrderA],
      ),
    ).toBe('42501');
  });

  it('refuses a signed context tampered with after it was set', async () => {
    const tampered = async (client: PoolClient) => {
      await signed(hospitalA)(client);
      await client.query("SELECT set_config('app.hospital_id', $1, true)", [ids.hospitalB]);
    };
    expect(await patients(tampered)).toEqual([]);
    const escalated = async (client: PoolClient) => {
      await signed(hospitalA)(client);
      await client.query("SELECT set_config('app.scope', 'system', true)");
    };
    expect(await patients(escalated)).toEqual([]);
  });

  it('refuses a replayed signature with altered fields', async () => {
    const sig = signatureOf(hospitalA);
    expect(await patients(raw({ scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA, sig }))).toEqual([ids.patientA]);
    expect(await patients(raw({ scope: 'hospital', hospitalId: ids.hospitalB, userId: ids.doctorUserA, sig }))).toEqual([]);
    expect(await patients(raw({ scope: 'system', hospitalId: ids.hospitalA, userId: ids.doctorUserA, sig }))).toEqual([]);
    expect(await patients(raw({ scope: 'hospital', hospitalId: ids.hospitalA, userId: id(), sig }))).toEqual([]);
    const patientSig = signatureOf(patientA);
    expect(await patients(raw({ scope: 'patient', userId: patientA.userId, patientId: ids.patientB, sig: patientSig }))).toEqual([]);
  });

  it('refuses an expired, an over-long, an unknown-key and a malformed signature', async () => {
    const now = Math.floor(Date.now() / 1000);
    const settings = contextSettingsOf(hospitalA);
    const base = { scope: 'hospital', hospitalId: ids.hospitalA, userId: ids.doctorUserA };
    expect(await patients(raw({ ...base, sig: signer.sign(settings, now - 5) }))).toEqual([]);
    expect(await patients(raw({ ...base, sig: signer.sign(settings, now + 7200) }))).toEqual([]);
    const stranger = createContextSigner(randomBytes(32));
    expect(await patients(raw({ ...base, sig: stranger.sign(settings, now + 60) }))).toEqual([]);
    for (const sig of ['', 'x', 'v1..1.ab', `v2.${signer.keyId}.${String(now + 60)}.${'0'.repeat(64)}`, `v1.${signer.keyId}.${String(now + 60)}.${'0'.repeat(64)}`]) {
      expect(await patients(raw({ ...base, sig })), sig).toEqual([]);
    }
  });

  it('refuses a session-level context as well', async () => {
    const client = await pool.connect();
    try {
      await client.query("SELECT set_config('app.scope', 'system', false), set_config('app.ctx_sig', 'v1.x.1.y', false)");
      const seen = await client.query('SELECT count(*)::int AS n FROM patients WHERE id = ANY($1::uuid[])', [[ids.patientA, ids.patientB]]);
      expect(seen.rows[0]).toEqual({ n: 0 });
    } finally {
      await client.query('RESET ALL');
      client.release();
    }
  });

  it('covers the registration marker (F-08)', async () => {
    // Hospital A naming hospital B's patient with an unsigned marker: refused outright.
    const unsignedMarker = async (client: PoolClient) => {
      await signed(hospitalA)(client);
      await client.query("SELECT set_config('app.registering_patient', $1, true)", [publicIdB]);
    };
    expect(await patients(unsignedMarker)).toEqual([]);
    // The application's re-signed marker (what the adapter sends) admits that one row.
    const signedMarker = async (client: PoolClient) => {
      await signed(hospitalA)(client);
      const sig = signer.sign(contextSettingsOf(hospitalA, publicIdB), Math.floor(Date.now() / 1000) + 60);
      await client.query("SELECT set_config('app.registering_patient', $1, true), set_config('app.ctx_sig', $2, true)", [
        publicIdB,
        sig,
      ]);
    };
    expect(await patients(signedMarker)).toEqual([ids.patientA, ids.patientB].sort());
  });
});

/**
 * Every SECURITY DEFINER function the runtime role may execute (#111), and
 * nothing else. Each one runs with the owner's rights, so an addition here
 * needs the same review as a new grant.
 */
const RUNTIME_DEFINER_FUNCTIONS: readonly string[] = [
  // provision-runtime-role.sql grants these one by one.
  'audit_partition_drop_days()',
  'audit_retention_hold_active()',
  'create_audit_events_partition(date)',
  'place_legal_hold(text,text,uuid,uuid,text)',
  'place_platform_legal_hold(text,text,uuid,text)',
  'release_legal_hold(uuid,text)',
  'retention_assert_action_permitted(text,uuid,uuid,uuid)',
  'retention_dry_run(text,text,timestamp with time zone)',
  'retention_dry_run_rows(text,timestamp with time zone)',
  'retention_is_platform_admin(uuid)',
  // ... and app_rls, the context helpers, as a whole.
  'app_rls.audit_actor_role(uuid)',
  'app_rls.audit_attribution_allowed(uuid)',
  'app_rls.audit_attribution_allowed_v2(uuid)',
  'app_rls.audit_attribution_allowed_v2_ctx(text,uuid,uuid,uuid,uuid)',
  'app_rls.audit_session_of(uuid,uuid)',
  'app_rls.break_glass_requester_standing(uuid)',
  // Conversations between a patient and their care team (#203). They read
  // assignments, employments and accounts that neither party may read itself.
  'app_rls.care_thread_admits(uuid,uuid)', // trigger: who may be added to such a thread
  'app_rls.care_thread_open(uuid)', // policy: may a message still be added
  'app_rls.consume_patient_link_code(uuid,timestamp with time zone)',
  'app_rls.context_ok()',
  'app_rls.context_signing_enforced()',
  'app_rls.controlled_access_actor_ctx(text,uuid,uuid)',
  'app_rls.conversation_has_no_participants(uuid)',
  'app_rls.current_staff_of_hospital_ctx(uuid,uuid)',
  'app_rls.custom_role_base_violation(uuid)',
  'app_rls.file_denied_to_patient(uuid,text)',
  'app_rls.file_denied_to_patient_ctx(text,uuid,uuid,text)',
  'app_rls.file_in_my_conversation(uuid)',
  'app_rls.file_in_my_conversation_ctx(text,uuid,uuid,uuid,uuid)',
  'app_rls.file_of_current_patient(uuid)',
  'app_rls.has_content_grant(uuid)',
  'app_rls.has_content_grant_ctx(uuid,uuid)',
  'app_rls.has_controlled_access(uuid,uuid)',
  'app_rls.has_controlled_access_ctx(uuid,uuid,uuid)',
  'app_rls.has_controlled_category_access_ctx(uuid,uuid,uuid,text)',
  'app_rls.holds_permission_ctx(uuid,uuid,text)',
  'app_rls.hospital_timezone(uuid)',
  'app_rls.identity_custom_role_of_current_hospital(uuid)',
  'app_rls.identity_custom_role_of_current_hospital_ctx(text,uuid,uuid)',
  'app_rls.identity_staff_of_hospital(uuid,uuid)',
  'app_rls.identity_user_manageable(uuid)',
  'app_rls.identity_user_manageable_ctx(text,uuid,uuid,uuid)',
  'app_rls.identity_user_visible(uuid)',
  'app_rls.identity_user_visible_ctx(text,uuid,uuid,uuid,uuid)',
  'app_rls.is_active_hospital_admin(uuid,uuid)',
  'app_rls.is_care_thread(uuid)', // policies and column guards (#203): do the rules of such a thread apply
  'app_rls.is_conversation_participant(uuid)',
  'app_rls.is_conversation_participant_ctx(uuid,uuid)',
  'app_rls.is_iana_timezone(text)',
  'app_rls.is_notification_recipient(uuid)',
  'app_rls.is_notification_recipient_ctx(uuid,uuid)',
  'app_rls.lab_actor_ctx(text,uuid)', // policies: may this account's staff category handle lab orders (#236)
  'app_rls.lock_patient_link_code(text)',
  'app_rls.may_open_care_thread(uuid,uuid)', // trigger: may the caller start such a thread
  'app_rls.message_conversation_participant(uuid)',
  'app_rls.message_in_care_thread(uuid)', // policy (#203): platform administration sees no flag of such a thread
  // Files sent in a conversation and conversations between colleagues (OD-12):
  // they read messages and participants that a former colleague may not read.
  'app_rls.message_file_open_ctx(text,uuid,uuid,uuid,uuid)',
  'app_rls.message_file_sent(uuid)',
  'app_rls.my_badge_counts(uuid)', // the caller's own two unread counts (#576); the argument is only compared with the signed account
  'app_rls.my_threads_ctx(text,uuid,uuid,uuid)', // policies: the account's own conversations that it may open here
  'app_rls.non_clinical_actor_ctx(text,uuid)',
  'app_rls.notification_exists(uuid)',
  'app_rls.own_appointment_has_cancel_event(uuid)',
  'app_rls.own_appointment_has_cancel_event_ctx(uuid,uuid)',
  'app_rls.own_doctor_ctx(uuid,uuid)',
  'app_rls.owner_actor_ctx(text,uuid,uuid,uuid,text)',
  'app_rls.platform_admin_ctx(uuid)',
  'app_rls.platform_operator_ctx(text,uuid)',
  'app_rls.readable_threads_ctx(text,uuid,uuid,uuid,uuid[])', // policies (#203): which of these threads may the account read in this context
  'app_rls.release_push_token(text)',
  'app_rls.role_grant_violation(uuid,uuid)',
  'app_rls.scheduled_report_owner(uuid)',
  'app_rls.staff_thread_here_ctx(text,uuid,uuid,uuid)', // policy: is this a conversation of a hospital where the account works now
  'app_rls.user_holds_permission(uuid,text)',
];

/** SECURITY DEFINER functions of every application schema; an extension's own are not ours. */
const APPLICATION_DEFINERS = `
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE p.prosecdef AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'
   AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid
                      AND d.refclassid = 'pg_extension'::regclass AND d.deptype = 'e')`;

describe('privileged capabilities are out of the runtime role\'s reach (D-01, F-11)', () => {
  it('cannot SET ROLE to the owner, the maintenance group or a superuser', async () => {
    const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
    for (const target of [ownerRole, 'medora_audit_maintenance', 'postgres']) {
      const exists = await owner.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [target]);
      if (exists.rowCount === 0) continue;
      expect(await sqlState(raw({}), `SET ROLE "${target}"`), target).toBe('42501');
    }
  });

  it('cannot read the key or the trail, nor call the key functions', async () => {
    for (const sql of [
      'SELECT * FROM app_rls_private.context_key',
      'SELECT * FROM app_rls_private.privileged_operations',
      "SELECT app_rls_private.install_context_key('\\x00'::bytea)",
      "SELECT app_rls_private.retire_context_key('0000000000000000')",
      'SELECT app_rls_private.ensure_signed_context_policies()',
      "SELECT app_rls_private.record_privileged_operation('forged.op')",
    ]) {
      expect(await sqlState(signed(system), sql), sql).toBe('42501');
    }
  });

  it('executes exactly the intended SECURITY DEFINER functions, none of them maintenance', async () => {
    const executable = await owner.query<{ f: string }>(
      `SELECT p.oid::regprocedure::text AS f ${APPLICATION_DEFINERS} AND has_function_privilege($1, p.oid, 'EXECUTE')`,
      [ROLE],
    );
    const names = executable.rows.map((row) => row.f);
    for (const forbidden of [
      'drop_audit_events_partition(text)',
      'audit_events_secure_partition(regclass)',
      'audit_events_secure_all_partitions()',
      'platform_admin_count()',
      'assert_platform_admin_survives()',
      'prevent_tenant_scope_reassignment()',
    ]) {
      expect(names).not.toContain(forbidden);
    }
    expect(names.filter((name) => name.startsWith('app_rls_private.'))).toEqual([]);
    expect([...names].sort()).toEqual([...RUNTIME_DEFINER_FUNCTIONS].sort());
    // Every definer function pins search_path.
    const unpinned = await owner.query<{ f: string }>(
      `SELECT p.oid::regprocedure::text AS f FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND NOT EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) c WHERE c LIKE 'search_path=%')`,
    );
    expect(unpinned.rows).toEqual([]);
    // PUBLIC executes no app_rls function.
    const publicExec = await owner.query<{ f: string }>(
      `SELECT p.oid::regprocedure::text AS f FROM pg_proc p
        CROSS JOIN LATERAL aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
        WHERE p.pronamespace IN ('app_rls'::regnamespace, 'app_rls_private'::regnamespace)
          AND a.grantee = 0 AND a.privilege_type = 'EXECUTE'`,
    );
    expect(publicExec.rows).toEqual([]);
  });

  it('leaves every SECURITY DEFINER function with the migration owner, and none to PUBLIC (#111)', async () => {
    const migrationOwner = (
      await owner.query<{ r: string }>(
        "SELECT pg_get_userbyid(relowner) AS r FROM pg_class WHERE oid = 'public._prisma_migrations'::regclass",
      )
    ).rows[0]?.r;
    const definers = await owner.query<{ f: string; owner: string; public: boolean }>(
      `SELECT p.oid::regprocedure::text AS f, pg_get_userbyid(p.proowner) AS owner,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                       WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public
         ${APPLICATION_DEFINERS} ORDER BY 1`,
    );
    expect(migrationOwner).toBeDefined();
    expect(migrationOwner).not.toBe(ROLE);
    // The catalogue query really sees them: the reviewed list is a part of it.
    expect(definers.rows.map((row) => row.f)).toEqual(expect.arrayContaining([...RUNTIME_DEFINER_FUNCTIONS]));
    expect(definers.rows.filter((row) => row.owner !== migrationOwner)).toEqual([]);
    expect(definers.rows.filter((row) => row.public)).toEqual([]);
  });

  it('cannot create in public, and PUBLIC holds no CREATE there', async () => {
    expect(await sqlState(raw({}), 'CREATE TABLE public.wsa_probe (x int)')).toBe('42501');
    const acl = await owner.query<{ c: boolean }>("SELECT has_schema_privilege('public', 'public', 'CREATE') AS c");
    expect(acl.rows[0]).toEqual({ c: false });
  });

  it('creates audit months only inside the application\'s window (F-11)', async () => {
    expect(await sqlState(signed(system), "SELECT create_audit_events_partition(DATE '2099-01-01')")).toBe('22023');
    expect(await sqlState(signed(system), "SELECT create_audit_events_partition(DATE '1990-01-01')")).toBe('22023');
    expect(
      await sqlState(signed(system), "SELECT create_audit_events_partition((date_trunc('month', now()) + interval '1 month')::date)"),
    ).toBe('ok');
  });
});

describe('clinical roots and their history are never hard-deleted (H2)', () => {
  const targets: readonly (readonly [string, string])[] = [
    ['medical_records', ids.recordA],
    ['appointments', ids.appointmentA],
    ['lab_orders', ids.labOrderA],
    ['lab_results', ids.labResultA],
    ['hospital_medical_records', ids.hmrA],
    ['patients', ids.patientA],
  ];

  it.each([
    ['hospital (own hospital)', hospitalA],
    ['patient (own record)', patientA],
    ['system', system],
  ] as const)('refuses a DELETE under %s scope', async (_label, context) => {
    for (const [table, rowId] of targets) {
      expect(await rows(signed(context), `DELETE FROM ${table} WHERE id = $1`, [rowId]), table).toBe(0);
      const still = await owner.query(`SELECT 1 FROM ${table} WHERE id = $1`, [rowId]);
      expect(still.rowCount, table).toBe(1);
    }
  });

  it('carries the guard on every root and history table', async () => {
    const guarded = await owner.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE p.polname = c.relname || '_no_hard_delete' AND NOT p.polpermissive AND p.polcmd = 'd'
          AND pg_get_expr(p.polqual, p.polrelid) = 'false' ORDER BY 1`,
    );
    expect(guarded.rows.map((row) => row.t)).toEqual(
      [
        'appointment_events', 'appointments', 'hospital_medical_records', 'lab_orders', 'lab_results',
        'lab_timeline_events', 'medical_records', 'patients', 'prescription_history_entries', 'prescription_timeline_events',
        'prescriptions', 'record_timeline_events', 'record_versions',
        // #278 (20261213100000): replaced diagnoses and plan lines are soft-deleted, never removed.
        'record_diagnoses', 'record_treatment_plan_items',
        // 20261231110400: clinical rows that the application only retires.
        'hospital_medical_record_conditions', 'lab_attachments', 'patient_allergies', 'patient_clinical_alerts',
        'patient_documents', 'patient_medical_history', 'patient_medications', 'patient_notes', 'patient_studies',
        'patient_vital_signs', 'prescription_notes', 'record_allergies', 'record_attachments', 'record_medications',
        'record_notes',
      ].sort(),
    );
  });

  it('lets nobody change an entry of the history', async () => {
    const guarded = await owner.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid
        WHERE p.polname = c.relname || '_no_update' AND NOT p.polpermissive AND p.polcmd = 'w' AND p.polroles = '{0}'
          AND pg_get_expr(p.polqual, p.polrelid) = 'false' ORDER BY 1`,
    );
    expect(guarded.rows.map((row) => row.t)).toEqual([
      'appointment_events', 'lab_timeline_events', 'prescription_history_entries', 'prescription_timeline_events',
      'record_timeline_events', 'record_versions',
    ]);
  });

  it('still soft-deletes', async () => {
    expect(await rows(signed(hospitalA), 'UPDATE medical_records SET deleted_at = now() WHERE id = $1', [ids.recordA])).toBe(1);
    await owner.query('UPDATE medical_records SET deleted_at = NULL WHERE id = $1', [ids.recordA]);
  });
});

describe('key rotation (D-01)', () => {
  it('verifies a second key, never a retired one, and records both operations', async () => {
    const next = randomBytes(32);
    const nextSigner = createContextSigner(next);
    const withNext = (client: PoolClient) =>
      client.query(TENANT_SETTINGS_SQL, tenantSettings(hospitalA, nextSigner));

    expect(await patients(withNext)).toEqual([]);
    const installed = await owner.query<{ k: string }>('SELECT app_rls_private.install_context_key($1) AS k', [next]);
    expect(installed.rows[0]?.k).toBe(nextSigner.keyId);
    expect(await patients(withNext)).toEqual([ids.patientA]);
    expect(await patients(signed(hospitalA))).toEqual([ids.patientA]); // the old key still verifies

    await owner.query('SELECT app_rls_private.retire_context_key($1)', [nextSigner.keyId]);
    expect(await patients(withNext)).toEqual([]);
    await expect(owner.query('SELECT app_rls_private.install_context_key($1)', [next])).rejects.toMatchObject({ code: '22023' });

    const trail = await owner.query<{ operation: string }>(
      `SELECT operation FROM app_rls_private.privileged_operations WHERE detail ->> 'key_id' = $1 ORDER BY id`,
      [nextSigner.keyId],
    );
    expect(trail.rows.map((row) => row.operation)).toEqual(['context_key.install', 'context_key.retire']);
    await expect(owner.query('DELETE FROM app_rls_private.privileged_operations')).rejects.toMatchObject({ code: '42501' });
  });

  it('records role provisioning in the trail', async () => {
    const trail = await owner.query(
      `SELECT 1 FROM app_rls_private.privileged_operations WHERE operation = 'role.provision.runtime' AND detail ->> 'role' = $1`,
      [ROLE],
    );
    expect(trail.rowCount).toBeGreaterThan(0);
  });
});

describe('coverage (D-01)', () => {
  it('puts the signed-context policy on every RLS table', async () => {
    const missing = await owner.query<{ t: string }>(
      `SELECT c.relname AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity AND NOT c.relispartition
          AND NOT EXISTS (SELECT 1 FROM pg_policy p WHERE p.polrelid = c.oid AND p.polname = 'signed_tenant_context'
                            AND NOT p.polpermissive AND p.polcmd = '*'
                            AND pg_get_expr(p.polqual, p.polrelid) = $1
                            AND pg_get_expr(p.polwithcheck, p.polrelid) = $1)
        ORDER BY 1`,
      ['(( SELECT NULLIF(app_rls.context_ok(), false) AS "nullif") IS NOT NULL)'],
    );
    expect(missing.rows).toEqual([]);
  });

  it('signs every context setting a policy or helper reads', async () => {
    const SIGNED = ['app.hospital_id', 'app.patient_id', 'app.registering_patient', 'app.scope', 'app.user_id'];
    const read = await owner.query<{ s: string }>(
      `SELECT DISTINCT m[1] AS s FROM (
         SELECT pg_get_expr(polqual, polrelid) || ' ' || coalesce(pg_get_expr(polwithcheck, polrelid), '') AS src FROM pg_policy
         UNION ALL
         SELECT prosrc FROM pg_proc WHERE pronamespace IN ('app_rls'::regnamespace, 'public'::regnamespace)
       ) x CROSS JOIN LATERAL regexp_matches(x.src, '''(app\\.[a-z_]+)''', 'g') m`,
    );
    const names = read.rows.map((row) => row.s).filter((name) => name !== 'app.ctx_sig');
    expect(names.filter((name) => !SIGNED.includes(name))).toEqual([]);
    // setting_uuid() reads by name: its callers pass only signed names.
    const dynamic = await owner.query<{ s: string }>(
      `SELECT DISTINCT m[1] AS s FROM pg_proc CROSS JOIN LATERAL regexp_matches(prosrc, 'setting_uuid\\(''([a-z_.]+)''', 'g') m
        WHERE pronamespace = 'app_rls'::regnamespace`,
    );
    expect(dynamic.rows.map((row) => row.s).filter((name) => !SIGNED.includes(name))).toEqual([]);
  });
});
