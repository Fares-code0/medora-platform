/**
 * #203 (migrations 20261231060000_patient_care_conversations and
 * 20261231090500_care_thread_scope): what the database itself allows in a thread between a patient and a care team doctor.
 *
 * Every probe runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS, owns
 * nothing) with the signed tenant context, in a transaction that is rolled
 * back, in a throwaway database. The application's own checks are not involved.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { TenantScope } from '../src/shared/database';
import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { contextStatement, installContextKey } from './support/context-key';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { applyRoleStatement, dropTestRole, withRoleProvisioningLock } from './support/role-provisioning-lock';

const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_rls_pc_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const MIGRATION = '20261231060000_patient_care_conversations';
const SCOPE_MIGRATION = '20261231090500_care_thread_scope';
/** Written on top of the two above, so rolled back before them (newest first) and applied after them. */
const LATER = [
  '20261231100000_hospital_patient_isolation',
  '20261231100100_staff_conversation_hospital',
  '20261231110300_message_revisions',
  '20270102100100_assessed_risk_and_hospital_notes',
  '20270102100200_staff_conversation_patient_care',
  '20270102100300_legacy_record_decisions',
  '20270102100400_removal_keeps_critical_results',
] as const;

interface Context {
  readonly scope: TenantScope;
  readonly hospitalId?: string;
  readonly userId?: string;
  readonly patientId?: string;
}

let isolated: IsolatedDatabase | undefined;
let owner: Client;
let pool: Pool;

const id = {
  hospitalA: randomUUID(),
  hospitalB: randomUUID(),
  patient: randomUUID(),
  otherPatient: randomUUID(),
  record: randomUUID(),
  otherRecord: randomUUID(),
  patientUser: randomUUID(),
  otherPatientUser: randomUUID(),
  doctorUser: randomUUID(),
  colleagueUser: randomUUID(),
  consultantUser: randomUUID(),
  foreignUser: randomUUID(),
  foreign: randomUUID(),
  file: randomUUID(),
  doctor: randomUUID(),
  colleague: randomUUID(),
  consultant: randomUUID(),
  employment: randomUUID(),
  consultantEmployment: randomUUID(),
  careThread: randomUUID(),
  internalThread: randomUUID(),
  message: randomUUID(),
  patientMessage: randomUUID(),
  internalMessage: randomUUID(),
};

const patient: Context = { scope: 'patient', patientId: id.patient, userId: id.patientUser };
const otherPatient: Context = { scope: 'patient', patientId: id.otherPatient, userId: id.otherPatientUser };
const doctor: Context = { scope: 'hospital', hospitalId: id.hospitalA, userId: id.doctorUser };
const colleague: Context = { scope: 'hospital', hospitalId: id.hospitalA, userId: id.colleagueUser };
const consultant: Context = { scope: 'hospital', hospitalId: id.hospitalA, userId: id.consultantUser };
const system: Context = { scope: 'system' };
const platform: Context = { scope: 'platform', userId: id.colleagueUser };
/** A doctor of the other hospital. */
const foreign: Context = { scope: 'hospital', hospitalId: id.hospitalB, userId: id.foreignUser };

type Query = (sql: string, params?: unknown[]) => Promise<{ rowCount: number | null }>;

