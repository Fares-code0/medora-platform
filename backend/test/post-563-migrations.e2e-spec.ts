/**
 * Migrations 20270102100000 to 20270102100500 on a database that already has
 * rows, and the rollback files of those that have one.
 *
 * In a throwaway database, like `hospital-isolation-migrations.e2e-spec.ts`:
 * rolled back, rows of the old shape written, applied again. Then: no note and
 * no risk level is lost, nothing is guessed, every older row is in the account
 * once, and a person's decision does what it says and no more.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

const RISK = '20270102100100_assessed_risk_and_hospital_notes';
const THREADS = '20270102100200_staff_conversation_patient_care';
const LEGACY = '20270102100300_legacy_record_decisions';
const REMOVAL = '20270102100400_removal_keeps_critical_results';
const NOTICES = '20270102100500_notice_hospital_from_its_row';
const file = (path: string) => readFileSync(join(__dirname, '../prisma', path), 'utf8');
const STEP = file('ops/rows-without-hospital.sql').replace(/^\\set .*$/m, ''); // for psql only

let isolated: IsolatedDatabase | undefined;
let owner: Client;
const warnings: string[] = [];

/** Whole, with its own transaction. Answers `done` or the SQLSTATE of the refusal. */
async function apply(sql: string, values?: unknown[]): Promise<string> {
  try {
    await (values === undefined ? owner.query(sql) : owner.query(sql, values));
    return 'done';
  } catch (error) {
    await owner.query('ROLLBACK');
    return (error as { code?: string }).code ?? String(error);
  }
}
const up = (name: string) => apply(file(`migrations/${name}/migration.sql`));
const down = (name: string) => apply(file(`rollbacks/${name}.down.sql`));
const one = async <T>(sql: string, values: unknown[] = []): Promise<T> => {
  const { rows } = await owner.query<{ v: T }>(sql, values);
  return rows[0]?.v as T;
};

const A = randomUUID();
const B = randomUUID();
const FILTERED = `p563_${randomUUID().slice(0, 8)}`;
let serial = 0;

