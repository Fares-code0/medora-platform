/**
 * DR-03, OD-12 and ADR-065 (migrations 20261231100000_hospital_patient_isolation,
 * 20261231100100_staff_conversation_hospital,
 * 20261231100200_emergency_contact_hospital and
 * 20261231110000_badge_counts_signed): what the database itself lets
 * one hospital do to what belongs to another.
 *
 * Every probe is a statement sent straight to PostgreSQL as a real LOGIN role
 * provisioned from `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER,
 * NOBYPASSRLS, owns nothing), in a transaction that is rolled back, in a
 * throwaway database. The application's own checks are not involved: this is
 * what is left when they are wrong. `hospital-isolation.e2e-spec.ts` asks the
 * same over HTTP.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool, type PoolClient } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { badgeCountsUnderPolicies } from '../src/modules/notifications/repositories/notification.repository';
import type { TenantScope } from '../src/shared/database';
import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { contextStatement, installContextKey } from './support/context-key';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const ROLE = 'medora_rls_hiso_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const DENIED = '42501';

interface Context {
  readonly scope: TenantScope;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
  /** Changed after the signature was made. */
  readonly tamper?: Readonly<Record<string, string>>;
}

let isolated: IsolatedDatabase | undefined;
let owner: Client;
let pool: Pool;

const names = [
  'A', 'B', 'patient', 'patientUser', 'recordA', 'recordB', 'conditionA', 'conditionB', 'contactA', 'contactB', 'contactOld',
  'stays', 'colleague', 'leaver', 'atB', 'platformUser',
  'noticeA', 'noticeB', 'noticeNone', 'noticePatient', 'noticeColleague', 'gone',
  'adminA', 'adminB', 'formerAdmin', 'primaryA', 'extraA', 'extraB', 'endedA', 'noticeHospital', 'third', 'fourth',
  'thread', 'message', 'reply', 'flag', 'link', 'fileStays', 'fileLeaver', 'fileUnsent', 'threadB', 'grantB',
] as const;
const id = Object.fromEntries(names.map((name) => [name, randomUUID()])) as Record<(typeof names)[number], string>;
/** Of the doctor with the account `user`. */
const doctorOf: Record<string, string> = {};
const employmentOf: Record<string, string> = {};

const at = (hospital: 'A' | 'B', user: 'stays' | 'colleague' | 'leaver' | 'atB' | 'gone'): Context => ({
  scope: 'hospital',
  hospitalId: id[hospital],
  userId: id[user],
});
const stays = at('A', 'stays');
const colleague = at('A', 'colleague');
const atB = at('B', 'atB');
/** Worked at A, works at B now. */
const leaver = at('B', 'leaver');
/** The same account with a context of A: signed before the employment ended. */
const leaverStale = at('A', 'leaver');
/** Never worked at A; the signature is right, the claim is not. */
const intruder = at('A', 'atB');
const thePatient: Context = { scope: 'patient', patientId: id.patient, userId: id.patientUser };
const platform: Context = { scope: 'platform', userId: id.platformUser };
const adminA: Context = { scope: 'hospital', hospitalId: id.A, userId: id.adminA };
const adminB: Context = { scope: 'hospital', hospitalId: id.B, userId: id.adminB };
const formerAdmin: Context = { scope: 'hospital', hospitalId: id.A, userId: id.formerAdmin };

async function begin(client: PoolClient, context: Context | null): Promise<void> {
  await client.query('BEGIN');
  if (context === null) return;
  const { tamper, ...signedFor } = context;
  const signed = contextStatement(signedFor);
  await client.query(signed.text, signed.values);
  for (const [setting, value] of Object.entries(tamper ?? {})) {
    await client.query('SELECT set_config($1, $2, true)', [setting, value]);
  }
}

/** How many rows the statement reached, or the SQLSTATE of the refusal. Never kept. */
async function run(context: Context | null, sql: string, params: readonly unknown[] = []): Promise<number | string> {
  const client = await pool.connect();
  try {
    await begin(client, context);
    try {
      return (await client.query(sql, [...params])).rowCount ?? 0;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** Nothing happened: no row was reached, or the statement was refused. */
const NOTHING = [0, DENIED];

async function person(user: string, role: string): Promise<void> {
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id, status,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Iso', 'Lation', 'Iso Lation', $3, '+1 555 000 0000', r.id, 'active', now(), now(), now()
       FROM roles r WHERE r.code = $4`,
    [user, `usr_hi_${user.slice(0, 8)}`, `${user.slice(0, 8)}@rls-hiso.e2e.test`, role],
  );
}

async function employ(user: string, hospital: string, ended = false): Promise<void> {
  if (doctorOf[user] === undefined) {
    const doctor = (doctorOf[user] = randomUUID());
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone,
                            verification_status, practice_status, updated_at)
       VALUES ($1, $2, 'Dr Isolation', 'General', $3, $4, '+1 555 000 0002', 'verified', 'active', now())`,
      [doctor, user, `LIC-HI-${doctor.slice(0, 8)}`, `${doctor.slice(0, 8)}@rls-hiso.e2e.test`],
    );
  }
  const employment = (employmentOf[user] = randomUUID());
  await owner.query(
    `INSERT INTO doctor_employments (id, doctor_id, hospital_id, started_at, ended_at, updated_at)
     VALUES ($1, $2, $3, now() - interval '30 days', CASE WHEN $4 THEN now() - interval '1 hour' END, now())`,
    [employment, doctorOf[user], hospital, ended],
  );
}

beforeAll(async () => {
  isolated = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'rlshiso');
  owner = new Client({ connectionString: isolated.url });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  await installContextKey(owner);

  for (const hospital of ['A', 'B'] as const) {
    await owner.query('INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())', [
      id[hospital], `hsp_hi_${id[hospital].slice(0, 8)}`, `Isolation Hospital ${hospital}`,
    ]);
  }
  await person(id.patientUser, 'patient');
  for (const user of [id.platformUser, id.adminA, id.adminB, id.formerAdmin]) await person(user, 'admin');
  for (const [user, hospital, ended] of [[id.adminA, id.A, false], [id.adminB, id.B, false], [id.formerAdmin, id.A, true]]) {
    await owner.query(
      `INSERT INTO hospital_role_assignments (user_id, hospital_id, role_id, revoked_at)
       SELECT $1, $2, r.id, CASE WHEN $3 THEN now() END FROM roles r WHERE r.code = 'admin'`,
      [user, hospital, ended],
    );
  }
  for (const user of [id.stays, id.colleague, id.leaver, id.atB, id.gone, id.third, id.fourth]) await person(user, 'doctor');
  await employ(id.third, id.A);
  await employ(id.fourth, id.B);
  await employ(id.stays, id.A);
  await employ(id.colleague, id.A);
  await employ(id.leaver, id.A, true);
  await employ(id.leaver, id.B);
  await employ(id.gone, id.A, true);
  await employ(id.atB, id.B);

  // One patient with a record, a primary doctor and a condition at each hospital.
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
     VALUES ($1, 'PT-HI1', 'MRN-HI1', 'Shared Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $2, now())`,
    [id.patient, id.patientUser],
  );
  const conditions = (await owner.query<{ id: string }>('SELECT id FROM chronic_conditions ORDER BY name LIMIT 3')).rows;
  for (const [record, hospital, doctor, row, n] of [
    [id.recordA, id.A, id.stays, id.conditionA, 0],
    [id.recordB, id.B, id.atB, id.conditionB, 1],
  ] as const) {
    await owner.query(
      'INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())',
      [record, id.patient, hospital],
    );
    await owner.query(
      `INSERT INTO patient_doctor_assignments (id, patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id)
       VALUES ($6, $1, $2, 'primary', $3, $4, $5)`,
      [id.patient, doctorOf[doctor], hospital, record, employmentOf[doctor], hospital === id.A ? id.primaryA : randomUUID()],
    );
    await owner.query(
      `INSERT INTO hospital_medical_record_conditions (id, hospital_medical_record_id, hospital_id, patient_id, condition_id)
       VALUES ($1, $2, $3, $4, $5)`,
      [row, record, hospital, id.patient, conditions[n]?.id],
    );
  }
  await owner.query('INSERT INTO patient_chronic_conditions (patient_id, condition_id) VALUES ($1, $2)', [
    id.patient, conditions[2]?.id,
  ]);

  // An emergency contact of each hospital, and one from before of which nobody knows whose it was.
  for (const contact of [id.contactA, id.contactB, id.contactOld]) {
    await owner.query(
      `INSERT INTO patient_emergency_contacts (id, patient_id, name, relationship, phone, is_primary, updated_at)
       VALUES ($1, $2, 'Next Of Kin', 'sister', '+1 555 000 0003', false, now())`,
      [contact, id.patient],
    );
  }
  // Before 20261231100200 a contact has no hospital; the probes below then show what that opens.
  await owner.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'patient_emergency_contacts' AND column_name = 'hospital_id') THEN
      INSERT INTO ownership_assignments (table_name, row_id, hospital_id, evidence_rule, evidence)
        VALUES ('patient_emergency_contacts', '${id.contactA}', '${id.A}', 'test', '{}'), ('patient_emergency_contacts', '${id.contactB}', '${id.B}', 'test', '{}');
      UPDATE patient_emergency_contacts SET hospital_id = '${id.A}', hospital_medical_record_id = '${id.recordA}' WHERE id = '${id.contactA}';
      UPDATE patient_emergency_contacts SET hospital_id = '${id.B}', hospital_medical_record_id = '${id.recordB}' WHERE id = '${id.contactB}';
    END IF; END $$`);

  await owner.query(
    `INSERT INTO patient_access_grants (id, patient_id, grantee_user_id, scope, reason, granted_by, updated_at)
     VALUES ($1, $2, $3, 'view', 'made at B', $4, now())`,
    [id.grantB, id.patient, id.leaver, id.atB],
  );

  // Notices: of A and of B to the one who moved, one of no hospital, and the others' own.
  for (const [notice, recipient, hospital, record] of [
    [id.noticeA, id.leaver, id.A, id.recordA],
    [id.noticeB, id.leaver, id.B, id.recordB],
    [id.noticeNone, id.leaver, null, null],
    [id.noticePatient, id.patientUser, id.A, id.recordA],
    [id.noticeColleague, id.stays, id.A, id.recordA],
  ]) {
    await owner.query(
      `INSERT INTO notifications (id, recipient_id, title, body, category, kind, sender, patient_id, hospital_id, hospital_medical_record_id)
       VALUES ($1, $2, 'Notice', 'Body', 'laboratory', 'alert', 'Medora', $3, $4, $5)`,
      [notice, recipient, hospital === null ? null : id.patient, hospital, record],
    );
  }

  // A conversation of A with somebody who has left since, and one of B.
  await owner.query(`INSERT INTO conversations (id, kind, topic, updated_at) VALUES ($1, 'group', 'Team', now()), ($2, 'direct', NULL, now())`, [
    id.thread, id.threadB,
  ]);
  for (const [thread, user] of [
    [id.thread, id.stays], [id.thread, id.colleague], [id.thread, id.leaver],
    [id.threadB, id.leaver], [id.threadB, id.atB],
  ]) {
    await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [thread, user]);
  }
  // Before 20261231100100 a conversation has no hospital; the probes below then show what that opens.
  await owner.query(`DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'conversations' AND column_name = 'staff_hospital_id') THEN
      UPDATE conversations SET staff_hospital_id = '${id.A}' WHERE id = '${id.thread}';
      UPDATE conversations SET staff_hospital_id = '${id.B}' WHERE id = '${id.threadB}';
    END IF; END $$`);
  for (const [message, author] of [[id.message, id.stays], [id.reply, id.leaver]] as const) {
    await owner.query(`INSERT INTO messages (id, conversation_id, author_id, body, updated_at) VALUES ($1, $2, $3, 'hello', now())`, [
      message, id.thread, author,
    ]);
  }
  for (const [file, uploader, message] of [
    [id.fileStays, id.stays, id.message],
    [id.fileLeaver, id.leaver, id.reply],
    [id.fileUnsent, id.leaver, null],
  ] as const) {
    await owner.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, uploaded_by)
       VALUES ($1::uuid, 'hiso/' || $1, 'note.pdf', 'application/pdf', 10, repeat('a', 64), 'message_attachment', $2)`,
      [file, uploader],
    );
    if (message !== null) {
      await owner.query(`INSERT INTO message_attachments (message_id, file_id, kind, name, size_bytes) VALUES ($1, $2, 'file', 'note.pdf', 10)`, [message, file]);
    }
  }
  await owner.query(
    `INSERT INTO message_flags (id, message_id, category, source, flagged_by, excerpt, updated_at)
     VALUES ($1, $2, 'phi_wrong_channel', 'user', $3, 'hello', now())`,
    [id.flag, id.message, id.colleague],
  );
  await owner.query(`INSERT INTO conversation_shared_links (id, conversation_id, label, url, shared_by) VALUES ($1, $2, 'x', 'https://x.test', $3)`, [
    id.link, id.thread, id.stays,
  ]);

  const url = new URL(isolated.url);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  pool = new Pool({ connectionString: url.toString(), max: 4 });
}, CLUSTER_ROLE_LOCK_TIMEOUT_MS + 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner !== undefined && isolated !== undefined) {
    await withRoleProvisioningLock(owner, async () => {
      await dropTestRole(owner, ROLE);
    });
  }
  await closeThenDrop(owner, isolated);
}, CLUSTER_ROLE_LOCK_TIMEOUT_MS + 60_000);

