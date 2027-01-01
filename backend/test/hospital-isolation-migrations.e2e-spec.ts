/**
 * Migrations 20261231100000_hospital_patient_isolation,
 * 20261231100100_staff_conversation_hospital,
 * 20261231100200_emergency_contact_hospital,
 * 20261231100300_notification_hospital, 20261231100400_hospital_notice,
 * 20261231100500_treating_doctor_assignment and
 * 20261231110500_removed_patient_per_hospital on a database that already has
 * rows, and their rollback files.
 *
 * In a throwaway database: all are rolled back, rows of the old shape are
 * written, and all are applied again as `prisma migrate deploy` would. Then:
 * nothing is lost, everything that has an answer gets it, nothing is guessed,
 * and the rollback refuses when the old shape cannot keep two hospitals apart.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

const PATIENTS = '20261231100000_hospital_patient_isolation';
const CONVERSATIONS = '20261231100100_staff_conversation_hospital';
const CONTACTS = '20261231100200_emergency_contact_hospital';
const PRIMARY = '20261231110200_emergency_contact_primary_replaced';
const NOTICES = '20261231100300_notification_hospital';
const HOSPITAL_NOTICES = '20261231100400_hospital_notice';
const CARE = '20261231100500_treating_doctor_assignment';
const REMOVED = '20261231110500_removed_patient_per_hospital';
const file = (path: string) => readFileSync(join(__dirname, '../prisma', path), 'utf8');

let isolated: IsolatedDatabase | undefined;
let owner: Client;
const warnings: string[] = [];

/** The file as an operator or `prisma migrate deploy` runs it: whole, with its own transaction. */
async function apply(sql: string): Promise<string> {
  try {
    await owner.query(sql);
    return 'done';
  } catch (error) {
    await owner.query('ROLLBACK');
    return (error as { code?: string }).code ?? 'unknown';
  }
}
const up = (name: string) => apply(file(`migrations/${name}/migration.sql`));
const down = (name: string) => apply(file(`rollbacks/${name}.down.sql`));

const FILTERED = `hisomig_${randomUUID().slice(0, 8)}`;
const A = randomUUID();
const B = randomUUID();
const conditions: string[] = [];
const doctors: Record<string, string> = {};

async function user(): Promise<string> {
  const id = randomUUID();
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id, status,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Up', 'Grade', 'Up Grade', $3, '+1 555 000 0000', r.id, 'active', now(), now(), now()
       FROM roles r WHERE r.code = 'doctor'`,
    [id, `usr_hm_${id.slice(0, 8)}`, `${id.slice(0, 8)}@hiso-mig.e2e.test`],
  );
  return id;
}

/** `spells`: hospital, first day and last day, counted in days before today. */
async function doctor(...spells: readonly (readonly [string, number, number | null])[]): Promise<string> {
  const account = await user();
  const id = (doctors[account] = randomUUID());
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Dr Upgrade', 'General', $3, $4, '+1 555 000 0002', now())`,
    [id, account, `LIC-HM-${id.slice(0, 8)}`, `${id.slice(0, 8)}@hiso-mig.e2e.test`],
  );
  for (const [hospital, from, to] of spells) await employ(id, hospital, from, to);
  return account;
}
const employ = (id: string, hospital: string, from: number, to: number | null) =>
  owner.query(
    `INSERT INTO doctor_employments (doctor_id, hospital_id, started_at, ended_at, updated_at)
     VALUES ($1, $2, now() - make_interval(days => $3), now() - make_interval(days => $4), now())`,
    [id, hospital, from, to],
  );

