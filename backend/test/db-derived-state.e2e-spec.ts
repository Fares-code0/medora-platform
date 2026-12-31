/**
 * Three rules the database keeps on its own (migrations 20261231080000 to
 * 20261231080300):
 *  - `lab_orders.has_critical_result` is right after two results of one order
 *    are written at the same time;
 *  - `patient_vital_signs.temperature_c` accepts what the API accepts;
 *  - erasing the account that last edited a platform-settings slice does not
 *    move the slice's revision (#389).
 *
 * And the rollback of 20261231061000 (#410), which refuses while a role or an
 * account still holds the permission it takes out of the ceiling.
 *
 * It runs in a database of its own: the last part deletes an account and reads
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

  /** The first transaction writes and stays open; the second waits for it, then both commit. */
  async function overlap(order: string, firstFlag: string, secondFlag: string): Promise<boolean> {
    const first = await connect();
    const second = await connect();
    try {
      const pid = (await second.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      await first.query('BEGIN');
      await addResult(first, order, 'Potassium', firstFlag);
      const waiting = addResult(second, order, 'Sodium', secondFlag);
      await waitUntil(async () => {
        const activity = await db.query(
          `SELECT 1 FROM pg_stat_activity WHERE pid = $1 AND wait_event_type = 'Lock'`,
          [pid],
        );
        return activity.rowCount === 1 ? true : undefined;
      }, 'the second result write to wait for the first');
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

  it.each([
    [24.9, '23514'],
    [25, 'ok'],
    [29.9, 'ok'],
    [45, 'ok'],
    [45.1, '23514'],
  ])('%s °C → %s', async (temperature, expected) => {
    expect(await insert(temperature)).toBe(expected);
  });

  it('is validated, and its rollback refuses while a reading below 30 exists', async () => {
    const constraint = await db.query(
      `SELECT convalidated FROM pg_constraint WHERE conname = 'patient_vital_signs_temperature_range'`,
    );
    expect(constraint.rows).toEqual([{ convalidated: true }]);

    const script = rollback('20261231080100_vital_signs_temperature_floor');
    await expect(db.query(script)).rejects.toThrow(/readings below 30/);
    await db.query('ROLLBACK');

    await db.query('DELETE FROM patient_vital_signs WHERE temperature_c < 30');
    await db.query(script);
    expect(await insert(29.9)).toBe('23514');

    await db.query(migration('20261231080100_vital_signs_temperature_floor'));
    await db.query(migration('20261231080200_vital_signs_temperature_floor_validate'));
    expect(await insert(29.9)).toBe('ok');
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
    ] as const;
    for (const [table, grant] of holders) {
      expect((await db.query(grant, [CODE])).rowCount, table).toBe(1);
      expect(await attemptRollback(), table).toBe('55000');
      expect(await inCeiling()).toBe(true);
      await db.query(`DELETE FROM ${table} WHERE permission_id = (SELECT id FROM permissions WHERE code = $1)`, [CODE]);
    }

    expect(await attemptRollback()).toBe('ok');
    expect(await inCeiling()).toBe(false);
    await db.query(migration(name));
    expect(await inCeiling()).toBe(true);
  });
});
