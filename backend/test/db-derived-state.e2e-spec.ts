/**
 * Rules the database keeps on its own (migrations 20261231080000 to
 * 20261231110400):
 *  - `lab_orders.has_critical_result` is right after two results of one order
 *    are written at the same time;
 *  - `patient_vital_signs.temperature_c` keeps its limits until a clinical review changes them;
 *  - erasing the account that last edited a platform-settings slice does not
 *    move the slice's revision (#389);
 *  - what a safety warning was found against is not lost by a rollback (#477);
 *  - the guards of the clinical history go and come back as a whole;
 *  - the earlier text of an edited message is not lost by a rollback.
 *
 * The outbox columns (20261231030000, #335) on rows written before them.
 *
 * And the rollback of 20261231061000 (#410), which refuses while a role or an
 * account still holds the permission it takes out of the ceiling.
 *
 * It runs in a database of its own: one part deletes an account and reads
 * the global settings rows, and each rollback script is executed for real.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { waitUntil } from './support/barrier';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

const SHARED_URL = process.env['DATABASE_URL'] ?? '';
const PRISMA = join(__dirname, '../prisma');

const rollback = (name: string) => readFileSync(join(PRISMA, 'rollbacks', `${name}.down.sql`), 'utf8');
const migration = (name: string) => readFileSync(join(PRISMA, 'migrations', name, 'migration.sql'), 'utf8');

let isolated: IsolatedDatabase | undefined;
let db: Client;

beforeAll(async () => {
  isolated = await createIsolatedDatabase(SHARED_URL, 'derived');
  db = new Client({ connectionString: isolated.url });
  await db.connect();
}, 300_000);

afterAll(async () => {
  await closeThenDrop(db, isolated);
}, 60_000);

async function connect(): Promise<Client> {
  const client = new Client({ connectionString: isolated!.url });
  await client.connect();
  return client;
}

async function sqlState(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return 'ok';
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

describe('lab_orders.has_critical_result with overlapping result writes', () => {
  async function newOrder(): Promise<string> {
    const order = randomUUID();
    await db.query(
      `INSERT INTO lab_orders (id, public_id, patient_id, test_id, ordered_by, clinical_indication, updated_at)
       SELECT $1, $2, (SELECT id FROM patients LIMIT 1), (SELECT id FROM lab_test_catalogue LIMIT 1),
              (SELECT id FROM doctors LIMIT 1), 'Derived state spec', now()`,
      [order, `LAB-DS${order.slice(0, 8)}`],
    );
    return order;
  }

  const addResult = (client: Client, order: string, analyte: string, flag: string) =>
    client.query(
      `INSERT INTO lab_results (lab_order_id, analyte, value_text, value_numeric, unit, ref_text, flag, updated_at)
       VALUES ($1, $2, '7.1', 7.1, 'mmol/L', '3.5-5.1', $3::lab_result_flag, now())`,
      [order, analyte, flag],
    );

  const waitForLock = (pid: number) =>
    waitUntil(async () => {
      const activity = await db.query(
        `SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`,
        [pid],
      );
      return activity.rowCount === 1 ? true : undefined;
    }, 'the second result write to wait for the first');

  /** The first transaction writes and stays open; the second waits for it, then both commit. */
  async function overlap(order: string, firstFlag: string, secondFlag: string): Promise<boolean> {
    const first = await connect();
    const second = await connect();
    try {
      const pid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await first.query('BEGIN');
      await addResult(first, order, 'Potassium', firstFlag);
      const waiting = addResult(second, order, 'Sodium', secondFlag);
      await waitForLock(pid);
      await first.query('COMMIT');
      await waiting;
    } finally {
      await first.end();
      await second.end();
    }
    const stored = await db.query<{ flag: boolean }>(
      'SELECT has_critical_result AS flag FROM lab_orders WHERE id = $1',
      [order],
    );
    return stored.rows[0]!.flag;
  }

  it('stays true when the critical result commits while a normal one waits', async () => {
    expect(await overlap(await newOrder(), 'critical-high', 'normal')).toBe(true);
  });

  it('becomes true when the critical result is the one that waits', async () => {
    expect(await overlap(await newOrder(), 'normal', 'critical-high')).toBe(true);
  });

  it('stays false when neither is critical, and is cleared when the critical one is removed', async () => {
    expect(await overlap(await newOrder(), 'normal', 'abnormal')).toBe(false);

    const order = await newOrder();
    await addResult(db, order, 'Potassium', 'critical-low');
    await db.query('UPDATE lab_results SET deleted_at = now() WHERE lab_order_id = $1', [order]);
    const stored = await db.query('SELECT has_critical_result AS flag FROM lab_orders WHERE id = $1', [order]);
    expect(stored.rows).toEqual([{ flag: false }]);
  });

  const flagOf = async (order: string) =>
    (await db.query<{ flag: boolean }>('SELECT has_critical_result AS flag FROM lab_orders WHERE id = $1', [order]))
      .rows[0]!.flag;
  const amend = (client: Client, order: string, analyte: string, set: string) =>
    client.query(`UPDATE lab_results SET ${set}, updated_at = now() WHERE lab_order_id = $1 AND analyte = $2`, [
      order,
      analyte,
    ]);

  it('follows an amended, a removed, a restored and a deleted result', async () => {
    const order = await newOrder();
    await addResult(db, order, 'Potassium', 'normal');
    await addResult(db, order, 'Sodium', 'normal');
    expect(await flagOf(order)).toBe(false);
    await amend(db, order, 'Potassium', "flag = 'critical-high'");
    expect(await flagOf(order)).toBe(true);
    await amend(db, order, 'Sodium', "flag = 'critical-low'");
    await amend(db, order, 'Potassium', "flag = 'normal'");
    expect(await flagOf(order), 'another critical result is left').toBe(true);
    await amend(db, order, 'Sodium', 'deleted_at = now()');
    expect(await flagOf(order)).toBe(false);
    await amend(db, order, 'Sodium', 'deleted_at = NULL');
    expect(await flagOf(order)).toBe(true);
    await db.query(`DELETE FROM lab_results WHERE lab_order_id = $1 AND analyte = 'Sodium'`, [order]);
    expect(await flagOf(order)).toBe(false);
  });

  it.each([
    ['both critical results corrected at once: false', 'critical-high', 'normal', false],
    ['one becomes critical while the other is corrected: true', 'normal', 'critical-high', true],
  ])('%s', async (_case, potassium, change, expected) => {
    const order = await newOrder();
    await addResult(db, order, 'Potassium', potassium);
    await addResult(db, order, 'Sodium', 'critical-low');
    const [first, second] = [await connect(), await connect()];
    try {
      await first.query('BEGIN');
      await second.query('BEGIN');
      const pid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await amend(first, order, 'Potassium', `flag = '${change}'`);
      const waiting = amend(second, order, 'Sodium', "flag = 'normal'");
      await waitForLock(pid);
      // The holder writes a second result of the order: it has the lock already, so the two do not deadlock.
      await addResult(first, order, 'Chloride', 'normal');
      await first.query('COMMIT');
      await waiting;
      await second.query('COMMIT');
    } finally {
      await first.end();
      await second.end();
    }
    expect(await flagOf(order)).toBe(expected);
  });

  it('at REPEATABLE READ the later writer fails and can retry, instead of storing a wrong flag', async () => {
    const order = await newOrder();
    const [first, second] = [await connect(), await connect()];
    try {
      await second.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      await second.query('SELECT count(*) FROM lab_results');
      await addResult(first, order, 'Potassium', 'critical-high');
      expect(await sqlState(addResult(second, order, 'Sodium', 'normal'))).toBe('40001');
      await second.query('ROLLBACK');
      await addResult(second, order, 'Sodium', 'normal');
    } finally {
      await first.end();
      await second.end();
    }
    expect(await flagOf(order)).toBe(true);
  });

  it('is what the rollback restores: without the lock the flag is lost', async () => {
    const name = '20261231080000_lab_order_critical_flag_lock';
    await db.query(rollback(name));
    expect(await overlap(await newOrder(), 'critical-high', 'normal')).toBe(false);
    await db.query(migration(name));
    expect(await overlap(await newOrder(), 'critical-high', 'normal')).toBe(true);
  });
});