describe('the role the probes use', () => {
  it('is bound by Row-Level Security on every table that is probed', async () => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query<{ super: boolean; bypass: boolean; filtered: boolean }>(
        `SELECT rolsuper AS super, rolbypassrls AS bypass,
                (SELECT bool_and(row_security_active(t::regclass)) FROM unnest($1::text[]) t) AS filtered
           FROM pg_roles WHERE rolname = current_user`,
        [['patients', 'hospital_medical_records', 'hospital_medical_record_conditions', 'patient_chronic_conditions',
          'patient_emergency_contacts', 'patient_doctor_assignments', 'conversations', 'conversation_participants', 'messages', 'message_attachments',
          'message_revisions', 'message_flags', 'conversation_shared_links', 'files', 'notifications']],
      );
      expect(rows[0]).toEqual({ super: false, bypass: false, filtered: true });
    } finally {
      client.release();
    }
  });
});

describe('what a hospital decides about its patient', () => {
  const setRemoved = (record: string) => [`UPDATE hospital_medical_records SET deleted_at = now() WHERE id = $1`, [record]] as const;

  it('is a removal of its own record only', async () => {
    expect(await run(stays, ...setRemoved(id.recordA))).toBe(1);
    expect(await run(atB, ...setRemoved(id.recordB))).toBe(1);
    expect(await run(atB, ...setRemoved(id.recordA))).toBe(0);
    expect(await run(stays, ...setRemoved(id.recordB))).toBe(0);
    for (const nobody of [thePatient, platform, null]) {
      expect(NOTHING).toContain(await run(nobody, ...setRemoved(id.recordA)));
    }
  });

  it('is never written on the person, where every hospital would have it', async () => {
    for (const change of [`deleted_at = now()`, `status = 'critical'`, `risk_level = 'critical'`]) {
      for (const doctor of [stays, atB]) {
        expect(await run(doctor, `UPDATE patients SET ${change} WHERE id = $1`, [id.patient]), change).toBe(DENIED);
      }
    }
    // What the hospitals do share stays editable at both.
    for (const doctor of [stays, atB]) {
      expect(await run(doctor, `UPDATE patients SET phone = '+1 555 000 0009' WHERE id = $1`, [id.patient])).toBe(1);
    }
  });

  it('is a status and a risk level that the other cannot read, change, add or delete', async () => {
    const read = 'SELECT 1 FROM hospital_patient_states WHERE hospital_medical_record_id = $1';
    const write = `UPDATE hospital_patient_states SET risk_level = 'critical', status = 'critical' WHERE hospital_medical_record_id = $1`;
    for (const [mine, theirs, doctor] of [[id.recordA, id.recordB, stays], [id.recordB, id.recordA, atB]] as const) {
      expect(await run(doctor, read, [mine])).toBe(1);
      expect(await run(doctor, write, [mine])).toBe(1);
      expect(await run(doctor, read, [theirs])).toBe(0);
      expect(await run(doctor, write, [theirs])).toBe(0);
      expect(await run(doctor, 'SELECT 1 FROM hospital_patient_states')).toBe(1);
      expect(NOTHING).toContain(await run(doctor, 'DELETE FROM hospital_patient_states'));
    }
    for (const nobody of [thePatient, platform, null]) {
      expect(await run(nobody, 'SELECT 1 FROM hospital_patient_states')).toBe(0);
      expect(NOTHING).toContain(await run(nobody, write, [id.recordA]));
    }
    // Neither a second state for the other hospital's record, nor moving one there.
    expect(
      await run(atB, 'INSERT INTO hospital_patient_states (hospital_medical_record_id, hospital_id, patient_id) VALUES ($1, $2, $3)', [
        id.recordA, id.A, id.patient,
      ]),
    ).toBe(DENIED);
    expect(
      typeof (await run(atB, 'UPDATE hospital_patient_states SET hospital_id = $1, hospital_medical_record_id = $2', [id.A, id.recordA])),
    ).toBe('string');
  });

  it('is a list of chronic conditions that the other cannot read, change, add or delete', async () => {
    const row = 'hospital_medical_record_conditions WHERE id = $1';
    for (const [mine, theirs, doctor] of [[id.conditionA, id.conditionB, stays], [id.conditionB, id.conditionA, atB]] as const) {
      expect(await run(doctor, `SELECT 1 FROM ${row}`, [mine])).toBe(1);
      expect(await run(doctor, `UPDATE hospital_medical_record_conditions SET deleted_at = now() WHERE id = $1`, [mine])).toBe(1);
      expect(await run(doctor, `SELECT 1 FROM ${row}`, [theirs])).toBe(0);
      expect(await run(doctor, `UPDATE hospital_medical_record_conditions SET deleted_at = now() WHERE id = $1`, [theirs])).toBe(0);
      expect(await run(doctor, `DELETE FROM ${row}`, [theirs])).toBe(0);
    }
    expect(
      await run(
        atB,
        `INSERT INTO hospital_medical_record_conditions (hospital_medical_record_id, hospital_id, patient_id, condition_id)
         SELECT $1, $2, $3, id FROM chronic_conditions ORDER BY name DESC LIMIT 1`,
        [id.recordA, id.A, id.patient],
      ),
    ).toBe(DENIED);
  });

  it('is a list of emergency contacts that the other cannot read, change, add, take over or delete', async () => {
    const read = 'SELECT 1 FROM patient_emergency_contacts WHERE id = $1';
    const change = `UPDATE patient_emergency_contacts SET phone = '+1 555 000 0009' WHERE id = $1`;
    const drop = 'DELETE FROM patient_emergency_contacts WHERE id = $1';
    for (const [mine, theirs, doctor] of [[id.contactA, id.contactB, stays], [id.contactB, id.contactA, atB]] as const) {
      expect(await run(doctor, 'SELECT 1 FROM patient_emergency_contacts')).toBe(1);
      for (const sql of [read, change, drop]) {
        expect(await run(doctor, sql, [mine]), sql).toBe(1);
        expect(await run(doctor, sql, [theirs]), sql).toBe(0);
        expect(await run(doctor, sql, [id.contactOld]), sql).toBe(0);
      }
      // Whoever changes "every primary contact of the patient" changes their own only.
      expect(await run(doctor, 'UPDATE patient_emergency_contacts SET is_primary = false WHERE patient_id = $1', [id.patient])).toBe(1);
    }
    const add = `INSERT INTO patient_emergency_contacts (patient_id, name, relationship, phone, is_primary, hospital_id, hospital_medical_record_id, updated_at)
                 VALUES ($1, 'x', 'x', 'x', false, $2, $3, now())`;
    expect(await run(atB, add, [id.patient, id.B, id.recordB])).toBe(1);
    expect(await run(atB, add, [id.patient, id.A, id.recordA])).toBe(DENIED);
    expect(await run(atB, add, [id.patient, null, null])).toBe(DENIED); // nor one that is everybody's
    expect(await run(atB, add, [id.patient, id.B, id.recordA])).toBe('23503');
    expect(typeof (await run(atB, 'UPDATE patient_emergency_contacts SET hospital_id = $1, hospital_medical_record_id = $2', [id.A, id.recordA]))).toBe('string');
    expect(NOTHING).toContain(await run(atB, 'UPDATE patient_emergency_contacts SET hospital_id = $1, hospital_medical_record_id = $2 WHERE id = $3', [id.B, id.recordB, id.contactOld]));

    // The patient reads all of their own, as before, and writes none.
    expect(await run(thePatient, 'SELECT 1 FROM patient_emergency_contacts')).toBe(3);
    for (const nobody of [platform, null]) expect(await run(nobody, 'SELECT 1 FROM patient_emergency_contacts')).toBe(0);
    for (const nobody of [thePatient, platform, null]) {
      for (const sql of [change, drop]) expect(NOTHING).toContain(await run(nobody, sql, [id.contactA]));
    }
  });

  it('keeps the emergency contacts to itself, whatever another hospital was granted', async () => {
    const grant = randomUUID();
    await owner.query(
      `INSERT INTO exceptional_access_grants
         (id, kind, requester_user_id, hospital_id, patient_id, hospital_medical_record_id, categories, reason, status, requires_approval,
          approver_user_id, reauthenticated_at, duration_minutes, starts_at, expires_at, updated_at)
       VALUES ($1, 'EXCEPTIONAL', $2, $3, $4, $5, ARRAY['identity','records','labs','prescriptions','allergies'], 'Emergency transfer of care',
               'ACTIVE', true, $6, now(), 30, now() - interval '1 minute', now() + interval '29 minutes', now())`,
      [grant, id.atB, id.A, id.patient, id.recordA, id.stays],
    );
    try {
      expect(await run(atB, 'SELECT 1 FROM hospital_medical_records WHERE id = $1', [id.recordA])).toBe(1); // the grant works
      expect(await run(atB, 'SELECT 1 FROM patient_emergency_contacts')).toBe(1);
    } finally {
      await owner.query('DELETE FROM exceptional_access_grants WHERE id = $1', [grant]);
    }
  });

  it('is nothing in the list that all hospitals shared', async () => {
    for (const context of [stays, atB, thePatient, platform, null]) {
      expect(await run(context, 'SELECT 1 FROM patient_chronic_conditions')).toBe(0);
      expect(
        await run(
          context,
          `INSERT INTO patient_chronic_conditions (patient_id, condition_id)
           SELECT $1, id FROM chronic_conditions ORDER BY name DESC LIMIT 1`,
          [id.patient],
        ),
      ).toBe(DENIED);
      for (const sql of ['DELETE FROM patient_chronic_conditions', 'UPDATE patient_chronic_conditions SET diagnosed_on = now()']) {
        expect(await run(context, sql)).toBe(0);
      }
    }
  });

  it('ends its care team and its say over what is shared, and nothing of the other hospital', async () => {
    const phone = [`UPDATE patients SET phone = '+1 555 000 0008' WHERE id = $1`, [id.patient]] as const;
    const team = (hospital: string) =>
      owner.query('SELECT 1 FROM app_rls_private.care_team WHERE patient_id = $1 AND hospital_id = $2', [id.patient, hospital]);
    await owner.query('UPDATE hospital_medical_records SET deleted_at = now() WHERE id = $1', [id.recordA]);
    try {
      expect(await run(stays, ...phone)).toBe(0);
      expect(await run(atB, ...phone)).toBe(1);
      const revoke = 'UPDATE patient_access_grants SET revoked_at = now(), revoked_by = $1 WHERE id = $2';
      expect(await run(stays, revoke, [id.stays, id.grantB])).toBe(0);
      expect(await run(atB, revoke, [id.atB, id.grantB])).toBe(1);
      expect((await team(id.A)).rowCount).toBe(0);
      expect((await team(id.B)).rowCount).toBe(1);
      expect(await run(atB, 'SELECT 1 FROM patients WHERE id = $1', [id.patient])).toBe(1);
      expect(await run(atB, 'SELECT 1 FROM hospital_medical_record_conditions')).toBe(1);
    } finally {
      await owner.query('UPDATE hospital_medical_records SET deleted_at = NULL WHERE id = $1', [id.recordA]);
    }
    expect(await run(stays, ...phone)).toBe(1);
  });
});

