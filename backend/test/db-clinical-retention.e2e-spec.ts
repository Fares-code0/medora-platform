/**
 * D-10 — the retention configuration (migration 20261128150000) is
 * non-destructive and cannot be turned into deletion without an approval:
 *  - every category is seeded undecided (no action, no period);
 *  - archive/anonymize/delete is refused without a period and a recorded
 *    approver/approval time; delete/anonymize is refused under legal hold;
 *  - the runtime role may read the table and can change nothing.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { type ClinicalDb, openClinicalDb } from './db-clinical-support';

let db: ClinicalDb;
const probe = `wsd_probe_${randomUUID().slice(0, 8)}`;

async function insert(values: Record<string, unknown>): Promise<void> {
  const columns = ['category', 'data_location', 'current_behaviour', ...Object.keys(values)];
  const params = [probe, 'probe', 'probe', ...Object.values(values)];
  await db.owner.query(
    `INSERT INTO retention_policies (${columns.join(', ')}) VALUES (${params.map((_, i) => `$${i + 1}`).join(', ')})`,
    params,
  );
  await db.owner.query('DELETE FROM retention_policies WHERE category = $1', [probe]);
}

beforeAll(async () => {
  db = await openClinicalDb('rt');
}, 60_000);

afterAll(async () => {
  if (db === undefined) return;
  await db.owner.query('DELETE FROM retention_policies WHERE category = $1', [probe]);
  await db.close();
}, 60_000);

describe('D-10 — retention configuration', () => {
  it('seeds every inventoried category undecided', async () => {
    const rows = await db.owner.query<{ category: string; action: string | null; retention_days: number | null }>(
      'SELECT category, action, retention_days FROM retention_policies WHERE category <> $1',
      [probe],
    );
    expect(rows.rows.map((row) => row.category)).toEqual(
      expect.arrayContaining(['clinical_records', 'ai_conversations', 'audit_logs', 'domain_events', 'notifications', 'files']),
    );
    for (const row of rows.rows) {
      expect(row.action, row.category).toBeNull();
      expect(row.retention_days, row.category).toBeNull();
    }
  });

  it('refuses a destructive action without a period and a recorded approval', async () => {
    for (const action of ['archive', 'anonymize', 'delete']) {
      await expect(insert({ action })).rejects.toMatchObject({
        constraint: 'retention_policies_destructive_requires_approval',
      });
      await expect(insert({ action, retention_days: 30 })).rejects.toMatchObject({
        constraint: 'retention_policies_destructive_requires_approval',
      });
    }
    await expect(
      insert({ action: 'delete', retention_days: 30, approved_by: randomUUID(), approved_at: new Date() }),
    ).resolves.toBeUndefined();
    await expect(insert({ action: 'retain' })).resolves.toBeUndefined();
    await expect(insert({ action: 'purge' })).rejects.toMatchObject({ constraint: 'retention_policies_action_check' });
  });

  it('refuses delete or anonymize under legal hold', async () => {
    for (const action of ['delete', 'anonymize']) {
      await expect(
        insert({ action, retention_days: 30, approved_by: randomUUID(), approved_at: new Date(), legal_hold: true }),
      ).rejects.toMatchObject({ constraint: 'retention_policies_legal_hold_check' });
    }
  });

  it('lets the runtime role read the policies and change none of them', async () => {
    const read = await db.as({ scope: 'system' }, async (client) => client.query('SELECT category FROM retention_policies'));
    expect(read.rowCount).toBeGreaterThan(0);

    const updated = await db.as({ scope: 'system' }, async (client) =>
      client.query(`UPDATE retention_policies SET notes = 'tampered' WHERE category = 'clinical_records'`),
    );
    expect(updated.rowCount).toBe(0);
    const deleted = await db.as({ scope: 'system' }, async (client) => client.query('DELETE FROM retention_policies'));
    expect(deleted.rowCount).toBe(0);
    await expect(
      db.as({ scope: 'system' }, async (client) =>
        client.query(`INSERT INTO retention_policies (category, data_location, current_behaviour) VALUES ($1, 'x', 'x')`, [
          probe,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });
});