describe('patient_vital_signs.temperature_c range', () => {
  const insert = (temperature: number) =>
    sqlState(
      db.query(
        `INSERT INTO patient_vital_signs (patient_id, blood_pressure_systolic, blood_pressure_diastolic, heart_rate_bpm,
                                          temperature_c, respiratory_rate, oxygen_saturation, weight_kg, height_cm, updated_at)
         SELECT id, 120, 80, 70, $1, 16, 98, 70, 170, now() FROM patients LIMIT 1`,
        [temperature],
      ),
    );

  // The change to 25 waits for clinical validation: prisma/pending/README.md.
  it.each([
    [29.9, '23514'],
    [30, 'ok'],
    [45, 'ok'],
    [45.1, '23514'],
  ])('%s °C → %s', async (temperature, expected) => {
    expect(await insert(temperature)).toBe(expected);
  });
});

describe('platform_settings revision when the last editor is erased (#389)', () => {
  const OLD_REVISION = '2020-01-01T00:00:00.000Z';

  /** A slice last written by a new account, with its revision set to a known past moment. */
  async function editedBy(): Promise<string> {
    const user = randomUUID();
    await db.query(
      `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                          terms_accepted_at, privacy_accepted_at, updated_at)
       SELECT $1, $2, 'Settings', 'Editor', 'Settings Editor', $3, '+1 555 000 0000', r.id, now(), now(), now()
         FROM roles r WHERE r.code = 'admin'`,
      [user, `usr_ds_${user.slice(0, 8)}`, `editor.${user.slice(0, 8)}@derived.e2e.test`],
    );
    await db.query('ALTER TABLE platform_settings DISABLE TRIGGER platform_settings_set_updated_at');
    await db.query(`UPDATE platform_settings SET updated_by = $1, updated_at = $2 WHERE key = 'branding'`, [
      user,
      OLD_REVISION,
    ]);
    await db.query('ALTER TABLE platform_settings ENABLE TRIGGER platform_settings_set_updated_at');
    return user;
  }

  async function slice(): Promise<{ updated_by: string | null; revision: string }> {
    const row = await db.query<{ updated_by: string | null; updated_at: Date }>(
      `SELECT updated_by, updated_at FROM platform_settings WHERE key = 'branding'`,
    );
    return { updated_by: row.rows[0]!.updated_by, revision: row.rows[0]!.updated_at.toISOString() };
  }

  it('keeps the revision when only the attribution is cleared', async () => {
    const user = await editedBy();
    await db.query('DELETE FROM users WHERE id = $1', [user]);
    expect(await slice()).toEqual({ updated_by: null, revision: OLD_REVISION });
  });

  it('moves the revision on a change of value, also when the editor becomes unknown', async () => {
    await editedBy();
    await db.query(`UPDATE platform_settings SET value = value || '{"ds":1}' WHERE key = 'branding'`);
    expect((await slice()).revision).not.toBe(OLD_REVISION);

    await db.query('ALTER TABLE platform_settings DISABLE TRIGGER platform_settings_set_updated_at');
    await db.query(`UPDATE platform_settings SET updated_at = $1 WHERE key = 'branding'`, [OLD_REVISION]);
    await db.query('ALTER TABLE platform_settings ENABLE TRIGGER platform_settings_set_updated_at');
    await db.query(`UPDATE platform_settings SET value = value || '{"ds":2}', updated_by = NULL WHERE key = 'branding'`);
    expect((await slice()).revision).not.toBe(OLD_REVISION);
  });

  // The API writes nothing for an unchanged value; this is the table alone.
  it('moves the revision when only the editor changes', async () => {
    const user = await editedBy();
    await db.query(`UPDATE platform_settings SET updated_by = $1 WHERE key = 'branding'`, [user]);
    expect((await slice()).revision).not.toBe(OLD_REVISION);
  });

  it('is what the rollback restores: the erasure moves the revision again', async () => {
    const name = '20261231080300_platform_settings_revision_on_erasure';
    await db.query(rollback(name));
    const user = await editedBy();
    await db.query('DELETE FROM users WHERE id = $1', [user]);
    expect((await slice()).revision).not.toBe(OLD_REVISION);
    await db.query(migration(name));
  });
});