describe('the doctors who treat a patient at a hospital', () => {
  const add = (hospital: 'A' | 'B', over: { role?: string; ended?: boolean; by?: string | null } = {}) => {
    const [record, doctor, admin] = hospital === 'A' ? [id.recordA, id.third, id.adminA] : [id.recordB, id.fourth, id.adminB];
    return [
      `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id, revoked_at, granted_by)
       VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $7 THEN now() END, $8)`,
      [id.patient, doctorOf[doctor], over.role ?? 'consulting', id[hospital], record, employmentOf[doctor], over.ended ?? false, over.by === undefined ? admin : over.by],
    ] as const;
  };
  const end = 'UPDATE patient_doctor_assignments SET revoked_at = now() WHERE id = $1';
  const everybodyElse = (): [string, Context | null][] => [
    ['the primary doctor', stays],
    ['the additional doctor', colleague],
    ['the other hospital’s administrator', adminB],
    ['who claims to be A’s', { ...adminB, hospitalId: id.A }],
    ['whose role ended', formerAdmin],
    ['a doctor of B with a context of A', intruder],
    ['A’s administrator in another scope', { scope: 'self', userId: id.adminA }],
    ['the platform', platform],
    ['the patient', thePatient],
    ['nobody', null],
    ['a changed signature', { ...adminB, tamper: { 'app.hospital_id': id.A } }],
  ];

  // Besides the primary doctors: one additional doctor at each hospital, and one whose care at A ended.
  beforeAll(async () => {
    for (const [row, hospital, record, doctor, ended] of [
      [id.extraA, id.A, id.recordA, id.colleague, false],
      [id.endedA, id.A, id.recordA, id.gone, true],
      [id.extraB, id.B, id.recordB, id.leaver, false],
    ] as const) {
      await owner.query(
        `INSERT INTO patient_doctor_assignments (id, patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id, revoked_at)
         VALUES ($1, $2, $3, 'consulting', $4, $5, $6, CASE WHEN $7 THEN now() END)`,
        [row, id.patient, doctorOf[doctor], hospital, record, employmentOf[doctor], ended],
      );
    }
  });
  afterAll(async () => {
    await owner.query('DELETE FROM patient_doctor_assignments WHERE id = ANY($1)', [[id.extraA, id.endedA, id.extraB]]);
  });

  it('are added by the Hospital Admin of that hospital, and by nobody else', async () => {
    expect(await run(adminA, ...add('A'))).toBe(1);
    expect(await run(adminB, ...add('B'))).toBe(1);
    expect(await run(adminA, ...add('B'))).toBe(DENIED);
    expect(await run(adminB, ...add('A'))).toBe(DENIED);
    for (const [who, context] of everybodyElse()) expect(await run(context, ...add('A')), who).toBe(DENIED);
    // An additional doctor only, and one who starts now.
    expect(await run(adminA, ...add('A', { role: 'primary' }))).toBe(DENIED);
    expect(await run(adminA, ...add('A', { ended: true }))).toBe(DENIED);
    // In their own name.
    for (const by of [id.stays, null]) expect(await run(adminA, ...add('A', { by }))).toBe(DENIED);
  });

  it('are added only while they work there', async () => {
    await owner.query('UPDATE doctor_employments SET ended_at = now() WHERE id = $1', [employmentOf[id.third]]);
    try {
      expect(await run(adminA, ...add('A'))).toBe(DENIED);
    } finally {
      await owner.query('UPDATE doctor_employments SET ended_at = NULL WHERE id = $1', [employmentOf[id.third]]);
    }
    expect(await run(adminA, ...add('A'))).toBe(1);
  });

  it('are ended by the Hospital Admin of that hospital, and by nobody else', async () => {
    expect(await run(adminA, end, [id.extraA])).toBe(1);
    expect(await run(adminB, end, [id.extraB])).toBe(1);
    expect(await run(adminA, end, [id.extraB])).toBe(0);
    expect(await run(adminB, end, [id.extraA])).toBe(0);
    for (const [who, context] of everybodyElse()) expect(NOTHING, who).toContain(await run(context, end, [id.extraA]));
    // Not the primary doctor (T7), whom a registration names and a departure ends.
    expect(await run(adminA, end, [id.primaryA])).toBe(0);
    expect(await run({ scope: 'system' }, end, [id.primaryA])).toBe(1);
  });

  it('are not changed in any other way, brought back or deleted', async () => {
    for (const change of [
      `doctor_id = '${String(doctorOf[id.stays])}'`,
      `role = 'primary'`,
      `granted_by = '${id.adminA}'`,
      `hospital_id = '${id.B}', hospital_medical_record_id = '${id.recordB}', revoked_at = now()`,
      // Nor together with its end.
      `revoked_at = now(), granted_by = '${id.adminA}'`,
      `revoked_at = now(), assigned_at = assigned_at - interval '1 day'`,
      `revoked_at = now(), doctor_id = '${String(doctorOf[id.third])}', doctor_employment_id = '${String(employmentOf[id.third])}'`,
    ]) {
      expect(typeof (await run(adminA, `UPDATE patient_doctor_assignments SET ${change} WHERE id = $1`, [id.extraA])), change).toBe('string');
    }
    expect(await run(adminA, 'UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE id = $1', [id.endedA])).toBe(0);
    expect(await run(adminA, end, [id.endedA]), 'when it ended stays').toBe(0);
    for (const context of [adminA, stays, platform, null]) {
      expect(NOTHING).toContain(await run(context, 'DELETE FROM patient_doctor_assignments WHERE id = $1', [id.extraA]));
    }
  });

  it('are seen by their own hospital only', async () => {
    const all = 'SELECT 1 FROM patient_doctor_assignments WHERE patient_id = $1';
    expect(await run(adminA, all, [id.patient])).toBe(3);
    expect(await run(adminB, all, [id.patient])).toBe(2);
  });
});

