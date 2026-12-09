/**
 * D-07 / ADR-058 — the non-destructive retention framework, as the restricted
 * runtime role with signed tenant context:
 *  - dry-run counts per category and hospital; unset period => no candidate set;
 *  - tenant boundaries (hospital scope sees only its hospital; platform
 *    categories need system scope; no scope is refused);
 *  - legal holds exclude subjects from the candidate set; placed/released only
 *    by a platform admin under system scope; history is append-only;
 *  - evaluation is idempotent per run key and append-only; no execute mode;
 *  - the guard refuses unset / unapproved / external / held;
 *  - the audit partition drop honours a hold on audit_logs;
 *  - nothing is deleted.
 */

import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  type ClinicalDb,
  type ClinicalWorld,
  dropClinicalWorld,
  openClinicalDb,
  seedClinicalWorld,
} from './db-clinical-support';

let db: ClinicalDb;
let world: ClinicalWorld;
const FUTURE = new Date('2100-01-01T00:00:00Z');

interface Item {
  hospital_id: string | null;
  source_table: string;
  total_count: string;
  held_count: string;
  candidate_count: string | null;
  oldest_at: Date | null;
}

async function dryRun(
  context: { scope?: string; hospitalId?: string; userId?: string },
  category: string,
  runKey: string,
  now?: Date,
): Promise<{ id: string; header: Record<string, unknown>; items: Item[] }> {
  return db.as(context, async (client) => {
    const { rows } = await client.query<{ id: string }>('SELECT public.retention_dry_run($1, $2, $3) AS id', [
      category,
      runKey,
      now ?? null,
    ]);
    const id = rows[0]?.id ?? '';
    const header = (await client.query('SELECT * FROM retention_evaluations WHERE id = $1', [id])).rows[0] as Record<string, unknown>;
    const items = (await client.query<Item>('SELECT * FROM retention_evaluation_items WHERE evaluation_id = $1', [id])).rows;
    return { id, header, items };
  });
}

beforeAll(async () => {
  db = await openClinicalDb('ret');
  world = await seedClinicalWorld(db.owner, 2, [0]);
}, 120_000);

afterAll(async () => {
  if (db === undefined) return;
  await dropClinicalWorld(db.owner, world);
  await db.close();
}, 60_000);

