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
let admin: string;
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

const sum = (items: Item[], table: string, field: 'total_count' | 'held_count' | 'candidate_count'): number =>
  items.filter((i) => i.source_table === table).reduce((n, i) => n + Number(i[field] ?? 0), 0);

async function setPolicy(category: string, sql: string, params: unknown[] = []): Promise<void> {
  await db.owner.query(`UPDATE retention_policies SET ${sql} WHERE category = '${category}'`, params);
}

beforeAll(async () => {
  db = await openClinicalDb('ret');
  world = await seedClinicalWorld(db.owner, 2, [0]);
  // A platform administrator (the only identity allowed to place or release a hold).
  admin = randomUUID();
  await db.owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Hold', 'Admin', 'Hold Admin', $3, '+1 555 000 0003', r.id, now(), now(), now()
       FROM roles r WHERE r.code = 'admin'`,
    [admin, `usr_ret_${world.tag}`, `hold.admin.${world.tag}@db-retention.e2e.test`],
  );
  await db.owner.query(`INSERT INTO platform_admin_grants (user_id, reason) VALUES ($1, 'retention e2e')`, [admin]);
}, 120_000);

afterAll(async () => {
  if (db === undefined) return;
  await setPolicy('clinical_records', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL, legal_hold = false`);
  await db.owner.query(`UPDATE retention_policies SET legal_hold = false WHERE category = 'audit_logs'`);
  await setPolicy('notifications', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);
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

describe('D-07 — legal holds and the candidate set', () => {
  it('excludes held subjects from the candidate set and refuses unauthorised placement', async () => {
    await setPolicy('clinical_records', `action = 'delete', retention_days = 1, approved_by = $1, approved_at = now()`, [randomUUID()]);
    const before = await dryRun({ scope: 'system' }, 'clinical_records', `c0-${randomUUID()}`, FUTURE);
    expect(before.header).toMatchObject({ policy_state: 'approved' });
    const candidatesBefore = sum(before.items, 'hospital_medical_records', 'candidate_count');
    expect(candidatesBefore).toBeGreaterThanOrEqual(2);

    const [hospA, hospB] = world.hospitals as [string, string];
    const doctor = world.users[0] ?? '';
    const place = (ctx: { scope: string; userId?: string; hospitalId?: string }, hospital: string | null = hospA, type = 'patient', subject = world.patient) =>
      db.as(ctx, (c) => c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', ['clinical_records', type, subject, hospital, 'court order 2026-17']));
    // Not an admin / not system scope / hospital scope / no hospital: refused.
    await expect(place({ scope: 'system', userId: doctor })).rejects.toMatchObject({ code: '42501' });
    await expect(place({ scope: 'system' })).rejects.toMatchObject({ code: '42501' });
    await expect(place({ scope: 'hospital', hospitalId: hospA, userId: admin })).rejects.toMatchObject({ code: '42501' });
    await expect(place({ scope: 'system', userId: admin }, null)).rejects.toMatchObject({ code: '22023' });
    // Direct writes by the runtime role are refused: no write policy exists.
    await expect(
      db.as({ scope: 'system', userId: admin }, (c) =>
        c.query(`INSERT INTO legal_holds (category, subject_type, subject_id, hospital_id, reason, placed_by) VALUES ('clinical_records','patient',$1,$2,'direct insert',$3)`, [world.patient, hospA, admin])),
    ).rejects.toMatchObject({ code: '42501' });

    const holdA = (await place({ scope: 'system', userId: admin }, hospA)).rows[0]?.id as string;
    const holdB = (await place({ scope: 'system', userId: admin }, hospB)).rows[0]?.id as string;
    expect(holdA).toBeTruthy();
    expect((await place({ scope: 'system', userId: admin }, hospA)).rows[0]?.id).toBe(holdA); // placing twice is a no-op

    const after = await dryRun({ scope: 'system' }, 'clinical_records', `c1-${randomUUID()}`, FUTURE);
    expect(sum(after.items, 'hospital_medical_records', 'held_count')).toBeGreaterThanOrEqual(2);
    expect(sum(after.items, 'hospital_medical_records', 'candidate_count')).toBe(candidatesBefore - 2);

    // A hospital scope excludes its own held subject...
    const asA = await dryRun({ scope: 'hospital', hospitalId: hospA }, 'clinical_records', `c2-${randomUUID()}`, FUTURE);
    expect(sum(asA.items, 'hospital_medical_records', 'held_count')).toBe(1);
    // ...and can never read another hospital's hold or its reason.
    const readB = await db.as({ scope: 'hospital', hospitalId: hospB }, (c) => c.query<{ id: string; hospital_id: string }>('SELECT id, hospital_id FROM legal_holds'));
    expect(readB.rows.map((r) => r.id)).not.toContain(holdA);
    expect(readB.rows.every((r) => r.hospital_id === hospB)).toBe(true);
    const crossRead = await db.as({ scope: 'hospital', hospitalId: hospB }, (c) => c.query('SELECT reason FROM legal_holds WHERE id = $1', [holdA]));
    expect(crossRead.rowCount).toBe(0);

    // The guard: ANY applicable hold refuses (hospital, patient, user); unrelated subjects are permitted.
    const assertFor = (hospital: string | null, patient: string | null, user: string | null = null) =>
      db.owner.query('SELECT public.retention_assert_action_permitted($1, $2, $3, $4)', ['clinical_records', hospital, patient, user]);
    await expect(assertFor(hospA, world.patient)).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('legal hold') as unknown });
    await expect(assertFor(null, world.patient)).rejects.toMatchObject({ code: '55000' });
    await expect(assertFor(null, null)).rejects.toMatchObject({ code: '55000' }); // category-wide while holds exist
    await expect(assertFor(hospA, randomUUID())).resolves.toBeDefined();
    // A user hold (notifications has a user key): the guard checks the user as well.
    await setPolicy('notifications', `action = 'delete', retention_days = 1, approved_by = $1, approved_at = now()`, [randomUUID()]);
    const userHoldRows = await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', ['notifications', 'user', doctor, hospA, 'subpoena 88']),
    );
    const userHold = userHoldRows.rows[0]?.id as string;
    const assertNotif = (hospital: string | null, patient: string | null, user: string | null) =>
      db.owner.query('SELECT public.retention_assert_action_permitted($1, $2, $3, $4)', ['notifications', hospital, patient, user]);
    await expect(assertNotif(hospA, randomUUID(), doctor)).rejects.toMatchObject({ code: '55000' });
    await expect(assertNotif(hospB, randomUUID(), doctor)).resolves.toBeDefined(); // the user hold is hospital A's
    await expect(assertNotif(hospA, randomUUID(), randomUUID())).resolves.toBeDefined();
    const hospitalHold = (await place({ scope: 'system', userId: admin }, hospA, 'hospital', hospA)).rows[0]?.id as string;
    await expect(assertFor(hospA, randomUUID())).rejects.toMatchObject({ code: '55000' }); // hospital hold covers every subject of A
    await expect(assertFor(hospB, randomUUID())).resolves.toBeDefined();

    // Release: admin only, once; history stays.
    const release = (id: string, userId: string) =>
      db.as({ scope: 'system', userId }, (c) => c.query('SELECT public.release_legal_hold($1, $2) AS ok', [id, 'court order withdrawn']));
    const holdId = holdA;
    await expect(release(holdId, doctor)).rejects.toMatchObject({ code: '42501' });
    expect((await release(holdId, admin)).rows[0]).toEqual({ ok: true });
    expect((await release(holdId, admin)).rows[0]).toEqual({ ok: false });
    for (const id of [holdB, userHold, hospitalHold]) await release(id, admin);
    await setPolicy('notifications', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);
    await expect(db.owner.query('UPDATE legal_holds SET reason = $2 WHERE id = $1', [holdId, 'rewritten history'])).rejects.toMatchObject({ code: '42501' });
    await expect(db.owner.query('DELETE FROM legal_holds WHERE id = $1', [holdId])).rejects.toMatchObject({ code: '42501' });
    await expect(assertFor(hospA, world.patient)).resolves.toBeDefined();
    const released = await db.owner.query<{ released_by: string }>('SELECT released_by, released_at FROM legal_holds WHERE id = $1', [holdId]);
    expect(released.rows[0]?.released_by).toBe(admin);

    // The category flag excludes everything.
    await setPolicy('clinical_records', `action = 'archive', legal_hold = true`);
    const flagged = await dryRun({ scope: 'system' }, 'clinical_records', `c3-${randomUUID()}`, FUTURE);
    expect(sum(flagged.items, 'hospital_medical_records', 'candidate_count')).toBe(0);
    await expect(assertFor(hospA, randomUUID())).rejects.toMatchObject({ code: '55000' });
    await setPolicy('clinical_records', `legal_hold = false`);
  });

  it('refuses a hold no source could match', async () => {
    await expect(
      db.as({ scope: 'system', userId: admin }, (c) =>
        c.query('SELECT public.place_legal_hold($1, $2, $3, $4, $5)', ['job_dead_letters', 'patient', world.patient, world.hospitals[0], 'nothing keyed by patient'])),
    ).rejects.toMatchObject({ code: '22023' });
  });
});