describe('a notice of a hospital', () => {
  const seen = 'SELECT 1 FROM notifications WHERE id = $1';
  const writes = [
    'UPDATE notifications SET read_at = now() WHERE id = $1',
    'UPDATE notifications SET archived = true WHERE id = $1',
  ];

  it('is read and changed by its recipient while they work there, and by nobody else', async () => {
    for (const sql of [seen, ...writes]) {
      expect(await run(stays, sql, [id.noticeColleague]), sql).toBe(1);
      for (const other of [colleague, atB, intruder, leaver, thePatient, platform, null]) {
        expect(NOTHING, sql).toContain(await run(other, sql, [id.noticeColleague]));
      }
      // The one who moved: what B told them and what belongs to no hospital.
      expect(await run(leaver, sql, [id.noticeB]), sql).toBe(1);
      expect(await run(leaver, sql, [id.noticeNone]), sql).toBe(1);
      expect(await run(leaver, sql, [id.noticeA]), sql).toBe(0);
    }
    expect(await run(leaver, 'UPDATE notifications SET pinned = false')).toBe(2);
    expect(await run(leaver, 'UPDATE notifications SET read_at = now() WHERE recipient_id = $1', [id.leaver])).toBe(2);
  });

  it('is asked of the staff list for an account without a hospital, or of the platform', async () => {
    for (const scope of ['self', 'platform'] as const) {
      // An account in office at A, whatever scope its request runs in …
      expect(await run({ scope, userId: id.stays }, seen, [id.noticeColleague]), scope).toBe(1);
      // … and one that has left.
      expect(await run({ scope, userId: id.leaver }, seen, [id.noticeA]), scope).toBe(0);
      expect(await run({ scope, userId: id.leaver }, seen, [id.noticeNone]), scope).toBe(1);
    }
    await owner.query('UPDATE notifications SET recipient_id = $1 WHERE id = $2', [id.gone, id.noticeA]);
    try {
      expect(await run({ scope: 'self', userId: id.gone }, seen, [id.noticeA])).toBe(0);
    } finally {
      await owner.query('UPDATE notifications SET recipient_id = $1 WHERE id = $2', [id.leaver, id.noticeA]);
    }
  });

  it('is not moved to another hospital, or written for one, by its recipient', async () => {
    expect(typeof (await run(leaver, 'UPDATE notifications SET hospital_id = $1, hospital_medical_record_id = $2 WHERE id = $3', [id.A, id.recordA, id.noticeB]))).toBe('string');
    const write = `INSERT INTO notifications (recipient_id, title, body, category, kind, sender, patient_id, hospital_id, hospital_medical_record_id)
                   VALUES ($1, 'x', 'x', 'laboratory', 'alert', 'x', $2, $3, $4)`;
    expect(await run(leaver, write, [id.stays, id.patient, id.A, id.recordA])).toBe(DENIED);
    expect(await run(leaver, write, [id.atB, id.patient, id.B, id.recordB])).toBe(1);
  });

  it('takes its delivery rows with it', async () => {
    for (const notice of [id.noticeA, id.noticeB]) {
      await owner.query(`INSERT INTO notification_deliveries (notification_id, channel, status, updated_at) VALUES ($1, 'email', 'failed', now())`, [notice]);
    }
    try {
      for (const sql of [
        'SELECT 1 FROM notification_deliveries WHERE notification_id = $1',
        `UPDATE notification_deliveries SET status = 'pending' WHERE notification_id = $1`,
      ]) {
        expect(await run(leaver, sql, [id.noticeB]), sql).toBe(1);
        expect(await run(leaver, sql, [id.noticeA]), sql).toBe(0);
        expect(await run({ scope: 'self', userId: id.leaver }, sql, [id.noticeA]), sql).toBe(0);
        expect(await run({ scope: 'system' }, sql, [id.noticeA]), sql).toBe(1);
      }
      const add = `INSERT INTO notification_deliveries (notification_id, channel, status, updated_at) VALUES ($1, 'push', 'pending', now())`;
      expect(await run(leaver, add, [id.noticeA])).toBe(DENIED);
      expect(await run({ scope: 'system' }, add, [id.noticeA])).toBe(1);
    } finally {
      await owner.query('DELETE FROM notification_deliveries WHERE notification_id = ANY($1)', [[id.noticeA, id.noticeB]]);
    }
  });

  it('that is about no patient belongs to whoever administers the hospital now', async () => {
    await owner.query(
      `INSERT INTO notifications (id, recipient_id, title, body, category, kind, sender, hospital_id)
       VALUES ($1, $2, 'Summary', '3 open', 'laboratory', 'reminder', 'Medora', $3)`,
      [id.noticeHospital, id.adminA, id.A],
    );
    try {
      for (const sql of [seen, ...writes]) {
        expect(await run(adminA, sql, [id.noticeHospital]), sql).toBe(1);
        for (const other of [adminB, formerAdmin, stays, platform, thePatient, null]) {
          expect(NOTHING, sql).toContain(await run(other, sql, [id.noticeHospital]));
        }
      }
      // Outside a hospital's scope the office is looked up: held, and ended.
      expect(await run({ scope: 'self', userId: id.adminA }, seen, [id.noticeHospital])).toBe(1);
      await owner.query('UPDATE notifications SET recipient_id = $1 WHERE id = $2', [id.formerAdmin, id.noticeHospital]);
      for (const sql of [seen, ...writes]) {
        expect(await run({ scope: 'self', userId: id.formerAdmin }, sql, [id.noticeHospital]), sql).toBe(0);
      }
      // A patient's notice still needs the record of that patient, and a hospital has to exist.
      const write = `INSERT INTO notifications (recipient_id, title, body, category, kind, sender, patient_id, hospital_id, hospital_medical_record_id)
                     VALUES ($1, 'x', 'x', 'laboratory', 'alert', 'x', $2, $3, $4)`;
      const system: Context = { scope: 'system' };
      expect(await run(system, write, [id.adminA, null, id.A, null])).toBe(1);
      expect(await run(system, write, [id.adminA, id.patient, id.A, null])).toBe('23514');
      expect(await run(system, write, [id.adminA, null, id.A, id.recordA])).toBe('23514');
      expect(await run(system, write, [id.adminA, null, null, id.recordA])).toBe('23514');
      expect(await run(system, write, [id.adminA, null, randomUUID(), null])).toBe('23503');
    } finally {
      await owner.query('DELETE FROM notifications WHERE id = $1', [id.noticeHospital]);
    }
  });

  it('stays with the patient it is about', async () => {
    const another: Context = { ...thePatient, patientId: randomUUID() };
    for (const sql of [seen, ...writes]) {
      expect(await run(thePatient, sql, [id.noticePatient]), sql).toBe(1);
      expect(NOTHING, sql).toContain(await run(another, sql, [id.noticePatient]));
    }
  });
});