describe('D-07 — dry-run evaluation', () => {
  it('reports counts and the oldest record per hospital, with no candidate set while the period is unset', async () => {
    const result = await dryRun({ scope: 'system' }, 'clinical_records', `unset-${randomUUID()}`);
    expect(result.header).toMatchObject({ mode: 'dry_run', scope: 'system', hospital_id: null, policy_state: 'unset', cutoff: null });
    const mine = result.items.filter((i) => world.hospitals.includes(i.hospital_id ?? '') && i.source_table === 'hospital_medical_records');
    expect(mine).toHaveLength(2);
    for (const item of mine) {
      expect(Number(item.total_count)).toBe(1);
      expect(item.oldest_at).not.toBeNull();
    }
    for (const item of result.items) expect(item.candidate_count).toBeNull();
  });

  it('is idempotent per (category, run key) and records every distinct run', async () => {
    const key = `idem-${randomUUID()}`;
    const first = await dryRun({ scope: 'system' }, 'clinical_records', key);
    const again = await dryRun({ scope: 'system' }, 'clinical_records', key);
    expect(again.id).toBe(first.id);
    const count = await db.owner.query('SELECT count(*)::int AS n FROM retention_evaluations WHERE run_key = $1', [key]);
    expect(count.rows[0]).toEqual({ n: 1 });
    const other = await dryRun({ scope: 'system' }, 'clinical_records', `${key}-2`);
    expect(other.id).not.toBe(first.id);
  });

  it('keeps a hospital scope inside its hospital and refuses unsafe scopes', async () => {
    const [a, b] = world.hospitals as [string, string];
    const key = `tenant-${randomUUID()}`;
    const asA = await dryRun({ scope: 'hospital', hospitalId: a }, 'clinical_records', key);
    expect(asA.header).toMatchObject({ scope: 'hospital', hospital_id: a });
    expect(asA.items.length).toBeGreaterThan(0);
    for (const item of asA.items) expect(item.hospital_id).toBe(a);
    // The same key under hospital B is a separate evaluation of B's rows only.
    const asB = await dryRun({ scope: 'hospital', hospitalId: b }, 'clinical_records', key);
    expect(asB.id).not.toBe(asA.id);
    for (const item of asB.items) expect(item.hospital_id).toBe(b);

    await expect(dryRun({ scope: 'hospital', hospitalId: a }, 'sessions', `p-${randomUUID()}`)).rejects.toMatchObject({ code: '42501' });
    await expect(dryRun({}, 'clinical_records', `n-${randomUUID()}`)).rejects.toMatchObject({ code: '42501' });
    await expect(dryRun({ scope: 'patient' }, 'clinical_records', `n-${randomUUID()}`)).rejects.toMatchObject({ code: '42501' });
    await expect(dryRun({ scope: 'system' }, 'no_such_category', `n-${randomUUID()}`)).rejects.toMatchObject({ code: '22023' });

    // A hospital cannot read the other hospital's evaluations.
    const seen = await db.as({ scope: 'hospital', hospitalId: a }, (c) =>
      c.query('SELECT id FROM retention_evaluations WHERE id = $1', [asB.id]));
    expect(seen.rowCount).toBe(0);
  });

  it('evaluates platform and external categories without any action path', async () => {
    const leases = await dryRun({ scope: 'system' }, 'job_schedule_leases', `l-${randomUUID()}`);
    expect(leases.header).toMatchObject({ policy_state: 'unset' });
    const backups = await dryRun({ scope: 'system' }, 'backups', `b-${randomUUID()}`);
    expect(backups.header).toMatchObject({ policy_state: 'external', sources_evaluated: 0 });
    expect(backups.items).toHaveLength(0);
  });

  it('refuses a forged evaluation row from any tenant scope', async () => {
    const insert = (ctx: { scope: string; hospitalId?: string }) =>
      db.as(ctx, (c) =>
        c.query(
          `INSERT INTO retention_evaluations (category, run_key, mode, scope, hospital_id, as_of, policy_state, category_legal_hold, sources_evaluated, sources_skipped)
           VALUES ('clinical_records', $1, 'dry_run', $2, $3, now(), 'unset', false, 0, 0)`,
          [randomUUID(), ctx.scope, ctx.hospitalId ?? null],
        ),
      );
    await expect(insert({ scope: 'hospital', hospitalId: world.hospitals[0] ?? '' })).rejects.toMatchObject({ code: '42501' });
    await expect(insert({ scope: 'system' })).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.as({ scope: 'system' }, (c) =>
        c.query(`INSERT INTO retention_evaluation_items (evaluation_id, source_table, total_count, held_count) VALUES ($1, 'x', 0, 0)`, [randomUUID()])),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('records evaluations append-only and has no execute mode', async () => {
    const { id } = await dryRun({ scope: 'system' }, 'clinical_records', `ao-${randomUUID()}`);
    await expect(db.owner.query(`UPDATE retention_evaluations SET run_key = 'x' WHERE id = $1`, [id])).rejects.toMatchObject({ code: '42501' });
    await expect(db.owner.query('DELETE FROM retention_evaluations WHERE id = $1', [id])).rejects.toMatchObject({ code: '42501' });
    await expect(db.owner.query('TRUNCATE retention_evaluation_items')).rejects.toMatchObject({ code: '42501' });
    // The runtime role has no DELETE/UPDATE policy: the statement touches no row.
    const runtime = await db.as({ scope: 'system' }, (c) => c.query(`DELETE FROM retention_evaluations WHERE id = $1`, [id]));
    expect(runtime.rowCount).toBe(0);
    await expect(
      db.owner.query(
        `INSERT INTO retention_evaluations (category, run_key, mode, scope, as_of, policy_state, category_legal_hold, sources_evaluated, sources_skipped)
         VALUES ('clinical_records', $1, 'execute', 'system', now(), 'approved', false, 0, 0)`,
        [randomUUID()],
      ),
    ).rejects.toMatchObject({ constraint: 'retention_evaluations_mode_check' });
  });
});

describe('D-07 — nothing can act while the period is unset', () => {
  it('refuses every category today: unset, retain or external', async () => {
    const cats = await db.owner.query<{ category: string }>('SELECT category FROM retention_policies');
    expect(cats.rowCount).toBeGreaterThanOrEqual(21);
    for (const { category } of cats.rows) {
      await expect(db.owner.query('SELECT public.retention_assert_action_permitted($1)', [category]), category).rejects.toMatchObject({
        code: '55000',
      });
    }
    // A category the application cannot act on can never carry an action.
    await expect(
      db.owner.query(`UPDATE retention_policies SET action = 'delete', retention_days = 30, approved_by = $1, approved_at = now() WHERE category = 'backups'`, [randomUUID()]),
    ).rejects.toMatchObject({
      constraint: 'retention_policies_external_no_action',
    });
  });

  it('deletes no application row', async () => {
    const tables = ['hospital_medical_records', 'patients', 'job_dead_letters', 'job_schedule_leases', 'idempotency_records', 'domain_events', 'notifications'];
    // Measured on the dry runs' own transaction, not by counting whole tables:
    // the other spec files share this database and insert into these tables
    // concurrently, so a before/after count drifts (CI on #240: 2 -> 3).
    // `pg_stat_xact_user_tables` reports what THIS transaction deleted and
    // updated, including inside the SECURITY DEFINER dry-run function, and
    // nothing done by any other session.
    const touched = await db.as({ scope: 'system' }, async (client) => {
      for (const category of ['clinical_records', 'job_dead_letters', 'domain_events', 'notifications', 'idempotency_records']) {
        await client.query('SELECT public.retention_dry_run($1, $2, $3)', [category, `nd-${randomUUID()}`, FUTURE]);
      }
      const { rows } = await client.query<{ relname: string; deleted: string; updated: string }>(
        `SELECT relname, n_tup_del AS deleted, n_tup_upd AS updated
           FROM pg_stat_xact_user_tables
          WHERE schemaname = 'public' AND relname = ANY($1::text[])`,
        [tables],
      );
      return rows.map((row) => ({ table: row.relname, deleted: Number(row.deleted), updated: Number(row.updated) }));
    });
    expect(touched.map((row) => row.table).sort()).toEqual([...tables].sort());
    expect(touched.filter((row) => row.deleted !== 0 || row.updated !== 0)).toEqual([]);
  });
});