let count = 0;
async function patient(
  records: readonly (readonly [string, number])[],
  given: { status?: string; risk?: string; removed?: boolean } = {},
): Promise<string> {
  const id = randomUUID();
  count += 1;
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, status, risk_level, deleted_at, updated_at)
     VALUES ($1, $2, $3, 'Upgrade Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4, $5,
             CASE WHEN $6 THEN now() END, now())`,
    [id, `PT-HM${String(count)}`, `MRN-HM${String(count)}`, given.status ?? 'active', given.risk ?? 'low', given.removed ?? false],
  );
  for (const [hospital, days] of records) {
    await owner.query(
      `INSERT INTO hospital_medical_records (patient_id, hospital_id, created_at, updated_at)
       VALUES ($1, $2, now() - make_interval(days => $3), now())`,
      [id, hospital, days],
    );
  }
  return id;
}

const condition = (patientId: string, n: number, days: number, by: string | null) =>
  owner.query(
    `INSERT INTO patient_chronic_conditions (patient_id, condition_id, diagnosed_on, recorded_by, created_at)
     VALUES ($1, $2, '2020-02-02', $3, now() - make_interval(days => $4))`,
    [patientId, conditions[n], by, days],
  );

/** An emergency contact, written by `by` that many days ago. */
async function contact(patientId: string, days: number, by: string | null, given: { primary?: boolean; removed?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await owner.query(
    `INSERT INTO patient_emergency_contacts (id, patient_id, name, relationship, phone, is_primary, created_by, created_at, updated_at, deleted_at)
     VALUES ($1, $2, 'Next Of Kin', 'sister', '+1 555 000 0003', $3, $4, now() - make_interval(days => $5), '2026-01-01', CASE WHEN $6 THEN now() END)`,
    [id, patientId, given.primary ?? false, by, days, given.removed ?? false],
  );
  return id;
}
const contactHospital = async (id: string) => {
  const { rows } = await owner.query<{ h: string | null; same: boolean | null }>(
    `SELECT c.hospital_id AS h, r.hospital_id = c.hospital_id AND r.patient_id = c.patient_id AS same
       FROM patient_emergency_contacts c LEFT JOIN hospital_medical_records r ON r.id = c.hospital_medical_record_id WHERE c.id = $1`,
    [id],
  );
  const row = rows[0];
  return row?.h == null ? null : row.same === true ? (row.h === A ? 'A' : 'B') : 'another record';
};

async function conversation(days: number, members: readonly string[], about?: string): Promise<string> {
  const id = randomUUID();
  await owner.query(
    `INSERT INTO conversations (id, kind, topic, patient_id, hospital_id, hospital_medical_record_id, created_at, updated_at)
     SELECT $1, 'group', 'Upgrade', h.patient_id, h.hospital_id, h.id, now() - make_interval(days => $2), now()
       FROM (SELECT 1) one LEFT JOIN hospital_medical_records h ON h.patient_id = $3`,
    [id, days, about ?? null],
  );
  for (const member of members) {
    await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [id, member]);
  }
  await owner.query(`INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'kept', now())`, [id, members[0]]);
  return id;
}

/** Which hospitals show which conditions of the patient, after the migration. */
async function shown(patientId: string): Promise<string[]> {
  const { rows } = await owner.query<{ hospital: string; condition: string }>(
    `SELECT hospital_id AS hospital, condition_id AS condition FROM hospital_medical_record_conditions
      WHERE patient_id = $1 AND deleted_at IS NULL`,
    [patientId],
  );
  return rows.map((row) => `${row.hospital === A ? 'A' : 'B'}${String(conditions.indexOf(row.condition))}`).sort();
}
const states = async (patientId: string) =>
  (
    await owner.query<{ hospital: string; status: string; risk: string }>(
      `SELECT CASE hospital_id WHEN $2 THEN 'A' ELSE 'B' END AS hospital, status::text, risk_level::text AS risk
         FROM hospital_patient_states WHERE patient_id = $1 ORDER BY 1`,
      [patientId, A],
    )
  ).rows;
const hospitalOf = async (id: string) => {
  const { rows } = await owner.query<{ h: string | null }>('SELECT staff_hospital_id AS h FROM conversations WHERE id = $1', [id]);
  return rows[0]?.h === A ? 'A' : rows[0]?.h === B ? 'B' : (rows[0]?.h ?? null);
};
/** Every row of the old shape, in one value: neither migration nor a refused rollback may change it. */
const kept = async () =>
  (
    await owner.query<{ f: string }>(`SELECT md5(string_agg(t, '|' ORDER BY t)) AS f FROM (
       SELECT to_jsonb(p)::text AS t FROM patients p
       UNION ALL SELECT to_jsonb(c)::text FROM patient_chronic_conditions c
       UNION ALL SELECT (to_jsonb(c) - 'staff_hospital_id')::text FROM conversations c
       UNION ALL SELECT (to_jsonb(e) - 'hospital_id' - 'hospital_medical_record_id')::text FROM patient_emergency_contacts e
       UNION ALL SELECT (to_jsonb(h) - 'deleted_at')::text FROM hospital_medical_records h
       UNION ALL SELECT to_jsonb(cp)::text FROM conversation_participants cp
       UNION ALL SELECT to_jsonb(m)::text FROM messages m
       UNION ALL SELECT to_jsonb(a)::text FROM patient_doctor_assignments a
       UNION ALL SELECT to_jsonb(n)::text FROM notifications n) s`)
  ).rows[0]?.f;

/** `account` treats the patient, at `hospital` or, as in the oldest rows, at none that is known. */
const care = (patientId: string | undefined, account: string | undefined, hospital: string | null, ended = false) =>
  owner.query(
    `INSERT INTO patient_doctor_assignments (patient_id, doctor_id, role, hospital_id, hospital_medical_record_id, doctor_employment_id, revoked_at)
     SELECT $1::uuid, $2::uuid, 'consulting', h.hospital_id, h.id, e.id, CASE WHEN $4 THEN now() END
       FROM (SELECT 1) one
       LEFT JOIN hospital_medical_records h ON h.patient_id = $1::uuid AND h.hospital_id = $3::uuid
       LEFT JOIN doctor_employments e ON e.doctor_id = $2::uuid AND e.hospital_id = $3::uuid`,
    [patientId, doctors[account ?? ''], hospital, ended],
  );
const noticeOf = (recipient: string | undefined, hospital: string) =>
  owner.query(
    `INSERT INTO notifications (recipient_id, title, body, category, kind, sender, hospital_id) VALUES ($1, 'Summary', '3 open', 'laboratory', 'reminder', 'Medora', $2)`,
    [recipient, hospital],
  );

const p: Record<string, string> = {};
const c: Record<string, string> = {};
const e: Record<string, string> = {};
const who: Record<string, string> = {};
let before: string | undefined;

beforeAll(async () => {
  isolated = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'hisomig');
  owner = new Client({ connectionString: isolated.url });
  owner.on('notice', (notice) => {
    if (notice.severity === 'WARNING') warnings.push(notice.message ?? '');
  });
  await owner.connect();
  expect(await down(CARE)).toBe('done');
  expect(await down(HOSPITAL_NOTICES)).toBe('done');
  expect(await down(NOTICES)).toBe('done');
  expect(await down(CONTACTS)).toBe('done');
  expect(await down(CONVERSATIONS)).toBe('done');
  expect(await down(PATIENTS)).toBe('done');
  // Only the rows below: the seed has patients of its own.
  await owner.query('DELETE FROM patient_chronic_conditions');
  warnings.length = 0;

  for (const [id, name] of [[A, 'A'], [B, 'B']] as const) {
    await owner.query('INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())', [
      id, `hsp_hm_${id.slice(0, 8)}`, `Upgrade Hospital ${name}`,
    ]);
  }
  conditions.push(...(await owner.query<{ id: string }>('SELECT id FROM chronic_conditions ORDER BY name LIMIT 6')).rows.map((row) => row.id));

  who['a1'] = await doctor([A, 400, null]);
  who['a2'] = await doctor([A, 400, null]);
  who['moved'] = await doctor([A, 400, 100], [B, 99, null]);
  who['b1'] = await doctor([B, 400, null]);

  p['single'] = await patient([[A, 300]], { status: 'discharged', risk: 'high' });
  p['shared'] = await patient([[A, 300], [B, 200]], { status: 'critical', risk: 'critical' });
  p['removed'] = await patient([[A, 300], [B, 200]], { removed: true });
  // One record: that hospital's, whoever wrote it down.
  await condition(p['single'], 0, 250, null);
  // Two records: the hospital where the one who recorded it worked that day …
  await condition(p['shared'], 0, 150, who['a1']);
  await condition(p['shared'], 1, 150, who['b1']);
  await condition(p['shared'], 2, 50, who['moved']); // … which is B by then
  // … or, nobody known, the only record there was …
  await condition(p['shared'], 3, 250, null);
  // … or no answer.
  await condition(p['shared'], 4, 50, null);

  // The same answers for the contacts. Only one of a patient is primary yet.
  e['single'] = await contact(p['single'], 250, null, { primary: true });
  e['byA'] = await contact(p['shared'], 150, who['a1'], { primary: true });
  e['byB'] = await contact(p['shared'], 150, who['b1']);
  e['byMoved'] = await contact(p['shared'], 50, who['moved']);
  e['only'] = await contact(p['shared'], 250, null);
  e['nobody'] = await contact(p['shared'], 50, null);
  e['removed'] = await contact(p['shared'], 50, null, { removed: true });
  e['nowhere'] = await contact(await patient([]), 50, who['a1'], { primary: true });

  c['tagged'] = await conversation(200, [who['a1'], who['a2']], p['single']);
  c['together'] = await conversation(200, [who['a1'], who['a2']]);
  c['before'] = await conversation(200, [who['a1'], who['moved']]);
  c['after'] = await conversation(50, [who['b1'], who['moved']]);
  c['apart'] = await conversation(50, [who['a1'], who['b1']]);
  // Who is left worked at A, but somebody of B wrote in it.
  c['guest'] = await conversation(200, [who['a1'], who['a2'], who['b1']]);
  await owner.query('UPDATE messages SET author_id = $2 WHERE conversation_id = $1', [c['guest'], who['b1']]);
  await owner.query('UPDATE messages SET sent_at = created_at WHERE conversation_id = $1', [c['guest']]);
  await owner.query('DELETE FROM conversation_participants WHERE conversation_id = $1 AND user_id = $2', [c['guest'], who['b1']]);
  // B is all that these two have in common, but one of them worked at A that day.
  c['later'] = await conversation(200, [who['b1'], who['moved']]);

  // Notices: of each of the hospitals, and of none.
  await owner.query(
    `INSERT INTO notifications (recipient_id, title, body, category, kind, sender, patient_id, hospital_id, hospital_medical_record_id)
     SELECT $1, 'Notice', 'Body', 'laboratory', 'alert', 'Medora', h.patient_id, h.hospital_id, h.id
       FROM hospital_medical_records h WHERE h.patient_id = $2`,
    [who['moved'], p['shared']],
  );
  await owner.query(
    `INSERT INTO notifications (recipient_id, title, body, category, kind, sender) VALUES ($1, 'Notice', 'Body', 'system', 'alert', 'Medora')`,
    [who['moved']],
  );

  // The care of the old shape: one live row per patient and doctor, whatever the hospital, or none at all.
  await care(p['shared'], who['a1'], A);
  await care(p['shared'], who['moved'], B);
  await care(p['shared'], who['moved'], A, true);
  await care(p['single'], who['a2'], null);

  before = await kept();
  expect(await up(PATIENTS)).toBe('done');
  expect(await up(CONVERSATIONS)).toBe('done');
  expect(await up(CONTACTS)).toBe('done');
  expect(await up(NOTICES)).toBe('done');
  expect(await up(HOSPITAL_NOTICES)).toBe('done');
  expect(await up(CARE)).toBe('done');
  expect(await up(REMOVED)).toBe('done');
}, 240_000);

afterAll(async () => {
  await closeThenDrop(owner, isolated);
}, 60_000);

describe('the upgrade of a database with rows', () => {
  it('changes and loses no row that was there', async () => {
    expect(await kept()).toBe(before);
  });

  it('starts every hospital with the status and risk level that it showed', async () => {
    expect(await states(p['single']!)).toEqual([{ hospital: 'A', status: 'discharged', risk: 'high' }]);
    expect(await states(p['shared']!)).toEqual([
      { hospital: 'A', status: 'critical', risk: 'critical' },
      { hospital: 'B', status: 'critical', risk: 'critical' },
    ]);
    const { rows } = await owner.query(`SELECT 1 FROM hospital_medical_records h
      WHERE NOT EXISTS (SELECT 1 FROM hospital_patient_states s WHERE s.hospital_medical_record_id = h.id)`);
    expect(rows).toEqual([]);
  });

  it('takes a patient who was removed before off the list of every hospital, and nobody else', async () => {
    const { rows } = await owner.query<{ patient: string; hospital: string }>(
      `SELECT h.patient_id AS patient, CASE h.hospital_id WHEN $1 THEN 'A' ELSE 'B' END AS hospital
         FROM hospital_medical_records h JOIN patients p ON p.id = h.patient_id
        WHERE h.deleted_at IS NOT NULL AND h.deleted_at = p.deleted_at ORDER BY 2`,
      [A],
    );
    expect(rows.filter(({ patient: id }) => Object.values(p).includes(id))).toEqual([
      { patient: p['removed'], hospital: 'A' },
      { patient: p['removed'], hospital: 'B' },
    ]);
    const { rows: others } = await owner.query(
      'SELECT 1 FROM hospital_medical_records h JOIN patients p ON p.id = h.patient_id WHERE h.deleted_at IS NOT NULL AND p.deleted_at IS NULL',
    );
    expect(others).toEqual([]);
  });

  it('gives a condition to the hospital that the evidence names, and to no other', async () => {
    expect(await shown(p['single']!)).toEqual(['A0']);
    expect(await shown(p['shared']!)).toEqual(['A0', 'A3', 'B1', 'B2']);
    const { rows } = await owner.query('SELECT diagnosed_on::text, recorded_by FROM hospital_medical_record_conditions WHERE patient_id = $1 AND condition_id = $2', [
      p['shared'], conditions[0],
    ]);
    expect(rows).toEqual([{ diagnosed_on: '2020-02-02', recorded_by: who['a1'] }]);
  });

  it('gives an emergency contact to the hospital that the evidence names, and to no other', async () => {
    const found: Record<string, string | null> = {};
    for (const [name, contactId] of Object.entries(e)) found[name] = await contactHospital(contactId);
    expect(found).toEqual({ single: 'A', byA: 'A', byB: 'B', byMoved: 'B', only: 'A', nobody: null, removed: null, nowhere: null });
  });

  it('gives a conversation to the hospital of its patient, or where everybody in it worked', async () => {
    expect({
      tagged: await hospitalOf(c['tagged']!),
      together: await hospitalOf(c['together']!),
      before: await hospitalOf(c['before']!),
      after: await hospitalOf(c['after']!),
      apart: await hospitalOf(c['apart']!),
      later: await hospitalOf(c['later']!),
      guest: await hospitalOf(c['guest']!),
    }).toEqual({ tagged: 'A', together: 'A', before: 'A', after: 'B', apart: null, later: null, guest: null });
  });

  it('says how many rows it did not decide about, and the documented statements list and assign them', async () => {
    expect(warnings).toEqual([
      '1 chronic condition(s) belong to no hospital on the evidence and are shown to none',
      '3 conversation(s) between colleagues belong to no hospital on the evidence and are closed',
      '1 emergency contact(s) belong to no hospital on the evidence and are shown to none',
    ]);
    const doc = readFileSync(join(__dirname, '../../docs/multi-hospital/DATA_MODEL_CHANGES.md'), 'utf8');
    const [list = '', assign = ''] = [...doc.slice(doc.indexOf('**Rows without evidence.**')).matchAll(/```sql\n([\s\S]*?)```/g)].map((m) => m[1]);
    const statements = (sql: string) => sql.split(';').map((each) => each.trim()).filter((each) => each !== '');
    const [listConditions = '', listConversations = '', listContacts = ''] = statements(list);
    expect((await owner.query(listConditions)).rows).toMatchObject([{ patient_id: p['shared'], condition_id: conditions[4] }]);
    expect((await owner.query(listConversations)).rows).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: c['apart'] }), expect.objectContaining({ id: c['later'] })]),
    );

    expect((await owner.query<{ id: string }>(listContacts)).rows.map((row) => row.id).sort()).toEqual([e['nobody'], e['nowhere']].sort());

    const values: Record<string, string> = {
      patient: p['shared']!, condition: conditions[4]!, conversation: c['apart']!, contact: e['nobody']!, hospital: B,
    };
    await owner.query('BEGIN');
    try {
      for (const statement of statements(assign)) {
        const sql = statement.replace(/:(patient|condition|conversation|contact|hospital)\b/g, (_all, name: string) => `'${values[name] ?? ''}'`);
        expect((await owner.query(sql)).rowCount).toBe(1);
      }
      expect(await shown(p['shared']!)).toEqual(['A0', 'A3', 'B1', 'B2', 'B4']);
      expect(await hospitalOf(c['apart']!)).toBe('B');
      expect(await contactHospital(e['nobody']!)).toBe('B');
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('makes the release step fail while a row has no hospital, and changes nothing', async () => {
    const step = file('ops/rows-without-hospital.sql').replace(/^\\set .*$/m, ''); // for psql only
    expect(await apply(step)).toBe('55000');
    expect(await kept()).toBe(before);
    await owner.query(`CREATE ROLE ${FILTERED}; GRANT ${FILTERED} TO CURRENT_USER;
      GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${FILTERED}; SET ROLE ${FILTERED}`);
    try {
      expect(await apply(step)).toBe('42501'); // a role that would not see the rows does not get "none left"
    } finally {
      await owner.query(`RESET ROLE; DROP OWNED BY ${FILTERED}; DROP ROLE ${FILTERED}`);
    }
  });

  it('has the keys, indexes and policies of the new places', async () => {
    const { rows } = await owner.query<{ what: string }>(`
      SELECT conname::text AS what FROM pg_constraint WHERE convalidated AND conname IN
        ('hospital_patient_states_pkey', 'hospital_patient_states_record_fkey',
         'conversations_staff_hospital_id_fkey', 'conversations_staff_hospital_check',
         'patient_emergency_contacts_hospital_medical_record_fkey', 'patient_emergency_contacts_hospital_scope_pair_check',
         'notifications_hospital_id_fkey', 'notifications_hospital_scope_pair_check')
      UNION ALL SELECT relname FROM pg_class c JOIN pg_index i ON i.indexrelid = c.oid
        WHERE i.indisvalid AND relname LIKE 'patient_doctor_assignments_one_live%' OR i.indisvalid AND relname IN ('conversations_staff_hospital_idx', 'patient_emergency_contacts_hospital_scope_idx',
          'patient_emergency_contacts_one_primary', 'patient_emergency_contacts_legacy_one_primary', 'notifications_lab_order_idx', 'lab_orders_critical_idx')
      UNION ALL SELECT tablename || ' RLS' FROM pg_tables WHERE rowsecurity AND tablename = 'hospital_patient_states'
      UNION ALL SELECT tablename || '.' || policyname FROM pg_policies WHERE tablename = 'hospital_patient_states'
        OR (policyname IN ('notifications_own_hospital', 'notification_deliveries_own_hospital') AND permissive = 'RESTRICTIVE' AND cmd = 'ALL')
        OR (policyname LIKE 'patient_doctor_assignments_who_%' AND permissive = 'RESTRICTIVE')
      UNION ALL SELECT tgname FROM pg_trigger WHERE tgrelid = 'patient_doctor_assignments'::regclass AND tgenabled = 'O' AND tgname LIKE '%only_ends'
      ORDER BY 1`);
    expect(rows.map((row) => row.what).sort()).toEqual([
      'conversations_staff_hospital_check',
      'conversations_staff_hospital_id_fkey',
      'conversations_staff_hospital_idx',
      'hospital_patient_states RLS',
      'hospital_patient_states.hospital_patient_states_insert',
      'hospital_patient_states.hospital_patient_states_read',
      'hospital_patient_states.hospital_patient_states_update',
      'hospital_patient_states.signed_tenant_context',
      'hospital_patient_states_pkey',
      'hospital_patient_states_record_fkey',
      'lab_orders_critical_idx',
      'notification_deliveries.notification_deliveries_own_hospital',
      'notifications.notifications_own_hospital',
      'notifications_hospital_id_fkey',
      'notifications_hospital_scope_pair_check',
      'notifications_lab_order_idx',
      'patient_doctor_assignments.patient_doctor_assignments_who_assigns',
      'patient_doctor_assignments.patient_doctor_assignments_who_deletes',
      'patient_doctor_assignments.patient_doctor_assignments_who_ends',
      'patient_doctor_assignments_one_live_legacy_pair',
      'patient_doctor_assignments_one_live_legacy_primary',
      'patient_doctor_assignments_one_live_per_hospital',
      'patient_doctor_assignments_one_live_primary_per_hospital',
      'patient_doctor_assignments_only_ends',
      'patient_emergency_contacts_hospital_medical_record_fkey',
      'patient_emergency_contacts_hospital_scope_idx',
      'patient_emergency_contacts_hospital_scope_pair_check',
      'patient_emergency_contacts_legacy_one_primary',
      'patient_emergency_contacts_one_primary',
    ]);
  });

  it('gives a new record its own state with the defaults', async () => {
    await owner.query('BEGIN');
    try {
      await owner.query('INSERT INTO hospital_medical_records (patient_id, hospital_id, updated_at) VALUES ($1, $2, now())', [p['single'], B]);
      expect(await states(p['single']!)).toEqual([
        { hospital: 'A', status: 'discharged', risk: 'high' },
        { hospital: 'B', status: 'active', risk: 'low' },
      ]);
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});

describe('one primary contact per hospital', () => {
  it('lets each hospital name its own, and moves no contact to another', async () => {
    await owner.query('BEGIN');
    try {
      // A has a primary contact already; B names one too.
      expect((await owner.query('UPDATE patient_emergency_contacts SET is_primary = true WHERE id = $1', [e['byB']])).rowCount).toBe(1);
      for (const [contactId, code] of [[e['only'], '23505'], [e['byMoved'], '23505']]) {
        await owner.query('SAVEPOINT one');
        await expect(owner.query('UPDATE patient_emergency_contacts SET is_primary = true WHERE id = $1', [contactId])).rejects.toMatchObject({ code });
        await owner.query('ROLLBACK TO one');
      }
      const recordOf = async (hospital: string) =>
        (await owner.query<{ id: string }>('SELECT id FROM hospital_medical_records WHERE patient_id = $1 AND hospital_id = $2', [p['shared'], hospital])).rows[0]?.id;
      for (const [contactId, record, hospital] of [
        [e['byA'], await recordOf(B), B], // from one hospital to another
        [e['byA'], null, null], // back to all of them
        [e['nobody'], await recordOf(A), A], // assigned without its evidence
        [e['byA'], await recordOf(B), A], // the record of another hospital
      ]) {
        await owner.query('SAVEPOINT one');
        await expect(
          owner.query('UPDATE patient_emergency_contacts SET hospital_id = $2, hospital_medical_record_id = $3 WHERE id = $1', [contactId, hospital, record]),
        ).rejects.toMatchObject({ code: '23514' });
        await owner.query('ROLLBACK TO one');
      }
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});

describe('one live assignment per patient, doctor and hospital', () => {
  it('lets a doctor treat the patient at two hospitals, and at each of them once', async () => {
    await owner.query('BEGIN');
    try {
      // `moved` treats the shared patient at B already.
      expect((await care(p['shared'], who['moved'], A)).rowCount).toBe(1);
      for (const [patientId, account, hospital] of [
        [p['shared'], who['moved'], A],
        [p['shared'], who['moved'], B],
        [p['single'], who['a2'], null], // of no known hospital: the old rule
      ] as const) {
        await owner.query('SAVEPOINT one');
        await expect(care(patientId, account, hospital)).rejects.toMatchObject({ code: '23505' });
        await owner.query('ROLLBACK TO one');
      }
      // An ended one is no obstacle.
      expect((await care(p['shared'], who['moved'], A, true)).rowCount).toBe(1);
    } finally {
      await owner.query('ROLLBACK');
    }
  });
});

describe('the rollback', () => {
  /** What the database has while it still has the first two migrations. */
  const installed = async () =>
    (
      await owner.query<{ s: boolean; c: boolean }>(
        `SELECT to_regclass('hospital_patient_states') IS NOT NULL AS s,
                EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'conversations' AND column_name = 'staff_hospital_id') AS c`,
      )
    ).rows[0];

  /** The rollback is refused while `sql` is in force, and leaves everything as it was. */
  async function refuses(name: string, sql: string, undo: string, params: unknown[]): Promise<void> {
    await owner.query(sql, params);
    const rows = await kept();
    try {
      expect(await down(name)).toBe('55000');
      expect(await installed()).toEqual({ s: true, c: true });
      expect(await kept()).toBe(rows);
    } finally {
      await owner.query(undo, params);
    }
  }

  it('refuses while a doctor treats a patient at two hospitals, and applies again', async () => {
    await care(p['shared'], who['moved'], A);
    const rows = await kept();
    expect(await down(CARE)).toBe('55000');
    expect(await kept()).toBe(rows);
    await owner.query('DELETE FROM patient_doctor_assignments WHERE patient_id = $1 AND doctor_id = $2 AND hospital_id = $3 AND revoked_at IS NULL', [
      p['shared'], doctors[who['moved']!], A,
    ]);
    expect(await down(CARE)).toBe('done');
    await expect(care(p['shared'], who['moved'], A)).rejects.toMatchObject({ code: '23505' });
    expect(await up(CARE)).toBe('done');
    expect(await kept()).toBe(before);
  });

  it('refuses while there is a notice of a hospital about no patient, and applies again', async () => {
    await noticeOf(who['a1'], A);
    const rows = await kept();
    expect(await down(HOSPITAL_NOTICES)).toBe('55000');
    expect(await kept()).toBe(rows);
    await owner.query('DELETE FROM notifications WHERE hospital_id IS NOT NULL AND hospital_medical_record_id IS NULL');
    expect(await down(HOSPITAL_NOTICES)).toBe('done');
    await expect(noticeOf(who['a1'], A)).rejects.toMatchObject({ code: '23514' });
    expect(await up(HOSPITAL_NOTICES)).toBe('done');
    expect(await kept()).toBe(before);
  });

  it('refuses while a notice would be shown again to somebody who left', async () => {
    const rules = async () =>
      (await owner.query(`SELECT 1 FROM pg_policies WHERE policyname IN ('notifications_own_hospital', 'notification_deliveries_own_hospital')`)).rowCount;
    const rows = await kept();
    expect(await down(NOTICES)).toBe('55000');
    expect(await rules()).toBe(2);
    expect(await kept()).toBe(rows);
    // Decided: what hospital A told them goes. The notice of B, where they work, and that of no hospital stay.
    expect((await owner.query('DELETE FROM notifications WHERE recipient_id = $1 AND hospital_id = $2', [who['moved'], A])).rowCount).toBe(1);
    const left = await kept();
    // A suspended account that still works there is no reason to refuse.
    await owner.query(`UPDATE users SET status = 'suspended' WHERE id = $1`, [who['moved']]);
    try {
      expect(await down(NOTICES)).toBe('done');
    } finally {
      await owner.query(`UPDATE users SET status = 'active' WHERE id = $1`, [who['moved']]);
    }
    expect(await rules()).toBe(0);
    expect(await kept()).toBe(left);
    // It stays installed: the older files below do not need it gone.
    expect(await up(NOTICES)).toBe('done');
    expect(await rules()).toBe(2);
    expect(await kept()).toBe(left);
  });

  it('refuses while a removed primary contact was replaced, and applies again (#574)', async () => {
    const someone = await patient([[A, 30]]);
    const rows = await kept();
    expect(await down(PRIMARY)).toBe('done');
    const [removed, next] = [randomUUID(), randomUUID()];
    const add = (id: string) =>
      owner.query(
        `INSERT INTO patient_emergency_contacts (id, patient_id, name, relationship, phone, is_primary, hospital_id, hospital_medical_record_id, updated_at)
         SELECT $1, h.patient_id, 'Next', 'brother', '+1 555 000 0005', true, h.hospital_id, h.id, now()
           FROM hospital_medical_records h WHERE h.patient_id = $2 AND h.hospital_id = $3`,
        [id, someone, A],
      );
    await add(removed);
    await owner.query('UPDATE patient_emergency_contacts SET deleted_at = now() WHERE id = $1', [removed]);
    await expect(add(next)).rejects.toMatchObject({ code: '23505' }); // the fault
    expect(await up(PRIMARY)).toBe('done');
    await add(next);
    await expect(add(randomUUID())).rejects.toMatchObject({ code: '23505' }); // never two in force
    expect(await down(PRIMARY)).toBe('55000');
    await owner.query('DELETE FROM patient_emergency_contacts WHERE id = ANY($1)', [[removed, next]]);
    expect(await down(PRIMARY)).toBe('done');
    expect(await up(PRIMARY)).toBe('done');
    expect(await kept()).toBe(rows);
  });

  it('refuses while a hospital would read the contacts of another, or a patient has two primary ones', async () => {
    const still = async () =>
      (await owner.query(`SELECT 1 FROM information_schema.columns WHERE table_name = 'patient_emergency_contacts' AND column_name = 'hospital_id'`)).rowCount;
    const rows = await kept();
    expect(await down(CONTACTS)).toBe('55000');
    expect(await still()).toBe(1);
    expect(await kept()).toBe(rows);
    // Decided: the contacts of the shared patient are kept elsewhere.
    await owner.query('DELETE FROM patient_emergency_contacts WHERE patient_id = $1 AND hospital_id IS NOT NULL', [p['shared']]);
    // Those of no hospital would be shown to both.
    expect(await down(CONTACTS)).toBe('55000');
    await owner.query('DELETE FROM patient_emergency_contacts WHERE patient_id = $1', [p['shared']]);

    // A contact from before, and one of the hospital that opened a record since.
    const { rows: later } = await owner.query<{ id: string; patient: string }>(
      `INSERT INTO hospital_medical_records (patient_id, hospital_id, updated_at)
       SELECT patient_id, $2, now() FROM patient_emergency_contacts WHERE id = $1 RETURNING id, patient_id AS patient`,
      [e['nowhere'], A],
    );
    const second = randomUUID();
    await owner.query(
      `INSERT INTO patient_emergency_contacts (id, patient_id, name, relationship, phone, is_primary, hospital_id, hospital_medical_record_id, updated_at)
       VALUES ($1, $2, 'Second', 'brother', '+1 555 000 0004', true, $3, $4, now())`,
      [second, later[0]!.patient, A, later[0]!.id],
    );
    expect(await down(CONTACTS)).toBe('55000');
    expect(await still()).toBe(1);
    await owner.query('UPDATE patient_emergency_contacts SET is_primary = false WHERE id = $1', [second]);

    const before = await kept();
    expect(await down(CONTACTS)).toBe('done');
    expect(await still()).toBe(0);
    expect(await up(CONTACTS)).toBe('done');
    expect(await down(CONTACTS)).toBe('done');
    expect(await kept()).toBe(before);
  });

  it('refuses while a conversation would open again to somebody who left, or belongs nowhere', async () => {
    // `before` has a member who moved, and `apart` has no hospital.
    expect(await down(CONVERSATIONS)).toBe('55000');
    await owner.query('UPDATE conversations SET staff_hospital_id = $1 WHERE id = $2', [B, c['apart']]);
    expect(await down(CONVERSATIONS)).toBe('55000');
    expect(await installed()).toEqual({ s: true, c: true });
    // The privacy owner decided: those two conversations are archived elsewhere.
    await owner.query('DELETE FROM conversations WHERE id = ANY($1)', [[c['apart'], c['before'], c['later'], c['guest']]]);
  });

  it('refuses while one hospital would read the condition of another', async () => {
    // Each has conditions of its own, and one belongs to neither.
    expect(await down(PATIENTS)).toBe('55000');
    // The clinicians decided: both hospitals have all of them.
    await owner.query(
      `INSERT INTO hospital_medical_record_conditions (hospital_medical_record_id, hospital_id, patient_id, condition_id)
       SELECT h.id, h.hospital_id, h.patient_id, o.condition_id
         FROM hospital_medical_records h JOIN patient_chronic_conditions o USING (patient_id)
        WHERE h.patient_id = $1 ON CONFLICT DO NOTHING`,
      [p['shared']],
    );
    // A hospital that opens a record afterwards does not have it.
    const [single, b] = [p['single'], B];
    await refuses(
      PATIENTS,
      'INSERT INTO hospital_medical_records (patient_id, hospital_id, updated_at) VALUES ($1, $2, now())',
      'DELETE FROM hospital_medical_records WHERE patient_id = $1 AND hospital_id = $2',
      [single, b],
    );
    // An old condition that nobody was known to have recorded: both hospitals
    // took it back, so it may go. While only one of them did, it may be the
    // other's only trace, and stays.
    const old = await patient([[A, 30], [B, 20]]);
    await condition(old, 4, 10, null);
    const takeBack = `INSERT INTO hospital_medical_record_conditions (hospital_medical_record_id, hospital_id, patient_id, condition_id, deleted_at)
       SELECT id, hospital_id, patient_id, '${conditions[4] ?? ''}', now() FROM hospital_medical_records WHERE patient_id = $1 AND hospital_id = $2`;
    await owner.query(takeBack, [old, A]);
    await owner.query(takeBack, [old, B]);
    await refuses(
      PATIENTS,
      'DELETE FROM hospital_medical_record_conditions WHERE patient_id = $1 AND hospital_id = $2',
      takeBack,
      [old, B],
    );
  });

  it('refuses while the hospitals of a patient disagree', async () => {
    const shared = [p['shared'], B];
    await refuses(
      PATIENTS,
      `UPDATE hospital_patient_states SET risk_level = 'low' WHERE patient_id = $1 AND hospital_id = $2`,
      `UPDATE hospital_patient_states SET risk_level = 'critical' WHERE patient_id = $1 AND hospital_id = $2`,
      shared,
    );
    await refuses(
      PATIENTS,
      'UPDATE hospital_medical_records SET deleted_at = now() WHERE patient_id = $1 AND hospital_id = $2',
      'UPDATE hospital_medical_records SET deleted_at = NULL WHERE patient_id = $1 AND hospital_id = $2',
      shared,
    );
    await refuses(
      PATIENTS,
      `INSERT INTO hospital_medical_record_conditions (hospital_medical_record_id, hospital_id, patient_id, condition_id)
       SELECT id, hospital_id, patient_id, '${conditions[5] ?? ''}' FROM hospital_medical_records WHERE patient_id = $1 AND hospital_id = $2`,
      `DELETE FROM hospital_medical_record_conditions WHERE patient_id = $1 AND hospital_id = $2 AND condition_id = '${conditions[5] ?? ''}'`,
      shared,
    );
  });

  it('gives the values back where the hospitals agree, and applies again to the same result', async () => {
    await owner.query(`UPDATE hospital_patient_states SET status = 'follow-up', risk_level = 'medium' WHERE patient_id = $1`, [p['shared']]);
    await owner.query('UPDATE hospital_medical_records SET deleted_at = now() WHERE patient_id = $1', [p['single']]);
    // Both took this one back: it does not return, now or later.
    await owner.query('UPDATE hospital_medical_record_conditions SET deleted_at = now() WHERE patient_id = $1 AND condition_id = $2', [
      p['shared'], conditions[1],
    ]);

    expect(await down(CONVERSATIONS)).toBe('done');
    expect(await down(PATIENTS)).toBe('done');
    expect(await installed()).toEqual({ s: false, c: false });
    const { rows } = await owner.query('SELECT status::text, risk_level::text, deleted_at IS NOT NULL AS removed FROM patients WHERE id = ANY($1) ORDER BY 3', [
      [p['shared'], p['single']],
    ]);
    expect(rows).toEqual([
      { status: 'follow-up', risk_level: 'medium', removed: false },
      { status: 'discharged', risk_level: 'high', removed: true },
    ]);

    expect(await up(PATIENTS)).toBe('done');
    expect(await up(CONVERSATIONS)).toBe('done');
    expect(await up(CONTACTS)).toBe('done');
    expect(await up(REMOVED)).toBe('done');
    const still = await owner.query('SELECT deleted_at IS NOT NULL AS removed FROM hospital_medical_records WHERE patient_id = $1', [p['single']]);
    expect(still.rows).toEqual([{ removed: true }]);
    expect(await contactHospital(e['single']!)).toBe('A');
    expect(await states(p['shared']!)).toEqual([
      { hospital: 'A', status: 'follow-up', risk: 'medium' },
      { hospital: 'B', status: 'follow-up', risk: 'medium' },
    ]);
    expect(await shown(p['shared']!)).toEqual(['A0', 'A2', 'A3', 'A4', 'B0', 'B2', 'B3', 'B4']);
    expect(await hospitalOf(c['together']!)).toBe('A');
    expect(await hospitalOf(c['after']!)).toBe('B');
  });
});