async function doctor(hospital: string): Promise<{ user: string; doctor: string }> {
  const [user, id] = [randomUUID(), randomUUID()];
  await owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id, status,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Up', 'Grade', 'Up Grade', $3, '+1 555 000 0000', r.id, 'active', now(), now(), now()
       FROM roles r WHERE r.code = 'doctor'`,
    [user, `usr_pm_${user.slice(0, 8)}`, `${user.slice(0, 8)}@post563.e2e.test`],
  );
  await owner.query(
    `INSERT INTO doctors (id, user_id, full_name, specialty, license_number, contact_email, contact_phone, updated_at)
     VALUES ($1, $2, 'Dr Upgrade', 'General', $3, $4, '+1 555 000 0002', now())`,
    [id, user, `LIC-PM-${id.slice(0, 8)}`, `${id.slice(0, 8)}@post563.e2e.test`],
  );
  await owner.query(
    `INSERT INTO doctor_employments (doctor_id, hospital_id, started_at, updated_at) VALUES ($1, $2, now() - interval '400 days', now())`,
    [id, hospital],
  );
  return { user, doctor: id };
}

/** `since`: when the patient was registered. `opened`: when the records were, as an interval after that. */
async function patient(
  hospitals: readonly string[],
  risk: string,
  note: string | null,
  since = '300 days',
  opened = '20 milliseconds',
): Promise<string> {
  const id = randomUUID();
  serial += 1;
  await owner.query(
    `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, risk_level, medical_notes, created_at, updated_at)
     VALUES ($1, $2, $3, 'Upgrade Patient', '1980-01-01', 'female', 'O+', '+1 555 000 0001', $4::risk_level, $5, now() - $6::interval, '2026-05-05')`,
    [id, `PT-PM${String(serial)}`, `MRN-PM${String(serial)}`, risk, note, since],
  );
  for (const hospital of hospitals) {
    await owner.query(
      `INSERT INTO hospital_medical_records (patient_id, hospital_id, created_at, updated_at)
       SELECT id, $2, created_at + $3::interval, now() FROM patients WHERE id = $1`,
      [id, hospital, opened],
    );
  }
  await owner.query(`UPDATE hospital_patient_states SET risk_level = $2::risk_level WHERE patient_id = $1`, [id, risk]);
  return id;
}

async function contact(patientId: string, primary: boolean, removed = false): Promise<string> {
  const id = randomUUID();
  await owner.query(
    `INSERT INTO patient_emergency_contacts (id, patient_id, name, relationship, phone, is_primary, updated_at, deleted_at)
     VALUES ($1, $2, 'Next Of Kin', 'sister', '+1 555 000 0003', $3, now(), CASE WHEN $4 THEN now() END)`,
    [id, patientId, primary, removed],
  );
  return id;
}

async function conversation(members: readonly string[], about: string | null = null): Promise<string> {
  const id = randomUUID();
  await owner.query(`INSERT INTO conversations (id, kind, topic, patient_id, updated_at) VALUES ($1, 'group', 'Upgrade', $2, now())`, [id, about]);
  for (const member of members) {
    await owner.query('INSERT INTO conversation_participants (conversation_id, user_id) VALUES ($1, $2)', [id, member]);
  }
  await owner.query(`INSERT INTO messages (conversation_id, author_id, body, updated_at) VALUES ($1, $2, 'kept', now())`, [id, members[0]]);
  return id;
}

const states = async (id: string) =>
  (
    await owner.query<{ hospital: string; risk: string; at: Date | null; by: string | null; note: string | null }>(
      `SELECT CASE hospital_id WHEN $2 THEN 'A' ELSE 'B' END AS hospital, risk_level::text AS risk,
              risk_assessed_at AS at, risk_assessed_by AS by, medical_notes AS note
         FROM hospital_patient_states WHERE patient_id = $1 ORDER BY 1`,
      [id, A],
    )
  ).rows;
const stateOf = (source: string, key: string) =>
  one<string>('SELECT state AS v FROM app_rls_private.legacy_records WHERE source = $1 AND row_key = $2', [source, key]);
const assign = (source: string, key: string, hospital: string, reason = 'seen in the paper file') =>
  apply('SELECT app_rls_private.assign_legacy_record($1, $2, $3, $4, $5, $6)', [source, key, hospital, 'Test Person', 'records office', reason]);
const leave = (source: string, key: string) =>
  apply('SELECT app_rls_private.leave_legacy_record($1, $2, $3, $4, $5)', [source, key, 'Test Person', 'records office', 'no evidence']);

const withdraw = (key: string, reason = 'it was the other hospital') =>
  apply('SELECT app_rls_private.withdraw_legacy_conversation($1, $2, $3, $4)', [key, 'Test Person', 'privacy office', reason]);
const staffHospital = (id: string) => one<string | null>('SELECT staff_hospital_id AS v FROM conversations WHERE id = $1', [id]);

const p: Record<string, string> = {};
const c: Record<string, string> = {};
let condition: string;
let thread: string;
let about: string;
let notice: string;
let stateVersion: Date;
let inA: { user: string; doctor: string };
let inB: { user: string; doctor: string };

/** What the migrations must leave as it is. */
const kept = () =>
  one<string>(`SELECT md5(string_agg(t, '|' ORDER BY t)) AS v FROM (
     SELECT (to_jsonb(p) - 'medical_notes')::text AS t FROM patients p
     UNION ALL SELECT (to_jsonb(s) - 'medical_notes' - 'risk_assessed_at' - 'risk_assessed_by')::text FROM hospital_patient_states s
     UNION ALL SELECT to_jsonb(k)::text FROM patient_chronic_conditions k
     UNION ALL SELECT to_jsonb(e)::text FROM patient_emergency_contacts e
     UNION ALL SELECT to_jsonb(v)::text FROM conversations v
     UNION ALL SELECT to_jsonb(cp)::text FROM conversation_participants cp
     UNION ALL SELECT to_jsonb(m)::text FROM messages m
     UNION ALL SELECT (to_jsonb(n) - 'hospital_id' - 'hospital_medical_record_id' - 'patient_id')::text FROM notifications n) s`);
let before: string;

beforeAll(async () => {
  isolated = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'post563');
  owner = new Client({ connectionString: isolated.url });
  owner.on('notice', (message) => {
    if (message.severity === 'WARNING') warnings.push(message.message ?? '');
  });
  await owner.connect();
  // Anything nobody assessed would hold the rollback back (tested below).
  await owner.query(`UPDATE hospital_patient_states SET risk_level = 'low' WHERE risk_level = 'not_assessed'`);
  await owner.query(`UPDATE patients SET risk_level = 'low' WHERE risk_level = 'not_assessed'`);
  for (const name of [REMOVAL, LEGACY, THREADS, RISK]) expect(await down(name), name).toBe('done');

  for (const [id, name] of [[A, 'A'], [B, 'B']] as const) {
    await owner.query('INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())', [
      id, `hsp_pm_${id.slice(0, 8)}`, `Upgrade Hospital ${name}`,
    ]);
  }
  condition = await one<string>('SELECT id AS v FROM chronic_conditions ORDER BY name LIMIT 1');
  [inA, inB] = [await doctor(A), await doctor(B)];

  p['single'] = await patient([A], 'high', 'Note of the only hospital');
  p['shared'] = await patient([A, B], 'low', 'Note that two hospitals overwrote');
  p['nowhere'] = await patient([], 'low', 'Note without a hospital');
  // Written at A before hospitals had records; the patient then booked at B, which opened the only record there is.
  p['later'] = await patient([B], 'low', 'Note written at hospital A', '400 days', '390 days');
  p['minute'] = await patient([B], 'low', 'Note from the minute before', '400 days', '1 minute');
  p['plain'] = await patient([A], 'medium', '  ');
  await owner.query(
    `INSERT INTO patient_chronic_conditions (patient_id, condition_id, created_at) VALUES ($1, $3, now()), ($2, $3, now())`,
    [p['shared'], p['nowhere'], condition],
  );
  c['waiting'] = await contact(p['shared'], true);
  c['removed'] = await contact(p['shared'], false, true);
  c['nowhere'] = await contact(p['nowhere'], true);
  thread = await conversation([inA.user, inB.user]);
  about = await conversation([inA.user, inB.user], p['single']);

  // A notice from before the hospital was written on it, about an appointment.
  const appointment = randomUUID();
  await owner.query(
    `INSERT INTO appointments (id, public_id, patient_id, doctor_id, hospital_id, hospital_medical_record_id, doctor_employment_id,
                               visit_type_id, starts_at, reason, updated_at)
     SELECT $1, 'APT-PM1', r.patient_id, $2, r.hospital_id, r.id, e.id, (SELECT id FROM visit_types LIMIT 1),
            now() + interval '3 days', 'Upgrade', now()
       FROM hospital_medical_records r JOIN doctor_employments e ON e.doctor_id = $2 WHERE r.patient_id = $3`,
    [appointment, inA.doctor, p['single']],
  );
  notice = randomUUID();
  await owner.query('ALTER TABLE notifications DISABLE TRIGGER USER');
  await owner.query(
    `INSERT INTO notifications (id, recipient_id, title, body, category, kind, sender, appointment_id)
     VALUES ($1, $2, 'Notice', 'Body', 'appointments', 'update', 'Medora', $3)`,
    [notice, inA.user, appointment],
  );
  await owner.query('ALTER TABLE notifications ENABLE TRIGGER USER');

  stateVersion = await one<Date>('SELECT updated_at AS v FROM hospital_patient_states WHERE patient_id = $1', [p['single']]);
  before = await kept();
  warnings.length = 0;
  for (const name of [RISK, THREADS, LEGACY, REMOVAL, NOTICES]) expect(await up(name), name).toBe('done');
}, 240_000);

afterAll(async () => {
  await closeThenDrop(owner, isolated);
}, 60_000);

describe('the upgrade of a database with rows', () => {
  it('changes no row beyond the note that moves and the hospital of the notice', async () => {
    expect(await kept()).toBe(before);
    expect(await one('SELECT updated_at AS v FROM hospital_patient_states WHERE patient_id = $1', [p['single']])).toEqual(stateVersion);
  });

  it('keeps every risk level, and says of none that somebody assessed it', async () => {
    const unstamped = { at: null, by: null };
    expect(await states(p['single']!)).toMatchObject([{ hospital: 'A', risk: 'high', ...unstamped }]);
    expect(await states(p['shared']!)).toMatchObject([
      { hospital: 'A', risk: 'low', ...unstamped },
      { hospital: 'B', risk: 'low', ...unstamped },
    ]);
  });

  it('starts a new patient as not assessed', async () => {
    const id = randomUUID();
    await owner.query(
      `INSERT INTO patients (id, public_id, mrn, full_name, date_of_birth, gender, blood_type, phone, updated_at)
       VALUES ($1, 'PT-PMNEW', 'MRN-PMNEW', 'New', '1980-01-01', 'female', 'O+', '+1 555 000 0001', now())`,
      [id],
    );
    await owner.query('INSERT INTO hospital_medical_records (patient_id, hospital_id, updated_at) VALUES ($1, $2, now())', [id, A]);
    expect(await states(id)).toMatchObject([{ risk: 'not_assessed', at: null }]);
    await owner.query(`DELETE FROM hospital_patient_states WHERE patient_id = $1`, [id]);
    await owner.query(`DELETE FROM hospital_medical_records WHERE patient_id = $1`, [id]);
    await owner.query(`DELETE FROM patients WHERE id = $1`, [id]);
  });

  it('gives a note to the only hospital there was, and keeps every other one unread', async () => {
    expect(await states(p['single']!)).toMatchObject([{ note: 'Note of the only hospital' }]);
    expect((await states(p['shared']!)).map(({ note }) => note)).toEqual([null, null]);
    expect((await states(p['plain']!)).map(({ note }) => note)).toEqual([null]);
    expect(await one('SELECT count(*)::int AS v FROM patients WHERE medical_notes IS NOT NULL')).toBe(0);
    const { rows } = await owner.query('SELECT patient_id AS id, note FROM retired_patient_notes WHERE patient_id = ANY ($1::uuid[])', [
      [p['single'], p['shared'], p['nowhere']],
    ]);
    expect(new Map(rows.map((row: { id: string; note: string }) => [row.id, row.note]))).toEqual(
      new Map([
        [p['single'], 'Note of the only hospital'],
        [p['shared'], 'Note that two hospitals overwrote'],
        [p['nowhere'], 'Note without a hospital'],
      ]),
    );
    expect(warnings.join()).toContain('shared medical note(s) belong to no hospital');
  });

  it('gives a note to no hospital when the only record was opened after the patient was registered', async () => {
    for (const id of ['later', 'minute']) {
      expect((await states(p[id]!)).map(({ hospital, note }) => [hospital, note]), id).toEqual([['B', null]]);
      expect(await stateOf('medical_note', p[id]!), id).toBe('waiting');
    }
    expect(await one('SELECT note AS v FROM retired_patient_notes WHERE patient_id = $1', [p['later']])).toBe('Note written at hospital A');
  });

  it('writes the hospital on the older notice, from the appointment it is about', async () => {
    const { rows } = await owner.query('SELECT hospital_id, patient_id FROM notifications WHERE id = $1', [notice]);
    expect(rows).toEqual([{ hospital_id: A, patient_id: p['single'] }]);
    expect(await up(NOTICES), 'a second time changes nothing').toBe('done');
  });
});

describe('the older rows without a hospital', () => {
  const row = (id: string) => `${p[id] ?? ''}:${condition}`;

  it('are each in the account once, with their state', async () => {
    for (const [source, count] of [
      ['chronic_condition', 'SELECT count(*)::int AS v FROM patient_chronic_conditions'],
      ['emergency_contact', 'SELECT count(*)::int AS v FROM patient_emergency_contacts'],
      ['conversation', 'SELECT count(*)::int AS v FROM conversations WHERE NOT with_patient'],
      ['medical_note', 'SELECT count(*)::int AS v FROM retired_patient_notes'],
    ] as const) {
      const rows = 'SELECT count(*)::int AS v FROM app_rls_private.legacy_records WHERE source = $1';
      expect(await one(rows, [source]), source).toBe(await one(count));
      expect(await one(rows.replace('count(*)', 'count(DISTINCT row_key)'), [source]), source).toBe(await one(count));
    }
    expect(await stateOf('chronic_condition', row('shared'))).toBe('waiting');
    expect(await stateOf('chronic_condition', row('nowhere'))).toBe('no-record');
    expect(await stateOf('emergency_contact', c['waiting']!)).toBe('waiting');
    expect(await stateOf('emergency_contact', c['removed']!)).toBe('removed');
    expect(await stateOf('emergency_contact', c['nowhere']!)).toBe('no-record');
    expect(await stateOf('conversation', thread)).toBe('waiting');
    expect(await stateOf('conversation', about)).toBe('waiting');
    expect(await stateOf('medical_note', p['single']!)).toBe('placed');
    expect(await stateOf('medical_note', p['shared']!)).toBe('waiting');
    expect(await stateOf('medical_note', p['nowhere']!)).toBe('no-record');
  });

  it('make the release step fail while one waits, and for a role that would not see them', async () => {
    const same = await kept();
    expect(await apply(STEP)).toBe('55000');
    await owner.query(`CREATE ROLE ${FILTERED}; GRANT ${FILTERED} TO CURRENT_USER;
      GRANT USAGE ON SCHEMA app_rls_private TO ${FILTERED};
      GRANT SELECT ON ALL TABLES IN SCHEMA app_rls_private, public TO ${FILTERED}; SET ROLE ${FILTERED}`);
    try {
      expect(['42501', '55000']).toContain(await apply(STEP));
      expect(await assign('medical_note', p['shared']!, A)).toBe('42501');
      expect(await leave('medical_note', p['shared']!)).toBe('42501');
      expect(await withdraw(about)).toBe('42501');
    } finally {
      await owner.query(`RESET ROLE; DROP OWNED BY ${FILTERED}; DROP ROLE ${FILTERED}`);
    }
    expect(await kept()).toBe(same);
  });

  it('go to no hospital the patient or the conversation never was at, and to none without a name and a reason', async () => {
    const C = randomUUID();
    await owner.query(`INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, 'Third', now())`, [C, `hsp_pm_${C.slice(0, 8)}`]);
    for (const [source, key] of [
      ['chronic_condition', row('shared')],
      ['emergency_contact', c['waiting']!],
      ['conversation', thread],
      ['medical_note', p['shared']!],
    ] as const) {
      expect(await assign(source, key, C), source).toBe('23514');
      expect(await assign(source, key, A, ' '), source).toBe('23514');
      expect(await stateOf(source, key), source).toBe('waiting');
    }
    expect(await assign('conversation', randomUUID(), A)).toBe('P0002');
    expect(await one('SELECT count(*)::int AS v FROM legacy_record_decisions')).toBe(0);
  });

  it('go to the hospital a person names, once, and the original stays as it was', async () => {
    const originals = () =>
      one<string>(`SELECT md5((SELECT to_jsonb(k)::text FROM patient_chronic_conditions k WHERE patient_id = $1)
        || (SELECT note FROM retired_patient_notes WHERE patient_id = $1)
        || (SELECT (to_jsonb(e) - 'hospital_id' - 'hospital_medical_record_id' - 'updated_at')::text FROM patient_emergency_contacts e WHERE id = $2)) AS v`,
        [p['shared'], c['waiting']]);
    const original = await originals();

    expect(await assign('chronic_condition', row('shared'), A)).toBe('done');
    expect(await assign('emergency_contact', c['waiting']!, B)).toBe('done');
    await owner.query(`UPDATE hospital_patient_states SET medical_notes = 'Own note' WHERE patient_id = $1 AND hospital_id = $2`, [p['shared'], B]);
    expect(await assign('medical_note', p['shared']!, B)).toBe('done');

    expect(await one('SELECT array_agg(hospital_id::text) AS v FROM hospital_medical_record_conditions WHERE patient_id = $1', [p['shared']])).toEqual([A]);
    expect(await one('SELECT hospital_id AS v FROM patient_emergency_contacts WHERE id = $1', [c['waiting']])).toBe(B);
    expect((await states(p['shared']!)).map(({ note }) => note)).toEqual([null, 'Own note\n\nNote that two hospitals overwrote']);
    expect(await originals()).toBe(original);
    for (const [source, key] of [['chronic_condition', row('shared')], ['emergency_contact', c['waiting']!], ['medical_note', p['shared']!]] as const) {
      expect(await stateOf(source, key), source).toBe('placed');
      expect(await assign(source, key, A), `${source} again`).toBe('55000');
      expect(await leave(source, key), `${source} left`).toBe('55000');
    }
  });

  it('say so when the record is newer than the note, and are refused where the patient has none', async () => {
    expect(await assign('medical_note', p['later']!, A), 'A never had a record of the patient').toBe('23514');
    expect(await stateOf('medical_note', p['later']!)).toBe('waiting');
    expect(await leave('medical_note', p['later']!)).toBe('done');
    warnings.length = 0;
    expect(await assign('medical_note', p['minute']!, B), 'a person may still decide it').toBe('done');
    expect(warnings.join()).toContain('it does not prove that the row is this hospital');
  });

  describe('a conversation about a patient', () => {
    const record = (set: string) =>
      owner.query(`UPDATE hospital_medical_records SET deleted_at = ${set} WHERE patient_id = $1 AND hospital_id = $2`, [p['single'], A]);
    const guard = () => one<string>(`SELECT tgenabled AS v FROM pg_trigger WHERE tgname = 'staffscope_conversations_trg'`);

    it('names the patient to whoever decides', async () => {
      expect(await one('SELECT patient_id AS v FROM app_rls_private.legacy_records WHERE row_key = $1', [about])).toBe(p['single']);
    });

    it('goes to no hospital where the patient has no record, or one that was removed', async () => {
      expect(await assign('conversation', about, B), 'somebody in it works at B, but the patient was never there').toBe('23514');
      await record('now()');
      expect(await assign('conversation', about, A), 'removed').toBe('23514');
      await record('NULL');
      expect(await staffHospital(about)).toBeNull();
      expect(await stateOf('conversation', about)).toBe('waiting');
      expect(await one(`SELECT count(*)::int AS v FROM legacy_record_decisions WHERE row_key = $1`, [about])).toBe(0);
    });

    it('goes to the hospital of the patient, and says who will not open it', async () => {
      warnings.length = 0;
      expect(await assign('conversation', about, A)).toBe('done');
      expect(await staffHospital(about)).toBe(A);
      expect(warnings.join()).toContain('1 of the people in the conversation never worked at that hospital');
    });

    it('can be taken back after a mistake, keeps both decisions, and stays protected', async () => {
      expect(await withdraw(about, ' '), 'without a reason').toBe('23514');
      expect(await staffHospital(about)).toBe(A);
      expect(await withdraw(about)).toBe('done');
      expect(await staffHospital(about)).toBeNull();
      expect(await stateOf('conversation', about)).toBe('waiting');
      expect(await withdraw(about), 'twice').toBe('55000');
      expect(await one('SELECT count(*)::int AS v FROM messages WHERE conversation_id = $1', [about])).toBe(1);
      expect(await one(`SELECT array_agg(decision ORDER BY decided_at, decision)::text AS v FROM legacy_record_decisions WHERE row_key = $1`, [about])).toBe('{assigned,withdrawn}');

      expect(await assign('conversation', about, A), 'and given again').toBe('done');
      expect(await guard()).toBe('O');
      expect(await apply('UPDATE conversations SET staff_hospital_id = $2 WHERE id = $1', [about, B]), 'not in any other way').toBe('23514');
    });

    it('that the evidence placed is not taken back, nor one that does not exist', async () => {
      const placed = await conversation([inA.user]);
      await owner.query('UPDATE conversations SET staff_hospital_id = $2 WHERE id = $1', [placed, A]);
      expect(await withdraw(placed)).toBe('55000');
      expect(await staffHospital(placed)).toBe(A);
      expect(await withdraw(randomUUID())).toBe('P0002');
      await owner.query('DELETE FROM messages WHERE conversation_id = $1', [placed]);
      await owner.query('DELETE FROM conversation_participants WHERE conversation_id = $1', [placed]);
      await owner.query('DELETE FROM conversations WHERE id = $1', [placed]);
    });
  });

  it('can be left, and given to a hospital when evidence turns up later', async () => {
    expect(await leave('conversation', thread)).toBe('done');
    expect(await stateOf('conversation', thread)).toBe('left');
    expect(await apply(STEP), 'nothing waits any more').toBe('done');
    expect(await assign('conversation', thread, A)).toBe('done');
    expect(await one('SELECT staff_hospital_id AS v FROM conversations WHERE id = $1', [thread])).toBe(A);
    expect(await one('SELECT body AS v FROM messages WHERE conversation_id = $1', [thread])).toBe('kept');
    expect(await withdraw(thread)).toBe('done');
    expect(await stateOf('conversation', thread), 'the decision to leave it is not the last one').toBe('waiting');
    expect(await assign('conversation', thread, A)).toBe('done');
  });

  it('keep who decided, and why, for good', async () => {
    expect(await one(`SELECT array_agg(decision || ':' || source ORDER BY decided_at, id) AS v FROM legacy_record_decisions`)).toHaveLength(12);
    expect(await apply(`UPDATE legacy_record_decisions SET reason = 'another'`)).toBe('42501');
    expect(await apply('DELETE FROM legacy_record_decisions')).toBe('42501');
  });
});

describe('the way back', () => {
  it('is refused while it would lose a decision, a note or that nobody assessed the risk', async () => {
    expect(await down(LEGACY)).toBe('55000');
    expect(await down(RISK), 'the note that a hospital wrote').toBe('55000');
  });

  it('puts the older notes back once nothing would be lost, and the upgrade runs again', async () => {
    // What the rollback file tells the operator to do on purpose.
    await owner.query('TRUNCATE legacy_record_decisions');
    await owner.query(`UPDATE hospital_patient_states s SET medical_notes = (
      SELECT n.note FROM retired_patient_notes n WHERE n.hospital_medical_record_id = s.hospital_medical_record_id)`);
    await owner.query(`UPDATE hospital_patient_states SET risk_level = 'not_assessed' WHERE patient_id = $1`, [p['plain']]);
    for (const name of [REMOVAL, LEGACY, THREADS]) expect(await down(name), name).toBe('done');
    expect(await down(RISK), 'nobody assessed it').toBe('55000');
    await owner.query(`UPDATE hospital_patient_states SET risk_level = 'medium' WHERE patient_id = $1`, [p['plain']]);
    expect(await down(RISK)).toBe('done');
    expect(await one('SELECT medical_notes AS v FROM patients WHERE id = $1', [p['shared']])).toBe('Note that two hospitals overwrote');
    expect(await one('SELECT medical_notes AS v FROM patients WHERE id = $1', [p['nowhere']])).toBe('Note without a hospital');

    for (const name of [RISK, THREADS, LEGACY, REMOVAL, NOTICES]) expect(await up(name), name).toBe('done');
    expect(await states(p['single']!)).toMatchObject([{ risk: 'high', note: 'Note of the only hospital' }]);
    expect(await one('SELECT note AS v FROM retired_patient_notes WHERE patient_id = $1', [p['shared']])).toBe('Note that two hospitals overwrote');
    expect((await states(p['later']!)).map(({ note }) => note)).toEqual([null]);
    expect(await stateOf('medical_note', p['later']!)).toBe('waiting');
  });
});