describe('a conversation between colleagues', () => {
  /** Every row that belongs to the conversation, by table. */
  const PARTS: readonly (readonly [string, string, readonly string[]])[] = [
    ['conversations', 'conversations WHERE id = $1', [id.thread]],
    ['conversation_participants', 'conversation_participants WHERE conversation_id = $1', [id.thread]],
    ['messages', 'messages WHERE conversation_id = $1', [id.thread]],
    ['messages, found by their text', `messages WHERE body ILIKE '%hello%'`, []],
    ['message_attachments', 'message_attachments WHERE file_id = $1', [id.fileStays]],
    ['message_flags', 'message_flags WHERE id = $1', [id.flag]],
    ['conversation_shared_links', 'conversation_shared_links WHERE id = $1', [id.link]],
    ['files, sent by a colleague', 'files WHERE id = $1', [id.fileStays]],
    ['files, sent by the one who left', 'files WHERE id = $1', [id.fileLeaver]],
  ];
  const OUTSIDERS: readonly (readonly [string, Context | null])[] = [
    ['somebody who left, at the new hospital', leaver],
    ['somebody who left, with a context from before', leaverStale],
    ['a doctor of another hospital', atB],
    ['a doctor of another hospital who names this one', intruder],
    ['a patient', thePatient],
    ['nobody', null],
  ];

  it.each(PARTS)('is open to its current staff: %s', async (_table, from, params) => {
    for (const member of [stays, colleague]) {
      expect(await run(member, `SELECT 1 FROM ${from}`, params)).toBeGreaterThan(0);
    }
  });

  it.each(OUTSIDERS)('shows nothing to %s', async (_who, outsider) => {
    const seen: Record<string, number | string> = {};
    for (const [table, from, params] of PARTS) seen[table] = await run(outsider, `SELECT 1 FROM ${from}`, params);
    expect(seen).toEqual(Object.fromEntries(PARTS.map(([table]) => [table, 0])));
  });

  it.each(OUTSIDERS)('takes nothing from %s', async (_who, outsider) => {
    const user = outsider?.userId ?? id.leaver;
    const writes: readonly (readonly [string, readonly unknown[]])[] = [
      [`INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'late', now())`, [id.thread, user]],
      [`UPDATE messages SET body = 'changed' WHERE conversation_id = $1`, [id.thread]],
      ['DELETE FROM messages WHERE conversation_id = $1', [id.thread]],
      [`UPDATE conversations SET topic = 'changed' WHERE id = $1`, [id.thread]],
      ['DELETE FROM conversations WHERE id = $1', [id.thread]],
      ['INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [id.thread, id.atB]],
      ['UPDATE conversation_participants SET unread_count = 0 WHERE conversation_id = $1', [id.thread]],
      ['DELETE FROM conversation_participants WHERE conversation_id = $1', [id.thread]],
      [`INSERT INTO message_attachments (message_id, file_id, kind, name, size_bytes) VALUES ($1, $2, 'file', 'note.pdf', 10)`, [id.reply, id.fileUnsent]],
      ['DELETE FROM message_attachments WHERE message_id = ANY($1)', [[id.message, id.reply]]],
      [
        `INSERT INTO message_flags (message_id, category, source, flagged_by, excerpt, updated_at)
         VALUES ($1, 'phi_wrong_channel', 'user', $2, 'x', now())`,
        [id.reply, user],
      ],
      [`UPDATE message_flags SET status = 'under_review' WHERE id = $1`, [id.flag]],
      [`INSERT INTO conversation_shared_links (conversation_id, label, url) VALUES ($1, 'x', 'https://x.test')`, [id.thread]],
      ['DELETE FROM conversation_shared_links WHERE id = $1', [id.link]],
      [`UPDATE files SET original_name = 'x' WHERE id = ANY($1)`, [[id.fileStays, id.fileLeaver]]],
      ['DELETE FROM files WHERE id = ANY($1)', [[id.fileStays, id.fileLeaver]]],
    ];
    const done: string[] = [];
    for (const [sql, params] of writes) {
      const result = await run(outsider, sql, params);
      if (!NOTHING.includes(result)) done.push(`${sql}: ${String(result)}`);
    }
    expect(done).toEqual([]);
  });

  it('takes the earlier text of an edit from the author who works there now, and shows it to nobody', async () => {
    const system: Context = { scope: 'system' };
    const keep = (context: Context | null, message: string, by: string | undefined) =>
      run(context, `INSERT INTO message_revisions (message_id, body, replaced_by) VALUES ($1, 'hello', $2)`, [message, by]);
    expect(await keep(stays, id.message, id.stays)).toBe(1);
    expect(await keep(colleague, id.message, id.colleague)).toBe(DENIED);
    // The one who left wrote this one.
    for (const context of [leaver, leaverStale, atB, intruder, thePatient, platform, system, null]) {
      expect(await keep(context, id.reply, id.leaver)).toBe(DENIED);
    }

    await owner.query(`INSERT INTO message_revisions (message_id, body, replaced_by) VALUES ($1, 'before', $2)`, [id.message, id.stays]);
    try {
      for (const context of [stays, colleague, leaver, leaverStale, atB, intruder, thePatient, platform, system, null]) {
        expect(await run(context, 'SELECT 1 FROM message_revisions')).toBe(0);
        expect(await run(context, `UPDATE message_revisions SET body = 'x'`)).toBe(0);
        expect(await run(context, 'DELETE FROM message_revisions')).toBe(0);
      }
    } finally {
      await owner.query('DELETE FROM message_revisions WHERE message_id = $1', [id.message]);
    }
  });

  it('is still answered by its current staff, and joined by them', async () => {
    expect(
      await run(colleague, `INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'reply', now())`, [
        id.thread, id.colleague,
      ]),
    ).toBe(1);
    expect(await run(stays, 'UPDATE conversation_participants SET unread_count = 0 WHERE conversation_id = $1 AND user_id = $2', [id.thread, id.stays])).toBe(1);
    // Somebody who does not work there now is not added by anybody.
    await owner.query('DELETE FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2', [id.thread, id.leaver]);
    try {
      for (const outsider of [id.leaver, id.atB]) {
        expect(await run(stays, 'INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [id.thread, outsider])).toBe(DENIED);
      }
    } finally {
      await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [id.thread, id.leaver]);
    }
  });

  it('leaves the one who moved with everything at the new hospital, and with a file that was never sent', async () => {
    expect(await run(leaver, 'SELECT 1 FROM conversations')).toBe(1);
    expect(await run(leaver, 'SELECT 1 FROM conversation_participants WHERE conversation_id = $1', [id.threadB])).toBe(2);
    expect(
      await run(leaver, `INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'hello', now())`, [
        id.threadB, id.leaver,
      ]),
    ).toBe(1);
    expect(await run(leaver, 'SELECT 1 FROM files WHERE id = $1', [id.fileUnsent])).toBe(1);
  });

  it('does not open a file again to somebody who puts it in a conversation of their own', async () => {
    const mine = randomUUID();
    const document = randomUUID();
    await owner.query(`INSERT INTO messages (id, conversation_id, author_id, body, updated_at) VALUES ($1, $2, $3, 'mine', now())`, [
      mine, id.threadB, id.leaver,
    ]);
    // A clinical file of A, which nobody at B reads either.
    await owner.query(
      `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, uploaded_by, hospital_id)
       VALUES ($1::uuid, 'hiso/' || $1, 'chart.pdf', 'application/pdf', 10, repeat('a', 64), 'patient_document', $2, $3)`,
      [document, id.stays, id.A],
    );
    const attach = (file: string) =>
      run(leaver, `INSERT INTO message_attachments (message_id, file_id, kind, name, size_bytes) VALUES ($1, $2, 'file', 'x', 10)`, [mine, file]);
    try {
      for (const file of [id.fileStays, id.fileLeaver, document]) {
        expect(await run(leaver, 'SELECT 1 FROM files WHERE id = $1', [file])).toBe(0);
        expect(await attach(file)).toBe(DENIED);
      }
      expect(await attach(id.fileUnsent)).toBe(1); // their own, not sent before
      await owner.query(`INSERT INTO message_attachments (message_id, file_id, kind, name, size_bytes) VALUES ($1, $2, 'file', 'x', 10)`, [
        mine, id.fileUnsent,
      ]);
      expect(await run(leaver, 'UPDATE message_attachments SET file_id = $1 WHERE message_id = $2', [id.fileStays, mine])).toBe(DENIED);
    } finally {
      await owner.query('DELETE FROM messages WHERE id = $1', [mine]);
      await owner.query('DELETE FROM files WHERE id = $1', [document]);
    }
  });

  it('keeps a clinical file at the hospital that holds it, also from the one who uploaded it', async () => {
    const [held, loose] = [randomUUID(), randomUUID()];
    for (const [file, hospital] of [[held, id.A], [loose, null]] as const) {
      await owner.query(
        `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, uploaded_by, hospital_id)
         VALUES ($1::uuid, 'hiso/' || $1, 'chart.pdf', 'application/pdf', 10, repeat('a', 64), 'record_attachment', $2, $3)`,
        [file, id.leaver, hospital],
      );
    }
    const roads = [
      'SELECT 1 FROM files WHERE id = $1',
      'UPDATE files SET original_name = original_name WHERE id = $1',
      'DELETE FROM files WHERE id = $1',
    ];
    try {
      for (const road of roads) {
        expect(await run(leaver, road, [held]), road).toBe(0);
        expect(await run(leaver, road, [loose]), road).toBe(1); // no hospital holds it
      }
      expect(await run(stays, 'SELECT 1 FROM files WHERE id = $1', [held])).toBe(1);
    } finally {
      await owner.query('DELETE FROM files WHERE id = ANY($1)', [[held, loose]]);
    }
  });

  it('gives no seat of one participant to another account, or of one conversation to another', async () => {
    const reseat = `UPDATE conversation_participants SET user_id = $1 WHERE conversation_id = $2 AND user_id = $3`;
    for (const seat of [id.leaver, id.colleague, id.stays]) {
      expect(typeof (await run(stays, reseat, [id.atB, id.thread, seat]))).toBe('string');
    }
    expect(
      typeof (await run(leaver, 'UPDATE conversation_participants SET conversation_id = $1 WHERE conversation_id = $2 AND user_id = $3', [
        id.thread, id.threadB, id.leaver,
      ])),
    ).toBe('string');
  });

  it('lists the conversations of the caller only, also when the function is called directly', async () => {
    const list = 'SELECT * FROM app_rls.my_threads_ctx($1, $2, $3, $4)';
    const asStays = ['hospital', id.stays, id.A, null];
    expect(await run(stays, list, asStays)).toBe(1);
    for (const [caller, args] of [
      [null, asStays],
      [colleague, asStays],
      [atB, asStays],
      [leaver, asStays],
      [platform, asStays],
      [stays, ['hospital', id.atB, id.B, null]],
      [thePatient, asStays],
      [{ ...stays, tamper: { 'app.ctx_sig': '' } }, asStays],
    ] as const) {
      expect(NOTHING).toContain(await run(caller, list, args));
    }
  });

  it('closes the moment the employment ends, also inside a transaction that was open before', async () => {
    const client = await pool.connect();
    const read = () => client.query('SELECT 1 FROM messages WHERE conversation_id = $1', [id.thread]);
    try {
      await begin(client, colleague);
      expect((await read()).rowCount).toBe(2);
      await owner.query(`UPDATE doctor_employments SET ended_at = now() WHERE id = $1`, [employmentOf[id.colleague]]);
      expect((await read()).rowCount).toBe(0);
      await owner.query('UPDATE doctor_employments SET ended_at = NULL WHERE id = $1', [employmentOf[id.colleague]]);
      expect((await read()).rowCount).toBe(2);
    } finally {
      await client.query('ROLLBACK');
      client.release();
      await owner.query('UPDATE doctor_employments SET ended_at = NULL WHERE id = $1', [employmentOf[id.colleague]]);
    }
  });

  it('is started only at the hospital of the one who starts it, and never moved', async () => {
    const open = (context: Context, hospital: string | null) =>
      run(context, `INSERT INTO conversations (kind, staff_hospital_id, updated_at) VALUES ('direct', $1, now())`, [hospital]);
    expect(await open(stays, id.A)).toBe(1);
    expect(await open(stays, null)).toBe(1); // gets the hospital of the context
    expect(await open(stays, id.B)).toBe(DENIED);
    expect(await open(leaverStale, id.A)).toBe(DENIED);
    expect(await open(intruder, null)).toBe(DENIED);
    expect(await open(thePatient, null)).toBe(DENIED);
    for (const hospital of [id.B, null]) {
      expect(typeof (await run(stays, 'UPDATE conversations SET staff_hospital_id = $1 WHERE id = $2', [hospital, id.thread]))).toBe('string');
    }
  });

  it('without a hospital opens to nobody', async () => {
    const orphan = randomUUID();
    await owner.query(`INSERT INTO conversations (id, kind, updated_at) VALUES ($1, 'direct', now())`, [orphan]);
    await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2), ($1, $3)', [orphan, id.stays, id.colleague]);
    await owner.query(`INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'old', now())`, [orphan, id.stays]);
    try {
      for (const context of [stays, colleague, leaver, atB]) {
        expect(await run(context, 'SELECT 1 FROM conversations WHERE id = $1', [orphan])).toBe(0);
        expect(await run(context, 'SELECT 1 FROM messages WHERE conversation_id = $1', [orphan])).toBe(0);
      }
    } finally {
      await owner.query('DELETE FROM conversations WHERE id = $1', [orphan]);
    }
  });

  it('gives platform administration no text without an approved request, whoever the account was', async () => {
    await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [id.thread, id.platformUser]);
    try {
      expect(await run(platform, 'SELECT 1 FROM messages')).toBe(0);
      expect(await run(platform, 'SELECT 1 FROM message_attachments')).toBe(0);
    } finally {
      await owner.query('DELETE FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2', [id.thread, id.platformUser]);
    }
  });
});