describe('the outbox migration on existing rows (#335)', () => {
  const name = '20261231030000_outbox_source_event_next_attempt';

  it('changes no stored event or notification, can be rolled back, and then refuses a second notice', async () => {
    const [pending, delivered] = [randomUUID(), randomUUID()];
    const { id: account } = (await db.query<{ id: string }>('SELECT id FROM users ORDER BY created_at LIMIT 1')).rows[0]!;
    const notify = (event: string | null) =>
      sqlState(
        event === null
          ? db.query(
              `INSERT INTO notifications (recipient_id, title, body, category, kind, sender)
               VALUES ($1, 'Before', 'Before', 'system', 'update', 'Medora')`,
              [account],
            )
          : db.query(
              `INSERT INTO notifications (recipient_id, title, body, category, kind, sender, source_event_id)
               VALUES ($1, 'After', 'After', 'system', 'update', 'Medora', $2)`,
              [account, event],
            ),
      );
    const events = async (extra = '') =>
      (
        await db.query<Record<string, unknown>>(
          `SELECT id, topic, payload, status, attempts, last_error ${extra} FROM domain_events
            WHERE id = ANY($1::uuid[]) ORDER BY attempts`,
          [[pending, delivered]],
        )
      ).rows;

    await db.query(rollback(name));
    await db.query(
      `INSERT INTO domain_events (id, topic, payload, status, attempts, last_error, delivered_at)
       VALUES ($1, 'appointment.confirmed', '{"appointmentId":"APT-OLD"}', 'pending', 3, 'earlier failure', NULL),
              ($2, 'appointment.confirmed', '{"appointmentId":"APT-OLD"}', 'delivered', 4, NULL, now())`,
      [pending, delivered],
    );
    expect(await notify(null)).toBe('ok');
    const before = await events();
    const count = async () =>
      (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM notifications')).rows[0]!.n;
    const notices = await count();

    await db.query(migration(name));
    expect(await events()).toEqual(before);
    // Due at once, as an old event always was; and nothing is guessed about an old notification.
    expect((await events(', next_attempt_at')).map((row) => row['next_attempt_at'])).toEqual([null, null]);
    expect(await count()).toBe(notices);
    expect((await db.query('SELECT 1 FROM notifications WHERE source_event_id IS NOT NULL')).rowCount).toBe(0);

    expect(await notify(delivered)).toBe('ok');
    expect(await notify(delivered)).toBe('23505');
    await db.query(rollback(name));
    expect(await count()).toBe(notices + 1);
    await db.query(migration(name));
  });
});

describe('the rollback of the full insurance number permission (#410)', () => {
  const name = '20261231061000_insurance_view_full_ceiling';
  const CODE = 'patients.insurance.view_full';
  const inCeiling = async () =>
    (await db.query<{ held: boolean }>(`SELECT $1 = ANY (app_rls.permission_ceiling('doctor')) AS held`, [CODE])).rows[0]!.held;
  const attemptRollback = async () => {
    const state = await sqlState(db.query(rollback(name)));
    await db.query('ROLLBACK');
    return state;
  };

  it('refuses while a role or an account holds it, and goes through once nobody does', async () => {
    await db.query(
      `INSERT INTO permissions (code, domain, updated_at) VALUES ($1, 'patients', now()) ON CONFLICT (code) DO NOTHING`,
      [CODE],
    );
    const holders = [
      ['role_permissions', `INSERT INTO role_permissions (role_id, permission_id)
         SELECT r.id, p.id FROM roles r, permissions p WHERE r.code = 'doctor' AND p.code = $1`],
      ['user_permissions', `INSERT INTO user_permissions (user_id, permission_id, allowed)
         SELECT (SELECT user_id FROM doctors LIMIT 1), p.id, true FROM permissions p WHERE p.code = $1`],
      // A denial would be lost with the permission.
      ['user_permissions', `INSERT INTO user_permissions (user_id, permission_id, allowed)
         SELECT (SELECT user_id FROM doctors LIMIT 1), p.id, false FROM permissions p WHERE p.code = $1`],
    ] as const;
    const known = async () => (await db.query('SELECT 1 FROM permissions WHERE code = $1', [CODE])).rowCount;
    for (const [table, grant] of holders) {
      expect((await db.query(grant, [CODE])).rowCount, table).toBe(1);
      expect(await attemptRollback(), table).toBe('55000');
      expect(await inCeiling()).toBe(true);
      await db.query(`DELETE FROM ${table} WHERE permission_id = (SELECT id FROM permissions WHERE code = $1)`, [CODE]);
    }

    expect(await known()).toBe(1);
    expect(await attemptRollback()).toBe('ok');
    expect(await inCeiling()).toBe(false);
    // The seed of the version before stops at a permission it does not know.
    expect(await known()).toBe(0);
    await db.query(migration(name));
    expect(await inCeiling()).toBe(true);
  });
});

describe('prescription_safety_warnings.found_against (#477)', () => {
  const name = '20261231110100_prescription_warning_found_against';

  /** A warning as the previous release writes it, without the column. */
  async function oldWarning(): Promise<string> {
    const prescription = randomUUID();
    await db.query(
      `INSERT INTO prescriptions (id, public_id, patient_id, medication_id, prescribing_doctor_id, strength, dosage,
                                  frequency, route, duration_days, quantity, start_date, end_date, instructions, updated_at)
       SELECT $1, $2, (SELECT id FROM patients LIMIT 1), m.id, (SELECT id FROM doctors LIMIT 1), '1 mg', '1 mg',
              'Once daily', m.route, 7, 7, '2026-12-01', '2026-12-08', 'Derived state spec', now()
         FROM medications m LIMIT 1`,
      [prescription, `RX-DS${prescription.slice(0, 8)}`],
    );
    const row = await db.query<{ id: string }>(
      `INSERT INTO prescription_safety_warnings (prescription_id, kind, severity, title, detail, updated_at)
       VALUES ($1, 'allergy', 'info', 'Notice', 'Not matched', now()) RETURNING id`,
      [prescription],
    );
    return row.rows[0]!.id;
  }

  const foundAgainst = async (id: string) =>
    (await db.query<{ found_against: string[] }>('SELECT found_against FROM prescription_safety_warnings WHERE id = $1', [id])).rows;

  it('takes a write from the previous release, and leaves an existing row empty', async () => {
    const id = await oldWarning();
    expect(await foundAgainst(id)).toEqual([{ found_against: [] }]);

    await db.query(rollback(name));
    await db.query(migration(name));
    expect(await foundAgainst(id)).toEqual([{ found_against: [] }]);
  });

  it('refuses to roll back while a warning says what it was found against', async () => {
    const id = await oldWarning();
    await db.query('UPDATE prescription_safety_warnings SET found_against = $2 WHERE id = $1', [id, ['Latex']]);
    const refused = db.query(rollback(name));
    await expect(refused).rejects.toThrow(/found against/);
    await expect(refused).rejects.toMatchObject({ code: '55000' });
    await db.query('ROLLBACK');
    expect(await foundAgainst(id)).toEqual([{ found_against: ['Latex'] }]);
  });
});

describe('the guards of the clinical history (20261231110400)', () => {
  const name = '20261231110400_clinical_history_append_only';

  it('go with the rollback, come back with the migration, and no other policy changes', async () => {
    const policies = async () =>
      (await db.query<{ p: string }>(
        `SELECT concat_ws(' ', tablename, policyname, permissive, roles, cmd, qual, with_check) AS p FROM pg_policies ORDER BY 1`,
      )).rows.map((row) => row.p);
    const before = await policies();

    await db.query(rollback(name));
    const without = await policies();
    expect(before.filter((policy) => !without.includes(policy))).toHaveLength(21);
    expect(without.filter((policy) => !before.includes(policy))).toEqual([]);

    await db.query(migration(name));
    expect(await policies()).toEqual(before);
  });
});

describe('message_revisions (20261231110300)', () => {
  const name = '20261231110300_message_revisions';
  const location = async () =>
    (await db.query<{ l: string }>(`SELECT data_location AS l FROM retention_policies WHERE category = 'messages'`)).rows[0]?.l;

  async function message(edited: boolean): Promise<string> {
    const { rows } = await db.query<{ id: string }>(
      `WITH thread AS (INSERT INTO conversations (topic, updated_at) VALUES ('Derived state spec', now()) RETURNING id)
       INSERT INTO messages (conversation_id, body, edited_at, updated_at)
       SELECT id, 'now', CASE WHEN $1 THEN now() END, now() FROM thread RETURNING id`,
      [edited],
    );
    return rows[0]!.id;
  }

  it('applies to a database with an edited message, and invents no earlier text', async () => {
    await message(true);
    const before = await location();
    expect(before).toContain('messages, message_revisions, conversation_participants');

    await db.query(rollback(name));
    expect((await db.query<{ t: string | null }>(`SELECT to_regclass('message_revisions') AS t`)).rows).toEqual([{ t: null }]);
    expect(await location()).toBe(before?.replace('message_revisions, ', ''));

    await db.query(migration(name));
    expect(await location()).toBe(before);
    expect((await db.query('SELECT 1 FROM message_revisions')).rowCount).toBe(0);
  });

  it('refuses to roll back while an earlier text is stored', async () => {
    const id = await message(false);
    await db.query(`INSERT INTO message_revisions (message_id, body) VALUES ($1, 'before')`, [id]);
    expect(await sqlState(db.query(rollback(name)))).toBe('55000');
    await db.query('ROLLBACK');
    expect((await db.query('SELECT body FROM message_revisions WHERE message_id = $1', [id])).rows).toEqual([{ body: 'before' }]);
  });
});