describe('D-07 — nothing can act while the period is unset', () => {
  it('refuses every category today: unset, retain or external', async () => {
    await setPolicy('clinical_records', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);
    const cats = await db.owner.query<{ category: string }>('SELECT category FROM retention_policies');
    expect(cats.rowCount).toBeGreaterThanOrEqual(21);
    for (const { category } of cats.rows) {
      await expect(db.owner.query('SELECT public.retention_assert_action_permitted($1)', [category]), category).rejects.toMatchObject({
        code: '55000',
      });
    }
    // A category the application cannot act on can never carry an action.
    await expect(setPolicy('backups', `action = 'delete', retention_days = 30, approved_by = '${randomUUID()}', approved_at = now()`)).rejects.toMatchObject({
      constraint: 'retention_policies_external_no_action',
    });
  });

  it('deletes no application row', async () => {
    const tables = ['hospital_medical_records', 'patients', 'job_dead_letters', 'job_schedule_leases', 'idempotency_records', 'domain_events', 'notifications'];
    const count = async () =>
      Promise.all(tables.map(async (t) => Number((await db.owner.query<{ n: string }>(`SELECT count(*) AS n FROM ${t}`)).rows[0]?.n)));
    const before = await count();
    for (const category of ['clinical_records', 'job_dead_letters', 'domain_events', 'notifications', 'idempotency_records']) {
      await dryRun({ scope: 'system' }, category, `nd-${randomUUID()}`, FUTURE);
    }
    expect(await count()).toEqual(before);
  });
});

describe('D-07 — audit partition drop honours legal holds', () => {
  it('refuses while a hold is active on audit_logs and behaves as before without one', async () => {
    const drop = () => db.owner.query(`SELECT public.drop_audit_events_partition('audit_events_2001_01')`);
    await expect(drop()).resolves.toBeDefined(); // no hold: unchanged (the month does not exist: no-op)

    const hold = await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', ['audit_logs', 'user', world.users[0], world.hospitals[0], 'regulator request 44']));
    const holdId = hold.rows[0]?.id as string;
    expect((await db.owner.query('SELECT public.audit_retention_hold_active() AS h')).rows[0]).toEqual({ h: true });
    await expect(drop()).rejects.toMatchObject({ code: '55000' });

    await db.as({ scope: 'system', userId: admin }, (c) => c.query('SELECT public.release_legal_hold($1, $2)', [holdId, 'request closed']));
    await expect(drop()).resolves.toBeDefined();

    // The category flag blocks it too.
    await setPolicy('audit_logs', `legal_hold = true`);
    await expect(drop()).rejects.toMatchObject({ code: '55000' });
    await setPolicy('audit_logs', `legal_hold = false`);
  });
});