/**
 * The badge (#576, migration 20261231110000) is counted by a function that runs
 * as its owner, so no policy filters it. Its numbers are held here against the
 * same count made under the policies, for everybody and in every context.
 */
describe('what a hospital keeps of a patient since 2027-01-02', () => {
  const state = 'hospital_patient_states WHERE hospital_medical_record_id = $1';
  /** Runs the statements in one transaction of the caller; what the last one answered, or the SQLSTATE. */
  async function chain(context: Context, steps: readonly (readonly [string, readonly unknown[]])[]): Promise<unknown> {
    const client = await pool.connect();
    try {
      await begin(client, context);
      let last: unknown;
      for (const [sql, params] of steps) last = (await client.query<{ v: unknown }>(sql, [...params])).rows[0]?.v;
      return last;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  it('is a risk level with the one who assessed it, whoever they say it was', async () => {
    const assess = (by: string) =>
      [`UPDATE hospital_patient_states SET risk_level = 'high', risk_assessed_by = $2, risk_assessed_at = '2001-01-01'
         WHERE hospital_medical_record_id = $1`, [id.recordA, by]] as const;
    const stamp = [`SELECT risk_assessed_by::text || ' ' || (risk_assessed_at > now() - interval '1 minute')::text AS v FROM ${state}`, [id.recordA]] as const;
    expect(await chain(stays, [assess(id.colleague), stamp])).toBe(`${id.stays} true`);
    const withdraw = [`UPDATE hospital_patient_states SET risk_level = 'not_assessed' WHERE hospital_medical_record_id = $1`, [id.recordA]] as const;
    expect(await chain(stays, [assess(id.stays), withdraw])).toBe(DENIED);
    // Administration does not assess.
    expect(NOTHING).toContain(await run(adminA, ...assess(id.adminA)));
  });

  it('is a note that the other cannot read or change, and that nobody writes on the person', async () => {
    await owner.query(`UPDATE hospital_patient_states SET medical_notes = 'of ' || hospital_id::text WHERE patient_id = $1`, [id.patient]);
    try {
      const mine = ['SELECT string_agg(medical_notes, chr(44)) AS v FROM hospital_patient_states', []] as const;
      expect(await chain(stays, [mine])).toBe(`of ${id.A}`);
      expect(await chain(atB, [mine])).toBe(`of ${id.B}`);
      expect(await run(atB, `UPDATE hospital_patient_states SET medical_notes = 'x' WHERE hospital_medical_record_id = $1`, [id.recordA])).toBe(0);
      for (const context of [stays, atB, { scope: 'system' } as Context]) {
        expect(await run(context, `UPDATE patients SET medical_notes = 'x' WHERE id = $1`, [id.patient])).toBe(DENIED);
      }
    } finally {
      await owner.query('UPDATE hospital_patient_states SET medical_notes = NULL WHERE patient_id = $1', [id.patient]);
    }
  });

  it('is no older note, account or decision: no context of the application reaches those', async () => {
    await owner.query(`INSERT INTO retired_patient_notes (patient_id, note) VALUES ($1, 'older')`, [id.patient]);
    try {
      for (const context of [stays, atB, adminA, thePatient, platform, { scope: 'system' } as Context, null]) {
        for (const sql of [
          'SELECT 1 FROM retired_patient_notes',
          'DELETE FROM retired_patient_notes',
          'SELECT 1 FROM legacy_record_decisions',
          `UPDATE legacy_record_decisions SET reason = 'x'`,
          'SELECT 1 FROM app_rls_private.legacy_records',
          `SELECT app_rls_private.leave_legacy_record('medical_note', '${id.patient}', 'x', 'x', 'x')`,
          `SELECT app_rls_private.assign_legacy_record('medical_note', '${id.patient}', '${id.A}', 'x', 'x', 'x')`,
        ]) {
          expect(NOTHING, `${context?.scope ?? 'no context'}: ${sql}`).toContain(await run(context, sql));
        }
      }
    } finally {
      await owner.query('DELETE FROM retired_patient_notes WHERE patient_id = $1', [id.patient]);
    }
  });

  it('is not removed while a critical result waits there, and only there', async () => {
    const order = randomUUID();
    const removal = 'UPDATE hospital_medical_records SET deleted_at = now() WHERE id = $1';
    await owner.query(
      `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, hospital_id,
                               hospital_medical_record_id, doctor_employment_id, updated_at)
       VALUES ($1, $2, $3, (SELECT id FROM lab_test_catalogue LIMIT 1), $4, 'indication', $5, $6, $7, now())`,
      [order, `LAB-HI${order.slice(0, 8)}`, id.patient, doctorOf[id.stays], id.A, id.recordA, employmentOf[id.stays]],
    );
    const result = (at: string) =>
      owner.query(
        `INSERT INTO lab_results (lab_order_id, analyte, value_text, value_numeric, unit, ref_text, flag, resulted_at, updated_at)
         VALUES ($1, $2, '7.1', 7.1, 'mmol/L', '3.5-5.1', 'critical-high', ${at}, now())`,
        [order, `Analyte ${at}`],
      );
    try {
      expect(await run(stays, removal, [id.recordA]), 'without a critical value').toBe(1);
      await result(`now() - interval '2 hours'`);
      expect(await run(stays, removal, [id.recordA])).toBe('23514');
      expect(await run({ scope: 'system' }, removal, [id.recordA])).toBe('23514');
      expect(await run(atB, removal, [id.recordB])).toBe(1);

      await owner.query(`UPDATE lab_orders SET reviewed_at = now() - interval '1 hour', reviewed_by = $2 WHERE id = $1`, [order, id.stays]);
      expect(await run(stays, removal, [id.recordA]), 'reviewed').toBe(1);
      await result('now()');
      expect(await run(stays, removal, [id.recordA]), 'another value after the review').toBe('23514');
    } finally {
      await owner.query('DELETE FROM lab_results WHERE lab_order_id = $1', [order]);
      await owner.query('DELETE FROM lab_orders WHERE id = $1', [order]);
    }
  });

  it('is a conversation between colleagues about the patient, for who treats the patient and who was asked in', async () => {
    const [thread, message] = [randomUUID(), randomUUID()];
    await owner.query(
      `INSERT INTO conversations (id, kind, topic, patient_id, hospital_id, hospital_medical_record_id, staff_hospital_id, updated_at)
       VALUES ($1, 'group', 'Case', $2, $3, $4, $3, now())`,
      [thread, id.patient, id.A, id.recordA],
    );
    for (const member of [id.stays, id.colleague, id.atB]) {
      await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [thread, member]);
    }
    await owner.query(`INSERT INTO messages (id, conversation_id, author_id, body, updated_at) VALUES ($1, $2, $3, 'case', now())`, [message, thread, id.stays]);
    const opens = async (context: Context) => [
      await run(context, 'SELECT 1 FROM conversations WHERE id = $1', [thread]),
      await run(context, 'SELECT 1 FROM messages WHERE conversation_id = $1', [thread]),
      await run(context, `INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'more', now())`, [thread, context.userId]),
    ];
    const care = (revoked: boolean) =>
      owner.query(`UPDATE patient_doctor_assignments SET revoked_at = CASE WHEN $2 THEN clock_timestamp() END WHERE id = $1`, [id.primaryA, revoked]);
    try {
      expect(await opens(stays)).toEqual([1, 1, 1]);
      expect(await opens(colleague)).toEqual([1, 1, 1]);
      expect(await opens(at('A', 'atB')), 'another hospital').toEqual([0, 0, DENIED]);
      // Who treats the patient at B has no part in the conversation of A.
      expect(await opens(atB)).toEqual([0, 0, DENIED]);

      await care(true);
      for (const former of [stays, colleague]) expect(await opens(former)).toEqual([0, 0, DENIED]);
    } finally {
      await care(false);
      await owner.query('DELETE FROM conversations WHERE id = $1', [thread]);
    }
    expect((await owner.query('SELECT 1 FROM messages WHERE id = $1', [message])).rowCount).toBe(0);
  });

  it('is asked of the context of each caller, also when many ask on few connections', async () => {
    await owner.query(`UPDATE hospital_patient_states SET medical_notes = 'of ' || hospital_id::text WHERE patient_id = $1`, [id.patient]);
    try {
      const callers = Array.from({ length: 60 }, (_, n) => (n % 2 === 0 ? stays : atB));
      const answers = await Promise.all(callers.map((context) => chain(context, [['SELECT string_agg(medical_notes, chr(44)) AS v FROM hospital_patient_states', []]])));
      expect(answers).toEqual(callers.map(({ hospitalId }) => `of ${String(hospitalId)}`));
    } finally {
      await owner.query('UPDATE hospital_patient_states SET medical_notes = NULL WHERE patient_id = $1', [id.patient]);
    }
  });
});

describe('the badge of unread notices and messages', () => {
  type Badge = { notifications: number; messages: number };
  /** Each conversation has its own power of two, so a sum says which were counted. */
  const care = { A: randomUUID(), B: randomUUID() };
  const archived = randomUUID();
  const ownRecord = randomUUID();
  const self: Context = { scope: 'self', userId: id.leaver };
  const contexts: readonly [string, Context | null][] = [
    ['a doctor of A', stays], ['another doctor of A', colleague], ['a doctor of B', atB], ['one who moved to B', leaver],
    ['the same one with the old context of A', leaverStale], ['a doctor of B who claims A', intruder],
    ['one who left and works nowhere', at('A', 'gone')], ['the patient', thePatient],
    ['the administrator of A', adminA], ['the administrator of B', adminB], ['a former administrator', formerAdmin],
    ['the platform', platform], ['an account without a hospital', self], ['a job', { scope: 'system' }], ['nobody', null],
    ['A, changed to B', { ...stays, tamper: { 'app.hospital_id': id.B } }],
    ['one doctor, changed to another', { ...stays, tamper: { 'app.user_id': id.colleague } }],
    ['a doctor, changed to a job', { ...stays, tamper: { 'app.scope': 'system' } }],
  ];
  const accounts = [id.stays, id.colleague, id.leaver, id.atB, id.gone, id.patientUser, id.adminA, id.adminB, id.formerAdmin, id.platformUser];

  async function ask(context: Context | null, user: string): Promise<{ signed: Badge | undefined; policies: Badge | undefined }> {
    const client = await pool.connect();
    try {
      await begin(client, context);
      const signed = await client.query<Badge>('SELECT notifications, messages FROM app_rls.my_badge_counts($1)', [user]);
      const { text, values } = badgeCountsUnderPolicies(user);
      const policies = await client.query<Badge>(text, [...values]);
      return { signed: signed.rows[0], policies: policies.rows[0] };
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  }

  beforeAll(async () => {
    await owner.query(
      `INSERT INTO conversations (id, kind, with_patient, patient_id, hospital_id, hospital_medical_record_id, updated_at)
       VALUES ($1, 'direct', true, $5, $3, $6, now()), ($2, 'direct', true, $5, $4, $7, now())`,
      [care.A, care.B, id.A, id.B, id.patient, id.recordA, id.recordB],
    );
    await owner.query(
      `INSERT INTO conversations (id, kind, staff_hospital_id, updated_at) VALUES ($1, 'direct', $2, now())`,
      [archived, id.A],
    );
    for (const [thread, user, unread, put] of [
      [id.thread, id.stays, 1, false], [id.thread, id.colleague, 2, false], [id.thread, id.leaver, 4, false],
      [id.threadB, id.leaver, 8, false], [id.threadB, id.atB, 16, false],
      [care.A, id.stays, 32, false], [care.A, id.patientUser, 64, false], [care.B, id.atB, 128, false], [care.B, id.patientUser, 256, false],
      // Left the care team with a message unread, and put away.
      [care.A, id.leaver, 512, false], [archived, id.stays, 1024, true],
    ] as const) {
      await owner.query(
        `INSERT INTO conversation_participants (conversation_id, user_id, unread_count, archived) VALUES ($1, $2, $3, $4)
         ON CONFLICT (conversation_id, user_id) DO UPDATE SET unread_count = $3, archived = $4`,
        [thread, user, unread, put],
      );
    }
    // The one who left A is a patient of B as well, and has a notice there as such.
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
       VALUES ($1, 'PT-HI2', 'MRN-HI2', 'Own Record', '1980-01-01', 'female', 'O+', '+1 555 000 0009', $2, now())`,
      [ownRecord, id.gone],
    );
    const record = (await owner.query<{ id: string }>(
      'INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES (gen_random_uuid(), $1, $2, now()) RETURNING id',
      [ownRecord, id.A],
    )).rows[0]?.id;
    for (const [recipient, patient, hospital, medicalRecord, state] of [
      [id.gone, ownRecord, id.A, record, 'unread'],
      [id.gone, id.patient, id.A, id.recordA, 'unread'],
      [id.stays, id.patient, id.A, id.recordA, 'read'],
      [id.stays, id.patient, id.A, id.recordA, 'archived'],
      [id.stays, null, null, null, 'unread'],
      [id.patientUser, id.patient, id.B, id.recordB, 'unread'],
      [id.adminA, null, null, null, 'unread'],
      [id.platformUser, null, null, null, 'unread'],
    ] as const) {
      await owner.query(
        `INSERT INTO notifications (id, recipient_id, title, body, category, kind, sender, patient_id, hospital_id, hospital_medical_record_id, read_at, archived)
         VALUES (gen_random_uuid(), $1, 'Badge', 'Body', 'laboratory', 'alert', 'Medora', $2, $3, $4, CASE WHEN $5 = 'read' THEN now() END, $5 = 'archived')`,
        [recipient, patient, hospital, medicalRecord, state],
      );
    }
  });

  it('counts what the caller may open at the hospital of the context, and nothing else', async () => {
    const counted = async (context: Context): Promise<unknown> => (await ask(context, context.userId ?? '')).signed;
    expect(await counted(stays)).toEqual({ notifications: 2, messages: 1 + 32 });
    expect(await counted(colleague)).toEqual({ notifications: 0, messages: 2 });
    expect(await counted(atB)).toEqual({ notifications: 0, messages: 16 + 128 });
    // Only what is of B, and what is of no hospital.
    expect(await counted(leaver)).toEqual({ notifications: 2, messages: 8 });
    expect(await counted(leaverStale)).toEqual({ notifications: 1, messages: 0 });
    expect(await counted(intruder)).toEqual({ notifications: 0, messages: 0 });
    // A patient of both hospitals sees what both wrote.
    expect(await counted(thePatient)).toEqual({ notifications: 2, messages: 64 + 256 });
    // The application never signs the record of one person with the account of another.
    expect(await counted({ ...thePatient, userId: id.stays })).toEqual({ notifications: 1, messages: 0 });
  });

  it('is the count that the policies give, for everybody in every context', async () => {
    let answered = 0;
    for (const [who, context] of contexts)
      for (const account of accounts) {
        const { signed, policies } = await ask(context, account);
        const own = context !== null && context.tamper === undefined && context.userId === account;
        // No answer about anybody else, without a hospital or patient, or for a forged context.
        if (!own || !['hospital', 'patient'].includes(context.scope)) expect(signed, `${who} about ${account}`).toBeUndefined();
        if (signed === undefined) continue;
        answered += 1;
        expect(signed, who).toEqual(policies);
      }
    expect(answered).toBe(11);
  });

  it('changes the moment the employment ends, also inside a transaction that was open before', async () => {
    const client = await pool.connect();
    try {
      await begin(client, colleague);
      const count = async (): Promise<unknown> =>
        (await client.query<Badge>('SELECT notifications, messages FROM app_rls.my_badge_counts($1)', [id.colleague])).rows[0];
      expect(await count()).toEqual({ notifications: 0, messages: 2 });
      await owner.query('UPDATE doctor_employments SET ended_at = now() WHERE id = $1', [employmentOf[id.colleague]]);
      expect(await count()).toEqual({ notifications: 0, messages: 0 });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
      await owner.query('UPDATE doctor_employments SET ended_at = NULL WHERE id = $1', [employmentOf[id.colleague]]);
    }
  });

  it('keeps callers of different hospitals apart when they ask at the same time', async () => {
    const expected = [[stays, 33], [leaver, 8], [atB, 144], [colleague, 2], [leaverStale, 0], [thePatient, 320]] as const;
    const answers = await Promise.all(
      Array.from({ length: 60 }, async (_, i) => {
        const [context, messages] = expected[i % expected.length]!;
        return [(await ask(context, context.userId ?? '')).signed?.messages, messages];
      }),
    );
    for (const [got, wanted] of answers) expect(got).toBe(wanted);
  });

  it('is not for every role of the database', async () => {
    const { rows } = await owner.query<{ open: boolean; definer: boolean; path: string[] }>(
      `SELECT EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS open, p.prosecdef AS definer, p.proconfig AS path
         FROM pg_proc p WHERE p.oid = 'app_rls.my_badge_counts(uuid)'::regprocedure`,
    );
    expect(rows[0]).toEqual({ open: false, definer: true, path: ['search_path=pg_catalog'] });
  });
});

describe('a context that was changed after it was signed', () => {
  const FORGED: readonly (readonly [string, Context])[] = [
    ['another hospital', { ...leaver, tamper: { 'app.hospital_id': id.A } }],
    ['another hospital and another account', { ...atB, tamper: { 'app.hospital_id': id.A, 'app.user_id': id.stays } }],
    ['the system scope', { ...atB, tamper: { 'app.scope': 'system' } }],
    ['the platform scope', { ...atB, tamper: { 'app.scope': 'platform' } }],
    ['no signature', { ...stays, tamper: { 'app.ctx_sig': '' } }],
  ];

  it.each(FORGED)('opens nothing: %s', async (_what, forged) => {
    for (const table of [
      'patients', 'hospital_medical_records', 'hospital_patient_states', 'hospital_medical_record_conditions',
      'patient_chronic_conditions', 'conversations', 'conversation_participants', 'messages', 'message_attachments', 'files',
    ]) {
      expect(await run(forged, `SELECT 1 FROM ${table}`), table).toBe(0);
    }
    expect(NOTHING).toContain(await run(forged, 'UPDATE hospital_medical_records SET deleted_at = now()'));
    expect(NOTHING).toContain(await run(forged, `UPDATE hospital_patient_states SET risk_level = 'low'`));
    expect(NOTHING).toContain(
      await run(forged, `INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'x', now())`, [id.thread, id.stays]),
    );
  });
});
