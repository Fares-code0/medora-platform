/**
 * #203 (migration 20261231060000_patient_care_conversations): what the
 * database itself allows in a thread between a patient and a care team doctor.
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
  doctor: randomUUID(),
  colleague: randomUUID(),
  employment: randomUUID(),
  careThread: randomUUID(),
  internalThread: randomUUID(),
  message: randomUUID(),
};

const patient: Context = { scope: 'patient', patientId: id.patient, userId: id.patientUser };
const otherPatient: Context = { scope: 'patient', patientId: id.otherPatient, userId: id.otherPatientUser };
const doctor: Context = { scope: 'hospital', hospitalId: id.hospitalA, userId: id.doctorUser };
const colleague: Context = { scope: 'hospital', hospitalId: id.hospitalA, userId: id.colleagueUser };
const platform: Context = { scope: 'platform', userId: id.colleagueUser };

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
  ] as const) {
    await owner.query(
      `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id, status,
                          terms_accepted_at, privacy_accepted_at, updated_at)
       SELECT $1, $2, 'Care', 'Thread', 'Care Thread', $3, '+1 555 000 0000', r.id, 'active', now(), now(), now()
         FROM roles r WHERE r.code = $4`,
      [user, `usr_pc_${user.slice(0, 8)}`, `${user.slice(0, 8)}@rls-pc.e2e.test`, role],
    );
  }
  for (const [doctorId, user] of [[id.doctor, id.doctorUser], [id.colleague, id.colleagueUser]] as const) {
    await owner.query(
      `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone,
                            verification_status, practice_status, updated_at)
       VALUES ($1, $2, 'Dr Care', 'General', $3, $4, '+1 555 000 0002', 'verified', 'active', now())`,
      [doctorId, user, `LIC-PC-${doctorId.slice(0, 8)}`, `${doctorId.slice(0, 8)}@rls-pc.e2e.test`],
    );
  }
  await owner.query('INSERT INTO doctor_employments (id, doctor_id, hospital_id, updated_at) VALUES ($1, $2, $3, now()), ($4, $5, $3, now())', [
    id.employment, id.doctor, id.hospitalA, randomUUID(), id.colleague,
  ]);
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
  await owner.query(
    `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id)
     VALUES ($1, $2, 'primary', $3, $4, $5)`,
    [id.patient, id.doctor, id.hospitalA, id.record, id.employment],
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
      thread === id.careThread ? id.message : randomUUID(),
      thread,
      id.doctorUser,
    ]);
  }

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
      expect(await seesMessages(party, id.careThread)).toBe(1);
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
    ['the care relationship ends', 'UPDATE patient_doctor_assignments SET revoked_at = now() WHERE doctor_id = $1', 'UPDATE patient_doctor_assignments SET revoked_at = NULL WHERE doctor_id = $1'],
    ['the employment ends', 'UPDATE doctor_employments SET ended_at = now() WHERE doctor_id = $1', 'UPDATE doctor_employments SET ended_at = NULL WHERE doctor_id = $1'],
  ])('closes when %s: the doctor loses it, the patient keeps the history', async (_name, change, undo) => {
    await whileChanged(change, undo, [id.doctor], async () => {
      expect(await seesThread(doctor, id.careThread)).toBe(0);
      expect(await seesMessages(doctor, id.careThread)).toBe(0);
      expect(await writes(doctor, id.careThread)).toBe(DENIED);
      expect(await seesMessages(patient, id.careThread)).toBe(1);
      expect(await writes(patient, id.careThread)).toBe(DENIED);
    });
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
        expect(await seesMessages(doctor, id.careThread)).toBe(1);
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

describe('the rollback file', () => {
  const file = readFileSync(join(__dirname, '../prisma/rollbacks', `${MIGRATION}.down.sql`), 'utf8');
  const migration = readFileSync(join(__dirname, '../prisma/migrations', MIGRATION, 'migration.sql'), 'utf8');
  const inner = (sql: string) => sql.replace(/^BEGIN;$/m, '').replace(/^COMMIT;$/m, '');
  const hasColumn = async () =>
    (
      await owner.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'conversations' AND column_name = 'with_patient'`,
      )
    ).rowCount;

  it('refuses while a care thread exists, and otherwise rolls back and applies again', async () => {
    await expect(owner.query(inner(file))).rejects.toMatchObject({ code: '55000' });
    await owner.query('BEGIN');
    try {
      await owner.query('DELETE FROM conversations WHERE with_patient');
      await owner.query(inner(file));
      expect(await hasColumn()).toBe(0);
      await owner.query(inner(migration));
      expect(await hasColumn()).toBe(1);
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});