/** Runs `work` as the restricted role under `context`; always rolled back. */
async function probe<T>(context: Context, work: (query: Query) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const signed = contextStatement({
      scope: context.scope,
      hospitalId: context.hospitalId,
      userId: context.userId,
      patientId: context.patientId,
    });
    await client.query(signed.text, signed.values);
    return await work((sql, params) => client.query(sql, params));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

/** The row count, or the SQLSTATE of the refusal. */
const attempt = (context: Context, sql: string, params: unknown[]): Promise<number | string> =>
  probe(context, async (query) => {
    try {
      return (await query(sql, params)).rowCount ?? 0;
    } catch (error) {
      return (error as { code?: string }).code ?? 'unknown';
    }
  });

const DENIED = '42501';
const seesThread = (context: Context, thread: string) =>
  attempt(context, 'SELECT 1 FROM conversations WHERE id = $1', [thread]);
const seesMessages = (context: Context, thread: string) =>
  attempt(context, 'SELECT 1 FROM messages WHERE conversation_id = $1', [thread]);
const writes = (context: Context, thread: string) =>
  attempt(context, `INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'probe', now())`, [
    thread,
    context.userId,
  ]);
const joins = (context: Context, thread: string, user: string) =>
  attempt(context, 'INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [thread, user]);
const opens = (context: Context, withPatient: boolean) =>
  attempt(
    context,
    `INSERT INTO conversations (id, kind, with_patient, patient_id, hospital_id, hospital_medical_record_id, updated_at)
     VALUES ($1, 'direct', $2, $3, $4, $5, now())`,
    [randomUUID(), withPatient, id.patient, id.hospitalA, id.record],
  );

/** Runs `work` while `sql` (an owner statement) is in force, then undoes it. */
async function whileChanged(sql: string, undo: string, params: unknown[], work: () => Promise<void>) {
  await owner.query(sql, params);
  try {
    await work();
  } finally {
    await owner.query(undo, params);
  }
}

beforeAll(async () => {
  isolated = await createIsolatedDatabase(SHARED_URL, 'rlspc');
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

  for (const [hospital, name] of [[id.hospitalA, 'A'], [id.hospitalB, 'B']] as const) {
    await owner.query('INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())', [
      hospital,
      `hsp_pc_${hospital.slice(0, 8)}`,
      `Care Thread Hospital ${name}`,
    ]);
  }
  for (const [user, role] of [
    [id.patientUser, 'patient'],
    [id.otherPatientUser, 'patient'],
    [id.doctorUser, 'doctor'],
    [id.colleagueUser, 'doctor'],
    [id.consultantUser, 'doctor'],
    [id.foreignUser, 'doctor'],
  ] as const) {
    await owner.query(
      `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id, status,
                          terms_accepted_at, privacy_accepted_at, updated_at)
       SELECT $1, $2, 'Care', 'Thread', 'Care Thread', $3, '+1 555 000 0000', r.id, 'active', now(), now(), now()
         FROM roles r WHERE r.code = $4`,
      [user, `usr_pc_${user.slice(0, 8)}`, `${user.slice(0, 8)}@rls-pc.e2e.test`, role],
    );
  }
  for (const [doctorId, user] of [[id.doctor, id.doctorUser], [id.colleague, id.colleagueUser], [id.consultant, id.consultantUser], [id.foreign, id.foreignUser]] as const) {
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone,
                            verification_status, practice_status, updated_at)
       VALUES ($1, $2, 'Dr Care', 'General', $3, $4, '+1 555 000 0002', 'verified', 'active', now())`,
      [doctorId, user, `LIC-PC-${doctorId.slice(0, 8)}`, `${doctorId.slice(0, 8)}@rls-pc.e2e.test`],
    );
  }
  await owner.query('INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now()), ($4, $5, $3, now()), ($6, $7, $3, now())', [
    id.employment, id.doctor, id.hospitalA, randomUUID(), id.colleague, id.consultantEmployment, id.consultant,
  ]);
  await owner.query('INSERT INTO doctor_employments (doctor_id, hospital_id, updated_at) VALUES ($1, $2, now())', [id.foreign, id.hospitalB]);
  for (const [patientId, record, user, n] of [
    [id.patient, id.record, id.patientUser, '1'],
    [id.otherPatient, id.otherRecord, id.otherPatientUser, '2'],
  ] as const) {
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, user_id, updated_at)
       VALUES ($1, $2, $3, 'Care Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, now())`,
      [patientId, `PT-PC${n}`, `MRN-PC${n}`, user],
    );
    await owner.query(
      'INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())',
      [record, patientId, id.hospitalA],
    );
  }
  for (const [doctorId, role, employment] of [
    [id.doctor, 'primary', id.employment],
    // On the same care team, but not in the thread.
    [id.consultant, 'consulting', id.consultantEmployment],
  ] as const) {
    await owner.query(
      `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [id.patient, doctorId, role, id.hospitalA, id.record, employment],
    );
  }
  // The capability to use messaging, as the seed gives it to every doctor.
  await owner.query(
    `INSERT INTO permissions (code, domain, updated_at) VALUES ('messages.send', 'communication', now()) ON CONFLICT (code) DO NOTHING`,
  );
  await owner.query(
    `INSERT INTO role_permissions (role_id, permission_id)
     SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = 'doctor' AND p.code = 'messages.send'
     ON CONFLICT DO NOTHING`,
  );
  for (const [thread, withPatient, members] of [
    [id.careThread, true, [id.patientUser, id.doctorUser]],
    // A colleague thread about the patient; the patient's row is planted.
    [id.internalThread, false, [id.doctorUser, id.colleagueUser]],
  ] as const) {
    await owner.query(
      `INSERT INTO conversations (id, kind, with_patient, patient_id, hospital_id, hospital_medical_record_id, updated_at)
       VALUES ($1, 'direct', $2, $3, $4, $5, now())`,
      [thread, withPatient, id.patient, id.hospitalA, id.record],
    );
    for (const member of members) {
      await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [thread, member]);
    }
    await owner.query(`INSERT INTO messages (id, conversation_id, author_id, body, updated_at) VALUES ($1, $2, $3, 'hello', now())`, [
      withPatient ? id.message : id.internalMessage,
      thread,
      id.doctorUser,
    ]);
  }
  await owner.query(`INSERT INTO messages (id, conversation_id, author_id, body, updated_at) VALUES ($1, $2, $3, 'hello back', now())`, [
    id.patientMessage,
    id.careThread,
    id.patientUser,
  ]);

  // The doctor's own upload for messages, at the hospital of both threads.
  await owner.query(
    `INSERT INTO files (id, storage_key, original_name, mime_type, size_bytes, checksum_sha256, kind, uploaded_by, hospital_id)
     VALUES ($1, 'care-thread/1', 'note.pdf', 'application/pdf', 10, repeat('a', 64), 'message_attachment', $2, $3)`,
    [id.file, id.doctorUser, id.hospitalA],
  );

  const url = new URL(isolated.url);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  pool = new Pool({ connectionString: url.toString(), max: 2 });
}, CLUSTER_ROLE_LOCK_TIMEOUT_MS + 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner !== undefined && isolated !== undefined) {
    // The database is dropped whole; only the cluster-wide role needs care.
    await withRoleProvisioningLock(owner, async () => {
      await dropTestRole(owner, ROLE);
    });
  }
  await closeThenDrop(owner, isolated);
}, CLUSTER_ROLE_LOCK_TIMEOUT_MS + 60_000);

describe('a care thread, seen by the database', () => {
  it('is readable and writable by its two parties', async () => {
    for (const party of [patient, doctor]) {
      expect(await seesThread(party, id.careThread)).toBe(1);
      expect(await seesMessages(party, id.careThread)).toBe(2);
      expect(await writes(party, id.careThread)).toBe(1);
    }
  });

  it('is invisible to a colleague, another patient and a Platform Admin without a grant', async () => {
    for (const stranger of [colleague, otherPatient]) {
      expect(await seesThread(stranger, id.careThread)).toBe(0);
      expect(await seesMessages(stranger, id.careThread)).toBe(0);
      expect(await writes(stranger, id.careThread)).toBe(DENIED);
    }
    expect(await seesMessages(platform, id.careThread)).toBe(0);
    expect(await writes(platform, id.careThread)).toBe(DENIED);
  });

  it('admits no third person, whoever adds them', async () => {
    expect(await joins(doctor, id.careThread, id.colleagueUser)).toBe(DENIED);
    expect(await joins(patient, id.careThread, id.otherPatientUser)).toBe(DENIED);
    expect(await joins(colleague, id.careThread, id.colleagueUser)).toBe(DENIED);
    // Another doctor of the same care team is not a party to this thread.
    for (const party of [patient, doctor, consultant]) {
      expect(await joins(party, id.careThread, id.consultantUser)).toBe(DENIED);
    }
    expect(await seesThread(consultant, id.careThread)).toBe(0);
  });

  it('has one patient and one doctor, also when both are added by one statement', async () => {
    const start = (...others: string[]) =>
      probe(patient, async (query) => {
        const thread = randomUUID();
        await query(
          `INSERT INTO conversations (id, kind, with_patient, patient_id, hospital_id, hospital_medical_record_id, updated_at)
           VALUES ($1, 'direct', true, $2, $3, $4, now())`,
          [thread, id.patient, id.hospitalA, id.record],
        );
        await query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [thread, id.patientUser]);
        try {
          const added = await query(
            'INSERT INTO conversation_participants (conversation_id, user_id) SELECT $1, unnest($2::uuid[])',
            [thread, others],
          );
          return added.rowCount;
        } catch (error) {
          return (error as { code?: string }).code;
        }
      });
    expect(await start(id.consultantUser)).toBe(1);
    expect(await start(id.doctorUser, id.consultantUser)).toBe(DENIED);
  });

  it('has one doctor, also when two are added at the same moment', async () => {
    const thread = randomUUID();
    await owner.query(
      `INSERT INTO conversations (id, kind, with_patient, patient_id, hospital_id, hospital_medical_record_id, updated_at)
       VALUES ($1, 'direct', true, $2, $3, $4, now())`,
      [thread, id.patient, id.hospitalA, id.record],
    );
    await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [thread, id.patientUser]);
    const [first, second] = [await pool.connect(), await pool.connect()];
    const add = 'INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)';
    try {
      for (const client of [first, second]) {
        await client.query('BEGIN');
        const signed = contextStatement({ scope: 'patient', patientId: id.patient, userId: id.patientUser });
        await client.query(signed.text, signed.values);
      }
      await first.query(add, [thread, id.doctorUser]);
      const late = second.query(add, [thread, id.consultantUser]).then(
        () => 'added',
        (error: { code?: string }) => error.code,
      );
      // It waits for the first one, or is answered already; either way it must not get in.
      await Promise.race([late, new Promise((resolve) => setTimeout(resolve, 300))]);
      await first.query('COMMIT');
      expect(await late).toBe(DENIED);
    } finally {
      for (const client of [first, second]) {
        await client.query('ROLLBACK').catch(() => undefined);
        client.release();
      }
      await owner.query('DELETE FROM conversations WHERE id = $1', [thread]);
    }
  });

  it('shows the account of the other party only in its own hospital and record', async () => {
    const seesAccount = (context: Context, user: string) => attempt(context, 'SELECT 1 FROM users WHERE id = $1', [user]);
    const elsewhere: Context = { ...doctor, hospitalId: id.hospitalB };
    expect(await seesAccount(doctor, id.patientUser)).toBe(1);
    expect(await seesAccount(elsewhere, id.patientUser)).toBe(0);
    expect(await seesAccount({ scope: 'hospital', userId: id.doctorUser }, id.patientUser)).toBe(0);
    // The patient's side: with a doctor of a hospital that has no record of the patient, only the thread can show the account.
    const thread = randomUUID();
    expect(await seesAccount(patient, id.foreignUser)).toBe(0);
    await owner.query(
      `INSERT INTO conversations (id, kind, with_patient, patient_id, hospital_id, hospital_medical_record_id, updated_at)
       VALUES ($1, 'direct', true, $2, $3, $4, now())`,
      [thread, id.patient, id.hospitalA, id.record],
    );
    try {
      await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2), ($1, $3)', [
        thread, id.patientUser, id.foreignUser,
      ]);
      expect(await seesAccount(patient, id.foreignUser)).toBe(1);
      expect(await seesAccount({ ...patient, patientId: id.otherPatient }, id.foreignUser)).toBe(0);
    } finally {
      await owner.query('DELETE FROM conversations WHERE id = $1', [thread]);
    }
    // A conversation between colleagues shows its people, whatever the hospital.
    expect(await seesAccount({ ...colleague, hospitalId: id.hospitalB }, id.doctorUser)).toBe(1);
  });

  it('is opened by a party only', async () => {
    expect(await opens(patient, true)).toBe(1);
    expect(await opens(doctor, true)).toBe(1);
    expect(await opens(colleague, true)).toBe(DENIED);
    expect(await opens(otherPatient, true)).toBe(DENIED);
  });

  it('keeps a colleague thread about the patient away from the patient', async () => {
    expect(await seesThread(patient, id.internalThread)).toBe(0);
    expect(await seesMessages(patient, id.internalThread)).toBe(0);
    expect(await opens(patient, false)).toBe(DENIED);
    // Unchanged for the colleagues themselves.
    expect(await seesThread(colleague, id.internalThread)).toBe(1);
    expect(await writes(colleague, id.internalThread)).toBe(1);
    expect(await opens(colleague, false)).toBe(1);
  });

  it.each([
    ['the doctor’s role changes', "UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'reception') WHERE id = (SELECT user_id FROM doctors WHERE id = $1)", "UPDATE users SET role_id = (SELECT id FROM roles WHERE code = 'doctor') WHERE id = (SELECT user_id FROM doctors WHERE id = $1)"],
    ['the care relationship ends', 'UPDATE patient_doctor_assignments SET revoked_at = now() WHERE doctor_id = $1', 'UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE doctor_id = $1'],
    ['the employment ends', 'UPDATE doctor_employments SET ended_at = now() WHERE doctor_id = $1', 'UPDATE doctor_employments SET ended_at = NULL WHERE doctor_id = $1'],
  ])('closes when %s: the doctor loses it, the patient keeps the history', async (_name, change, undo) => {
    await whileChanged(change, undo, [id.doctor], async () => {
      expect(await seesThread(doctor, id.careThread)).toBe(0);
      expect(await seesMessages(doctor, id.careThread)).toBe(0);
      expect(await writes(doctor, id.careThread)).toBe(DENIED);
      expect(await seesMessages(patient, id.careThread)).toBe(2);
      expect(await writes(patient, id.careThread)).toBe(DENIED);
    });
    expect(await writes(patient, id.careThread)).toBe(1);
  });

  it.each([
    [
      'the doctor',
      `INSERT INTO user_permissions (user_id, permission_id, allowed) SELECT $1, id, false FROM permissions WHERE code = 'messages.send'`,
      'DELETE FROM user_permissions WHERE user_id = $1',
      id.doctorUser,
    ],
    [
      'every doctor',
      `DELETE FROM role_permissions WHERE permission_id = (SELECT id FROM permissions WHERE code = 'messages.send')
          AND role_id = (SELECT id FROM roles WHERE code = $1)`,
      `INSERT INTO role_permissions (role_id, permission_id) SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = $1 AND p.code = 'messages.send'`,
      'doctor',
    ],
  ])('takes no message while %s may not use messaging, and stays readable', async (_who, change, undo, param) => {
    await whileChanged(
      change,
      undo,
      [param],
      async () => {
        expect(await seesMessages(patient, id.careThread)).toBe(2);
        expect(await writes(patient, id.careThread)).toBe(DENIED);
        // Between colleagues the database asks for membership only, as before.
        expect(await writes(colleague, id.internalThread)).toBe(1);
      },
    );
    expect(await writes(patient, id.careThread)).toBe(1);
  });

  it('closes when the account is unlinked: the account loses it, nothing more is written', async () => {
    await whileChanged(
      'UPDATE patients SET user_id = NULL WHERE id = $1 AND $2::uuid IS NOT NULL',
      'UPDATE patients SET user_id = $2 WHERE id = $1',
      [id.patient, id.patientUser],
      async () => {
        expect(await seesMessages(patient, id.careThread)).toBe(0);
        expect(await writes(doctor, id.careThread)).toBe(DENIED);
        expect(await seesMessages(doctor, id.careThread)).toBe(2);
      },
    );
  });

  it('never changes what kind of thread it is, and needs a patient and a hospital', async () => {
    for (const thread of [id.careThread, id.internalThread]) {
      expect(
        await attempt({ scope: 'system' }, 'UPDATE conversations SET with_patient = NOT with_patient WHERE id = $1', [thread]),
      ).toBe('23514');
    }
    await expect(
      owner.query(`INSERT INTO conversations (kind, with_patient, patient_id, updated_at) VALUES ('direct', true, $1, now())`, [id.patient]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('a care thread belongs to one hospital and one patient', () => {
  it('is closed to the other hospital, also to an account that is a party', async () => {
    const elsewhere: Context = { ...doctor, hospitalId: id.hospitalB };
    const asAnotherPatient: Context = { ...patient, patientId: id.otherPatient };
    for (const context of [foreign, elsewhere, asAnotherPatient]) {
      expect(await seesThread(context, id.careThread)).toBe(0);
      expect(await seesMessages(context, id.careThread)).toBe(0);
      expect(await writes(context, id.careThread)).toBe(DENIED);
      expect(await joins(context, id.careThread, id.foreignUser)).toBe(DENIED);
      expect(await opens(context, true)).toBe(DENIED);
    }
  });

  it('stays with its hospital when the doctor moves and treats the patient at the new one', async () => {
    const [record, employment] = [randomUUID(), randomUUID()];
    const elsewhere: Context = { ...doctor, hospitalId: id.hospitalB };
    try {
      await owner.query('UPDATE patient_doctor_assignments SET revoked_at = now() WHERE doctor_employment_id = $1', [id.employment]);
      await owner.query('UPDATE doctor_employments SET ended_at = now() WHERE id = $1', [id.employment]);
      await owner.query('INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())', [
        employment, id.doctor, id.hospitalB,
      ]);
      await owner.query('INSERT INTO hospital_medical_records (id, patient_id, hospital_id, updated_at) VALUES ($1, $2, $3, now())', [
        record, id.patient, id.hospitalB,
      ]);
      await owner.query(
        `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id)
         VALUES ($1, $2, 'consulting', $3, $4, $5)`,
        [id.patient, id.doctor, id.hospitalB, record, employment],
      );
      expect(await seesThread(elsewhere, id.careThread)).toBe(0);
      expect(await seesMessages(elsewhere, id.careThread)).toBe(0);
      expect(await writes(elsewhere, id.careThread)).toBe(DENIED);
    } finally {
      await owner.query('DELETE FROM patient_doctor_assignments WHERE doctor_employment_id = $1', [employment]);
      await owner.query('DELETE FROM hospital_medical_records WHERE id = $1', [record]);
      await owner.query('DELETE FROM doctor_employments WHERE id = $1', [employment]);
      await owner.query('UPDATE doctor_employments SET ended_at = NULL WHERE id = $1', [id.employment]);
      await owner.query('UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE doctor_employment_id = $1', [id.employment]);
    }
    expect(await seesMessages(doctor, id.careThread)).toBe(2);
  });

  it('stays with its patient record when the account is linked to another one', async () => {
    const link = (patientId: string, user: string | null) =>
      owner.query('UPDATE patients SET user_id = $2 WHERE id = $1', [patientId, user]);
    const relinked: Context = { ...patient, patientId: id.otherPatient };
    await link(id.patient, null);
    await link(id.otherPatient, id.patientUser);
    try {
      expect(await seesThread(relinked, id.careThread)).toBe(0);
      expect(await seesMessages(relinked, id.careThread)).toBe(0);
      expect(await writes(relinked, id.careThread)).toBe(DENIED);
    } finally {
      await link(id.otherPatient, id.otherPatientUser);
      await link(id.patient, id.patientUser);
    }
    expect(await seesMessages(patient, id.careThread)).toBe(2);
  });

  it('keeps only their own seat for a doctor whose relationship ended', async () => {
    const flag = randomUUID();
    await owner.query(
      `INSERT INTO message_flags (id, message_id, category, source, excerpt, updated_at) VALUES ($1, $2, 'harassment_abuse', 'user', 'probe', now())`,
      [flag, id.patientMessage],
    );
    const seats = (context: Context) =>
      attempt(context, 'SELECT 1 FROM conversation_participants WHERE conversation_id = $1', [id.careThread]);
    const flags = (context: Context) => attempt(context, 'SELECT 1 FROM message_flags WHERE id = $1', [flag]);
    // No column is read, so that no read policy takes part.
    const blind = [
      'UPDATE conversations SET last_activity_at = now()',
      'UPDATE conversation_participants SET unread_count = 0',
      'UPDATE messages SET updated_at = now()',
    ];
    const touched = async () => {
      const counts: number[] = [];
      for (const sql of blind) counts.push(Number(await attempt(doctor, sql, [])));
      return counts;
    };
    try {
      expect(await seats(doctor)).toBe(2);
      expect(await flags(doctor)).toBe(1);
      const before = await touched();
      await whileChanged(
        'UPDATE patient_doctor_assignments SET revoked_at = now() WHERE doctor_id = $1',
        'UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE doctor_id = $1',
        [id.doctor],
        async () => {
          expect(await seats(doctor)).toBe(1);
          expect(await flags(doctor)).toBe(0);
          // The thread of colleagues about this patient closes as well.
          expect(await touched()).toEqual([0, 0, 0]);
          expect(before.every((count) => count > 0)).toBe(true);
        },
      );
    } finally {
      await owner.query('DELETE FROM message_flags WHERE id = $1', [flag]);
    }
  });

  it('is closed to both once the patient record is removed', async () => {
    await whileChanged(
      'UPDATE patients SET deleted_at = now() WHERE id = $1',
      'UPDATE patients SET deleted_at = NULL WHERE id = $1',
      [id.patient],
      async () => {
        for (const party of [patient, doctor]) {
          expect(await seesThread(party, id.careThread)).toBe(0);
          expect(await seesMessages(party, id.careThread)).toBe(0);
          expect(await writes(party, id.careThread)).toBe(DENIED);
        }
      },
    );
    expect(await seesMessages(doctor, id.careThread)).toBe(2);
  });

  it('is not read by platform administration, also with a content grant; other threads are', async () => {
    const granted = async (thread: string) => {
      const ref = `CAR-PC-${randomUUID().slice(0, 8)}`;
      await owner.query(
        `INSERT INTO communication_access_requests (conversation_id, requested_by, justification_category, reason, status,
                                                    approved_by, granted_at, expires_at, access_ref, updated_at)
         VALUES ($1, $2, 'safety_flag', 'Probe', 'approved', $3, now(), now() + interval '15 minutes', $4, now())`,
        [thread, id.foreignUser, id.consultantUser, ref],
      );
      try {
        return await seesMessages({ scope: 'platform', userId: id.foreignUser }, thread);
      } finally {
        await owner.query('DELETE FROM communication_access_requests WHERE access_ref = $1', [ref]);
      }
    };
    expect(await granted(id.internalThread)).toBe(1);
    expect(await granted(id.careThread)).toBe(0);
  });

  it('does not tell platform administration who takes part', async () => {
    const seats = (thread: string) =>
      attempt(platform, 'SELECT 1 FROM conversation_participants WHERE conversation_id = $1', [thread]);
    expect(await seats(id.careThread)).toBe(0);
    expect(await seats(id.internalThread)).toBeGreaterThan(0);
  });

  it('does not show platform administration its flags, which carry an excerpt', async () => {
    const [care, internal] = [randomUUID(), randomUUID()];
    const insert = `INSERT INTO message_flags (id, message_id, category, source, excerpt, updated_at) VALUES ($1, $2, 'harassment_abuse', 'user', 'probe', now())`;
    await owner.query(insert, [care, id.patientMessage]);
    await owner.query(insert, [internal, id.internalMessage]);
    try {
      const flag = (flagId: string) => attempt(platform, 'SELECT excerpt FROM message_flags WHERE id = $1', [flagId]);
      expect(await flag(care)).toBe(0);
      expect(await flag(internal)).toBe(1);
      expect(await attempt(platform, insert, [randomUUID(), id.message])).toBe(DENIED);
    } finally {
      await owner.query('DELETE FROM message_flags WHERE id = ANY($1::uuid[])', [[care, internal]]);
    }
  });

  it('carries no links, for any scope', async () => {
    const share = (context: Context, thread: string) =>
      attempt(context, `INSERT INTO conversation_shared_links (conversation_id, label, url) VALUES ($1, 'probe', 'https://probe.test')`, [thread]);
    for (const context of [doctor, patient, platform, system]) expect(await share(context, id.careThread)).toBe(DENIED);
    expect(await share(doctor, id.internalThread)).toBe(1);

    const [mine, kept] = [randomUUID(), randomUUID()];
    await owner.query(
      `INSERT INTO conversation_shared_links (id, conversation_id, label, url)
       VALUES ($1, $2, 'probe', 'https://probe.test'), ($3, $4, 'probe', 'https://probe.test')`,
      [mine, id.internalThread, kept, id.careThread],
    );
    try {
      for (const context of [doctor, system]) {
        expect(
          await attempt(context, 'UPDATE conversation_shared_links SET conversation_id = $1 WHERE id = $2', [id.careThread, mine]),
        ).toBe(DENIED);
      }
      for (const context of [doctor, patient, platform, system]) {
        expect(await attempt(context, 'SELECT 1 FROM conversation_shared_links WHERE id = $1', [kept])).toBe(0);
      }
    } finally {
      await owner.query('DELETE FROM conversation_shared_links WHERE id = ANY($1::uuid[])', [[mine, kept]]);
    }
  });

  it('carries no files, and keeps no text change after it closed', async () => {
    const attach = (context: Context, message: string) =>
      attempt(
        context,
        `INSERT INTO message_attachments (message_id, file_id, kind, name, size_bytes) VALUES ($1, $2, 'file', 'note.pdf', 10)`,
        [message, id.file],
      );
    expect(await attach(doctor, id.internalMessage)).toBe(1);
    expect(await attach(doctor, id.message)).toBe(DENIED);
    expect(await attach(doctor, id.patientMessage)).toBe(DENIED);
    expect(await attach(system, id.message)).toBe(DENIED);
    // Nor moved in from a thread that may have them.
    const moved = await probe(doctor, async (query) => {
      await query(
        `INSERT INTO message_attachments (message_id, file_id, kind, name, size_bytes) VALUES ($1, $2, 'file', 'note.pdf', 10)`,
        [id.internalMessage, id.file],
      );
      return query('UPDATE message_attachments SET message_id = $1 WHERE file_id = $2', [id.message, id.file]).then(
        (result) => result.rowCount,
        (error: { code?: string }) => error.code,
      );
    });
    expect(moved).toBe(DENIED);
    expect(
      await attempt(doctor, 'UPDATE messages SET conversation_id = $1 WHERE id = $2', [id.careThread, id.internalMessage]),
    ).toBe(DENIED);

    const edit = () => attempt(patient, "UPDATE messages SET body = 'changed' WHERE id = $1", [id.patientMessage]);
    expect(await edit()).toBe(1);
    await whileChanged(
      'UPDATE patient_doctor_assignments SET revoked_at = now() WHERE doctor_id = $1',
      'UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE doctor_id = $1',
      [id.doctor],
      async () => {
        expect(await edit()).toBe(DENIED);
        // Reading on is still recorded.
        expect(await attempt(patient, "UPDATE messages SET status = 'read' WHERE id = $1", [id.message])).toBe(1);
      },
    );
  });
});

describe('who treats whom', () => {
  const answer = (context: Context, sql: string, params: unknown[]) =>
    probe(context, async (query) => {
      try {
        return ((await query(sql, params)) as unknown as { rows: { v: boolean }[] }).rows[0]?.v;
      } catch (error) {
        return (error as { code?: string }).code;
      }
    });

  it('is not read by the runtime role', async () => {
    for (const context of [patient, doctor, foreign, otherPatient, platform, system]) {
      expect(await attempt(context, 'SELECT 1 FROM app_rls_private.care_team', [])).toBe(DENIED);
      for (const name of ['care_team_member', 'care_thread_party']) {
        // Undefined: these took any account, patient and hospital.
        expect(
          await answer(context, `SELECT app_rls.${name}($1::uuid, $2::uuid, $3::uuid) AS v`, [id.doctorUser, id.patient, id.hospitalA]),
          name,
        ).toBe('42883');
      }
    }
  });

  it('is answered about the caller only', async () => {
    const mayOpen = (context: Context) =>
      answer(context, 'SELECT app_rls.may_open_care_thread($1::uuid, $2::uuid) AS v', [id.patient, id.hospitalA]);
    expect(await mayOpen(patient)).toBe(true);
    expect(await mayOpen(doctor)).toBe(true);
    for (const context of [colleague, foreign, otherPatient, platform, system]) expect(await mayOpen(context)).toBe(false);
  });

  it('is not answered through a conversation the caller has no part in', async () => {
    const admits = (context: Context) =>
      answer(context, 'SELECT app_rls.care_thread_admits($1::uuid, $2::uuid) AS v', [id.careThread, id.doctorUser]);
    expect(await admits(patient)).toBe(true);
    for (const context of [colleague, foreign, otherPatient, platform]) expect(await admits(context)).toBe(false);
  });

  it('is not told by the helper of the policies about an account that is not in the conversation', async () => {
    const party = (about: Context, thread: string) =>
      answer(system, 'SELECT EXISTS (SELECT 1 FROM app_rls.readable_threads_ctx($1, $2::uuid, $3::uuid, $4::uuid, ARRAY[$5::uuid])) AS v', [
        about.scope, about.userId ?? null, about.hospitalId ?? null, about.patientId ?? null, thread,
      ]);
    expect(await party(doctor, id.careThread)).toBe(true);
    expect(await party(patient, id.careThread)).toBe(true);
    // The consultant is on the care team, and still gets the answer of a stranger.
    for (const about of [consultant, colleague, foreign, otherPatient, platform, system, { scope: 'hospital' } as Context]) {
      expect(await party(about, id.careThread)).toBe(false);
    }
    expect(await party(doctor, randomUUID())).toBe(false);
  });
});

describe('a context changed inside a statement', () => {
  /** Rows per driver row; from row 2 on `setting` holds `forged`. */
  const flipped = (context: Context, setting: string, genuine: string, forged: string, inner: string) =>
    probe(context, async (query) => {
      const result = (await query(
        `SELECT x.g, count(u.*)::int AS n
           FROM (SELECT g, set_config($1, CASE g WHEN 1 THEN $2 ELSE $3 END, true) AS s FROM generate_series(1, 2) g) x
           LEFT JOIN LATERAL (${inner} AND x.g > 0 AND x.s IS NOT NULL OFFSET 0) u ON true GROUP BY x.g ORDER BY x.g`,
        [setting, genuine, forged, id.careThread],
      )) as unknown as { rows: { n: number }[] };
      return result.rows.map((row) => row.n);
    });

  it('opens no care thread', async () => {
    const elsewhere: Context = { ...doctor, hospitalId: id.hospitalB };
    for (const inner of [
      'SELECT id FROM conversations WHERE id = $4::uuid',
      'SELECT id FROM messages WHERE conversation_id = $4::uuid',
      'SELECT user_id FROM conversation_participants WHERE conversation_id = $4::uuid AND user_id <> app_rls.current_user_id()',
    ]) {
      expect(await flipped(elsewhere, 'app.hospital_id', id.hospitalB, id.hospitalA, inner)).toEqual([0, 0]);
      expect(await flipped(colleague, 'app.user_id', id.colleagueUser, id.doctorUser, inner)).toEqual([0, 0]);
      expect(await flipped(colleague, 'app.scope', 'hospital', 'system', inner)).toEqual([0, 0]);
    }
  });
});

describe('a party changes only its own part of a care thread', () => {
  const parties = [
    { name: 'the patient', self: patient, other: doctor, own: id.patientMessage, theirs: id.message },
    { name: 'the doctor', self: doctor, other: patient, own: id.message, theirs: id.patientMessage },
  ] as const;

  it.each(parties)('$name writes as themselves', async ({ self, other }) => {
    const as = (author: string | null, kind = 'text') =>
      attempt(self, `INSERT INTO messages (conversation_id, author_id, kind, body, updated_at) VALUES ($1, $2, $3::message_kind, 'probe', now())`, [
        id.careThread, author, kind,
      ]);
    expect(await as(self.userId!)).toBe(1);
    expect(await as(other.userId!)).toBe(DENIED);
    expect(await as(null)).toBe(DENIED);
    expect(await as(self.userId!, 'system')).toBe(DENIED);
  });

  it.each(parties)('$name edits the text of their own message', async ({ self, other, own, theirs }) => {
    const set = (message: string, change: string, ...params: unknown[]) =>
      attempt(self, `UPDATE messages SET ${change} WHERE id = $1`, [message, ...params]);
    expect(await set(own, "body = 'fixed', edited_at = now()")).toBe(1);
    expect(await set(own, "status = 'failed'")).toBe(1);
    expect(await set(theirs, "body = 'fixed'")).toBe(DENIED);
    expect(await set(theirs, 'edited_at = now()')).toBe(DENIED);
    expect(await set(own, 'author_id = $2', other.userId)).toBe(DENIED);
    for (const message of [own, theirs]) {
      expect(await set(message, 'author_id = $2', randomUUID())).toBe(DENIED);
      expect(await set(message, 'author_id = NULL')).toBe(DENIED);
      expect(await set(message, "kind = 'system'")).toBe(DENIED);
      expect(await set(message, "sent_at = now() + interval '1 day'")).toBe(DENIED);
      expect(await set(message, 'deleted_at = now()')).toBe(DENIED);
      expect(await set(message, 'conversation_id = $2', id.internalThread)).toBe(DENIED);
    }
    expect(await attempt(self, 'DELETE FROM messages WHERE conversation_id = $1', [id.careThread])).toBe(0);
  });

  it.each(parties)('$name keeps the text that an edit of their own message replaces, and no other', async ({ self, other, own, theirs }) => {
    const keep = (context: Context, message: string, by: string | undefined, text?: string) =>
      attempt(
        context,
        `INSERT INTO message_revisions (message_id, body, replaced_by)
         SELECT $1, COALESCE($3, (SELECT body FROM messages WHERE id = $1)), $2`,
        [message, by, text ?? null],
      );
    expect(await keep(self, own, self.userId)).toBe(1);
    expect(await keep(self, theirs, self.userId)).toBe(DENIED);
    expect(await keep(self, theirs, other.userId)).toBe(DENIED);
    expect(await keep(self, own, other.userId)).toBe(DENIED);
    expect(await keep(self, own, undefined)).toBe(DENIED);
    expect(await keep(self, own, self.userId, 'never written')).toBe(DENIED);
    for (const context of [platform, system]) expect(await keep(context, own, self.userId, 'hello')).toBe(DENIED);

    // Nor after the conversation has closed: the text is final then.
    await whileChanged(
      'UPDATE patient_doctor_assignments SET revoked_at = now() WHERE doctor_id = $1',
      'UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE doctor_id = $1',
      [id.doctor],
      async () => expect(await keep(patient, id.patientMessage, patient.userId)).toBe(DENIED),
    );
  });

  it('lets nobody read, change or remove an earlier text', async () => {
    const revision = randomUUID();
    await owner.query('INSERT INTO message_revisions (id, message_id, body, replaced_by) VALUES ($1, $2, $3, $4)', [
      revision, id.patientMessage, 'before', id.patientUser,
    ]);
    try {
      for (const context of [patient, doctor, colleague, consultant, platform, system]) {
        for (const sql of [
          'SELECT 1 FROM message_revisions',
          `UPDATE message_revisions SET body = 'x'`,
          'DELETE FROM message_revisions',
        ]) {
          expect(await attempt(context, sql, []), sql).toBe(0);
        }
      }
      // The row goes with its message, and keeps its text when the account goes.
      expect(await attempt(system, 'DELETE FROM messages WHERE id = $1', [id.patientMessage])).toBe(1);
      await owner.query('BEGIN');
      await owner.query('UPDATE patients SET user_id = NULL WHERE id = $1', [id.patient]);
      await owner.query('DELETE FROM users WHERE id = $1', [id.patientUser]);
      const { rows } = await owner.query('SELECT body, replaced_by FROM message_revisions WHERE id = $1', [revision]);
      await owner.query('ROLLBACK');
      expect(rows).toEqual([{ body: 'before', replaced_by: null }]);
    } finally {
      await owner.query('DELETE FROM message_revisions WHERE id = $1', [revision]);
    }
  });

  it.each(parties)('$name marks what the other side wrote as delivered and read', async ({ self, own, theirs }) => {
    const mark = (message: string, status: string) =>
      attempt(self, 'UPDATE messages SET status = $2::message_status WHERE id = $1', [message, status]);
    expect(await mark(theirs, 'delivered')).toBe(1);
    expect(await mark(theirs, 'read')).toBe(1);
    expect(await mark(theirs, 'failed')).toBe(DENIED);
    expect(await mark(own, 'read')).toBe(DENIED);
    expect(await mark(own, 'sending')).toBe(DENIED);
  });

  it.each(parties)('$name files and reads their own copy, and counts up the other side’s unread messages', async ({ self, other }) => {
    const set = (user: string, change: string, ...params: unknown[]) =>
      attempt(self, `UPDATE conversation_participants SET ${change} WHERE conversation_id = $1 AND user_id = $2`, [
        id.careThread, user, ...params,
      ]);
    for (const change of ['unread_count = 0, last_read_at = now()', 'pinned = true, archived = true', "draft = 'later'"]) {
      expect(await set(self.userId!, change), change).toBe(1);
    }
    expect(await set(other.userId!, 'unread_count = unread_count + 1')).toBe(1);
    for (const change of ['archived = true', "draft = 'x'", 'last_read_at = now()', 'unread_count = unread_count + 5']) {
      expect(await set(other.userId!, change), change).toBe(DENIED);
    }
    for (const user of [self.userId!, other.userId!]) {
      expect(await set(user, 'user_id = $3', id.consultantUser)).toBe(DENIED);
      expect(await set(user, 'conversation_id = $3', id.internalThread)).toBe(DENIED);
      expect(await set(user, "joined_at = now() - interval '1 year'")).toBe(DENIED);
      expect(
        await attempt(self, 'DELETE FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2', [id.careThread, user]),
      ).toBe(0);
    }
  });

  it.each(parties)('$name moves the thread’s clock, and nothing else on the thread', async ({ self }) => {
    const set = (change: string) => attempt(self, `UPDATE conversations SET ${change} WHERE id = $1`, [id.careThread]);
    expect(await set('last_activity_at = now(), updated_at = now()')).toBe(1);
    for (const change of ['read_only = true', "topic = 'other'", 'deleted_at = now()']) {
      expect(await set(change), change).toBe(DENIED);
    }
    expect(await attempt(self, 'DELETE FROM conversations WHERE id = $1', [id.careThread])).toBe(0);
  });

  it('leaves a thread between colleagues as it was', async () => {
    const message = (change: string) => attempt(colleague, `UPDATE messages SET ${change} WHERE id = $1`, [id.internalMessage]);
    expect(await message("status = 'read'")).toBe(1);
    expect(await message("body = 'x'")).toBe(1);
    expect(await attempt(colleague, 'UPDATE conversations SET read_only = true WHERE id = $1', [id.internalThread])).toBe(1);
    expect(
      await attempt(colleague, 'UPDATE conversation_participants SET muted = true WHERE conversation_id = $1', [id.internalThread]),
    ).toBe(2);
    expect(
      await attempt(colleague, 'DELETE FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2', [
        id.internalThread, id.colleagueUser,
      ]),
    ).toBe(1);
  });

  it('leaves system jobs free: retention, closing a thread, removing an account', async () => {
    expect(await attempt(system, 'UPDATE conversations SET read_only = true WHERE id = $1', [id.careThread])).toBe(1);
    expect(await attempt(system, 'UPDATE conversation_participants SET unread_count = 0 WHERE conversation_id = $1', [id.careThread])).toBe(2);
    expect(await attempt(system, "UPDATE messages SET body = '' WHERE conversation_id = $1", [id.careThread])).toBe(2);
    expect(await attempt(system, 'DELETE FROM messages WHERE conversation_id = $1', [id.careThread])).toBe(2);
    expect(await attempt(system, 'DELETE FROM conversations WHERE id = $1', [id.careThread])).toBe(1);

    // The account goes, its message stays without an author, its row goes.
    await probe(system, async (query) => {
      await query('UPDATE patients SET user_id = NULL WHERE id = $1', [id.patient]);
      expect((await query('DELETE FROM users WHERE id = $1', [id.patientUser])).rowCount).toBe(1);
      expect((await query('SELECT 1 FROM messages WHERE id = $1 AND author_id IS NULL', [id.patientMessage])).rowCount).toBe(1);
      expect((await query('SELECT 1 FROM conversation_participants WHERE conversation_id = $1', [id.careThread])).rowCount).toBe(1);
    });
  });
});

describe('the rollback files', () => {
  const inner = (sql: string) => sql.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const read = (path: string) => inner(readFileSync(join(__dirname, '../prisma', path), 'utf8'));
  const down = (name: string) => read(`rollbacks/${name}.down.sql`);
  const up = (name: string) => read(`migrations/${name}/migration.sql`);
  const laterDown = async () => {
    // Nothing may be left that the release before cannot hold.
    for (const list of ['patients', 'hospital_patient_states']) await owner.query(`UPDATE ${list} SET risk_level = 'low'`);
    for (const name of [...LATER].reverse()) await owner.query(down(name));
  };
  const laterUp = async () => {
    for (const name of LATER) await owner.query(up(name));
  };
  /** Every function, grant and policy this suite is about, as the catalogue has it. */
  const catalogue = async () =>
    (
      await owner.query<{ line: string }>(
        `SELECT p.oid::regprocedure::text || ' ' || md5(pg_get_functiondef(p.oid)) || ' ' || has_function_privilege($1, p.oid, 'EXECUTE') AS line
           FROM pg_proc p WHERE p.pronamespace IN ('app_rls'::regnamespace, 'app_rls_private'::regnamespace, 'public'::regnamespace)
            AND (p.proname LIKE '%care_thread%' OR p.proname LIKE '%care_team%' OR p.proname LIKE 'is_conversation_participant%' OR p.proname LIKE 'readable_threads%'
                 OR p.proname LIKE 'identity_user_visible%')
         UNION ALL
         SELECT polrelid::regclass::text || ' ' || polname || ' ' || coalesce(pg_get_expr(polqual, polrelid), '-') || ' '
                || coalesce(pg_get_expr(polwithcheck, polrelid), '-') FROM pg_policy WHERE polname LIKE '%care_thread%'
         UNION ALL
         SELECT tgrelid::regclass::text || ' ' || tgname FROM pg_trigger WHERE tgname LIKE '%care_thread%'
         ORDER BY 1`,
        [ROLE],
      )
    ).rows.map((row) => row.line);
  const hasColumn = async () =>
    (
      await owner.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'conversations' AND column_name = 'with_patient'`,
      )
    ).rowCount;

  it('the second one keeps every message, puts back the first one’s rules and applies again', async () => {
    await owner.query('BEGIN');
    try {
      const after = await catalogue();
      const messages = 'SELECT count(*)::int AS n FROM messages';
      const count = (await owner.query<{ n: number }>(messages)).rows;
      await laterDown();
      await owner.query(down(SCOPE_MIGRATION));
      const before = await catalogue();
      expect(before).not.toEqual(after);
      expect((await owner.query<{ n: number }>(messages)).rows).toEqual(count);

      // What it leaves is what 20261231060000 makes.
      await owner.query('DELETE FROM conversations WHERE with_patient');
      await owner.query(down(MIGRATION));
      await owner.query(up(MIGRATION));
      expect(await catalogue()).toEqual(before);
      await owner.query(up(SCOPE_MIGRATION));
      await laterUp();
      expect(await catalogue()).toEqual(after);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('the first one refuses while a care thread exists, and otherwise rolls back and applies again', async () => {
    await expect(owner.query(down(MIGRATION))).rejects.toMatchObject({ code: '55000' });
    await owner.query('BEGIN');
    try {
      await laterDown();
      await owner.query('DELETE FROM conversations WHERE with_patient');
      // Not before the second one: its policies still use the first one's functions.
      await owner.query('SAVEPOINT order_of_rollbacks');
      await expect(owner.query(down(MIGRATION))).rejects.toMatchObject({ code: '2BP01' });
      await owner.query('ROLLBACK TO SAVEPOINT order_of_rollbacks');
      await owner.query(down(SCOPE_MIGRATION));
      await owner.query(down(MIGRATION));
      expect(await hasColumn()).toBe(0);
      await owner.query(up(MIGRATION));
      expect(await hasColumn()).toBe(1);
      await owner.query(up(SCOPE_MIGRATION));
      await laterUp();
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});
