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

import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import {
  type ClinicalDb,
  type ClinicalWorld,
  openClinicalDb,
  seedClinicalWorld,
} from './db-clinical-support';
import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';

let isolated: IsolatedDatabase;
let db: ClinicalDb;
let world: ClinicalWorld;
let admin: string;
let admin2: string;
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
  isolated = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'retholds');
  process.env['DATABASE_URL'] = isolated.url;
  db = await openClinicalDb('reth');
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
  // A SECOND platform administrator: a hold cannot be released by the user who placed it.
  admin2 = randomUUID();
  await db.owner.query(
    `INSERT INTO users (id, public_id, first_name, last_name, display_name, email, phone, role_id,
                        terms_accepted_at, privacy_accepted_at, updated_at)
     SELECT $1, $2, 'Hold', 'Admin Two', 'Hold Admin Two', $3, '+1 555 000 0004', r.id, now(), now(), now()
       FROM roles r WHERE r.code = 'admin'`,
    [admin2, `usr_ret2_${world.tag}`, `hold.admin2.${world.tag}@db-retention.e2e.test`],
  );
  await db.owner.query(`INSERT INTO platform_admin_grants (user_id, reason) VALUES ($1, 'retention e2e second')`, [admin2]);
  // createIsolatedDatabase may first wait for the cluster-role lock (#257).
}, 120_000 + CLUSTER_ROLE_LOCK_TIMEOUT_MS);

afterAll(async () => {
  if (db === undefined) return;
  // The policy / flag / hold changes above live in this throwaway database only: dropping it restores
  // everything, and the shared medora_test is never modified by this file.
  await db.close();
  await isolated.drop();
}, 60_000);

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
    // The creator cannot release their own hold (two-person rule), and the hold stays active.
    await expect(release(holdId, admin)).rejects.toMatchObject({ code: '42501', message: expect.stringContaining('placed it') as unknown });
    expect((await db.owner.query('SELECT released_at FROM legal_holds WHERE id = $1', [holdId])).rows[0]).toEqual({ released_at: null });
    await expect(assertFor(hospA, world.patient)).rejects.toMatchObject({ code: '55000' });
    expect((await release(holdId, admin2)).rows[0]).toEqual({ ok: true });
    expect((await release(holdId, admin2)).rows[0]).toEqual({ ok: false });
    for (const id of [holdB, userHold, hospitalHold]) await release(id, admin2);
    await setPolicy('notifications', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);
    await expect(db.owner.query('UPDATE legal_holds SET reason = $2 WHERE id = $1', [holdId, 'rewritten history'])).rejects.toMatchObject({ code: '42501' });
    await expect(db.owner.query('DELETE FROM legal_holds WHERE id = $1', [holdId])).rejects.toMatchObject({ code: '42501' });
    await expect(assertFor(hospA, world.patient)).resolves.toBeDefined();
    const released = await db.owner.query<{ released_by: string }>('SELECT released_by, released_at FROM legal_holds WHERE id = $1', [holdId]);
    expect(released.rows[0]?.released_by).toBe(admin2);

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

describe('D-07 — audit partition drop honours legal holds', () => {
  it('refuses while a hold is active on audit_logs and behaves as before without one', async () => {
    const drop = () => db.owner.query(`SELECT public.drop_audit_events_partition('audit_events_2001_01')`);
    await expect(drop()).resolves.toBeDefined(); // no hold: unchanged (the month does not exist: no-op)

    const hold = await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', ['audit_logs', 'user', world.users[0], world.hospitals[0], 'regulator request 44']));
    const holdId = hold.rows[0]?.id as string;
    expect((await db.owner.query('SELECT public.audit_retention_hold_active() AS h')).rows[0]).toEqual({ h: true });
    await expect(drop()).rejects.toMatchObject({ code: '55000' });

    await db.as({ scope: 'system', userId: admin2 }, (c) => c.query('SELECT public.release_legal_hold($1, $2)', [holdId, 'request closed']));
    await expect(drop()).resolves.toBeDefined();

    // The category flag blocks it too.
    await setPolicy('audit_logs', `legal_hold = true`);
    await expect(drop()).rejects.toMatchObject({ code: '55000' });
    await setPolicy('audit_logs', `legal_hold = false`);
  });
});

describe('D-07 — hold scope, two-person release, audit trail', () => {
  const place = (userId: string, category: string, type: string, subject: string, hospital: string | null, reason = 'court order 2026-31') =>
    db.as({ scope: 'system', userId }, (c) =>
      c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', [category, type, subject, hospital, reason]));
  const placePlatform = (userId: string, category: string, type: string, subject: string) =>
    db.as({ scope: 'system', userId }, (c) =>
      c.query<{ id: string }>('SELECT public.place_platform_legal_hold($1, $2, $3, $4) AS id', [category, type, subject, 'platform matter 2026-9']));
  const release = (id: string, userId: string) =>
    db.as({ scope: 'system', userId }, (c) => c.query('SELECT public.release_legal_hold($1, $2) AS ok', [id, 'matter closed']));

  it('keeps hospital holds hospital-scoped and enforces the scope CHECK', async () => {
    const [hospA, hospB] = world.hospitals as [string, string];
    const id = (await place(admin, 'clinical_records', 'patient', world.patient, hospA)).rows[0]?.id as string;
    expect((await db.owner.query('SELECT scope, hospital_id, placed_by FROM legal_holds WHERE id = $1', [id])).rows[0]).toEqual({
      scope: 'hospital', hospital_id: hospA, placed_by: admin });
    // Hospital B never reads A's hold; A reads its own.
    expect((await db.as({ scope: 'hospital', hospitalId: hospB }, (c) => c.query('SELECT 1 FROM legal_holds WHERE id = $1', [id]))).rowCount).toBe(0);
    expect((await db.as({ scope: 'hospital', hospitalId: hospA }, (c) => c.query('SELECT 1 FROM legal_holds WHERE id = $1', [id]))).rowCount).toBe(1);
    // The scope/hospital CHECK, even for the owner.
    const insert = (scope: string, hospital: string | null, type: string) =>
      db.owner.query(
        `INSERT INTO legal_holds (category, subject_type, subject_id, hospital_id, scope, reason, placed_by) VALUES ('clinical_records', $1, $2, $3, $4, 'direct insert', $5)`,
        [type, world.patient, hospital, scope, admin]);
    await expect(insert('hospital', null, 'patient')).rejects.toMatchObject({ code: '23514' });
    await expect(insert('platform', hospA, 'patient')).rejects.toMatchObject({ code: '23514' });
    await expect(insert('platform', null, 'hospital')).rejects.toMatchObject({ code: '23514' });
    await expect(insert('regional', hospA, 'patient')).rejects.toMatchObject({ code: '23514' });
    await release(id, admin2);
  });

  it('platform-scope holds: visible only to system scope acting for a platform admin, and they block in every hospital', async () => {
    const [hospA, hospB] = world.hospitals as [string, string];
    await setPolicy('clinical_records', `action = 'delete', retention_days = 1, approved_by = $1, approved_at = now()`, [randomUUID()]);
    const before = await dryRun({ scope: 'system' }, 'clinical_records', `p0-${randomUUID()}`, FUTURE);
    const candidatesBefore = sum(before.items, 'hospital_medical_records', 'candidate_count');

    await expect(placePlatform(world.users[0] ?? '', 'clinical_records', 'patient', world.patient)).rejects.toMatchObject({ code: '42501' });
    const id = (await placePlatform(admin, 'clinical_records', 'patient', world.patient)).rows[0]?.id as string;
    expect((await placePlatform(admin, 'clinical_records', 'patient', world.patient)).rows[0]?.id).toBe(id);
    expect((await db.owner.query('SELECT scope, hospital_id FROM legal_holds WHERE id = $1', [id])).rows[0]).toEqual({ scope: 'platform', hospital_id: null });

    const read = (ctx: { scope: string; hospitalId?: string; userId?: string }) =>
      db.as(ctx, (c) => c.query('SELECT id FROM legal_holds WHERE id = $1', [id])).then((r) => r.rowCount);
    expect(await read({ scope: 'hospital', hospitalId: hospA })).toBe(0);
    expect(await read({ scope: 'hospital', hospitalId: hospB })).toBe(0);
    expect(await read({ scope: 'system' })).toBe(0);                          // system without a user
    expect(await read({ scope: 'system', userId: world.users[0] ?? '' })).toBe(0);  // system acting for a non-admin
    expect(await read({ scope: 'system', userId: admin2 })).toBe(1);          // a platform administrator

    // It blocks matching deletion in EVERY hospital (guard) and drops the patient's rows from the candidate set.
    const assertFor = (hospital: string | null) =>
      db.owner.query('SELECT public.retention_assert_action_permitted($1, $2, $3, $4)', ['clinical_records', hospital, world.patient, null]);
    await expect(assertFor(hospA)).rejects.toMatchObject({ code: '55000' });
    await expect(assertFor(hospB)).rejects.toMatchObject({ code: '55000' });
    await expect(assertFor(null)).rejects.toMatchObject({ code: '55000' });
    await expect(
      db.owner.query('SELECT public.retention_assert_action_permitted($1, $2, $3, $4)', ['clinical_records', hospA, randomUUID(), null])).resolves.toBeDefined();
    const after = await dryRun({ scope: 'system' }, 'clinical_records', `p1-${randomUUID()}`, FUTURE);
    expect(sum(after.items, 'hospital_medical_records', 'candidate_count')).toBe(candidatesBefore - 2);
    // Hospital scope: its own hospital's rows of that patient are excluded too.
    const asA = await dryRun({ scope: 'hospital', hospitalId: hospA }, 'clinical_records', `p2-${randomUUID()}`, FUTURE);
    expect(sum(asA.items, 'hospital_medical_records', 'held_count')).toBe(1);

    // Two-person release; the creator is refused; the privileged-operations trail records both.
    await expect(release(id, admin)).rejects.toMatchObject({ code: '42501' });
    expect((await release(id, admin2)).rows[0]).toEqual({ ok: true });
    await expect(assertFor(hospA)).resolves.toBeDefined();
    await setPolicy('clinical_records', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);

    const trail = await db.owner.query<{ operation: string; detail: Record<string, unknown> }>(
      `SELECT operation, detail FROM app_rls_private.privileged_operations WHERE detail ->> 'hold' = $1 ORDER BY id`, [id]);
    expect(trail.rows.map((r) => r.operation)).toEqual(['retention.legal_hold.place', 'retention.legal_hold.release']);
    expect(trail.rows[0]?.detail).toMatchObject({ scope: 'platform', category: 'clinical_records', placed_by: admin });
    expect(trail.rows[1]?.detail).toMatchObject({ scope: 'platform', placed_by: admin, released_by: admin2 });
    expect(JSON.stringify(trail.rows)).not.toContain('platform matter'); // the reason is never copied into the trail
  });

  it('user-level and hospital-level holds both block (guard), and a failed placement leaves no trail', async () => {
    const [hospA] = world.hospitals as [string];
    const doctor = world.users[0] ?? '';
    await setPolicy('notifications', `action = 'delete', retention_days = 1, approved_by = $1, approved_at = now()`, [randomUUID()]);
    const user = (await place(admin, 'notifications', 'user', doctor, hospA)).rows[0]?.id as string;
    const guard = (hospital: string | null, userId: string | null) =>
      db.owner.query('SELECT public.retention_assert_action_permitted($1, $2, $3, $4)', ['notifications', hospital, null, userId]);
    await expect(guard(hospA, doctor)).rejects.toMatchObject({ code: '55000' });
    const hosp = (await place(admin, 'notifications', 'hospital', hospA, hospA)).rows[0]?.id as string;
    await expect(guard(hospA, randomUUID())).rejects.toMatchObject({ code: '55000' });
    const ops = async () => Number((await db.owner.query<{ n: string }>(`SELECT count(*) AS n FROM app_rls_private.privileged_operations WHERE operation LIKE 'retention.legal_hold.%'`)).rows[0]?.n);
    const n = await ops();
    await expect(place(world.users[0] ?? '', 'notifications', 'user', doctor, hospA)).rejects.toMatchObject({ code: '42501' });
    expect(await ops()).toBe(n);
    await release(user, admin2);
    await release(hosp, admin2);
    await setPolicy('notifications', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);
  });
});

describe('D-07 — dry run fields and read-only', () => {
  it('reports category, hold status, proposed action and counts, and the read-only core writes nothing', async () => {
    await setPolicy('clinical_records', `action = 'delete', retention_days = 1, approved_by = $1, approved_at = now()`, [randomUUID()]);
    const [hospA] = world.hospitals as [string];
    const hold = (await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', ['clinical_records', 'patient', world.patient, hospA, 'matter 2026-41']))).rows[0]?.id as string;

    const tables = ['medical_records', 'hospital_medical_records', 'retention_evaluations', 'retention_evaluation_items', 'legal_holds'];
    const snapshot = async () => {
      const out: Record<string, string> = {};
      for (const t of tables) out[t] = JSON.stringify((await db.owner.query(`SELECT count(*) AS n FROM ${t}`)).rows[0]);
      return out;
    };
    const before = await snapshot();
    const res = await db.as({ scope: 'system' }, async (c) => {
      await c.query('SET LOCAL transaction_read_only = on');
      const { rows } = await c.query<{ res: { category: string; state: string; action: string; category_hold: boolean; rows: { t: string; held: number; cand: number; total: number }[] } }>(
        'SELECT public.retention_dry_run_rows($1, $2) AS res', ['clinical_records', FUTURE]);
      // The recorder writes, so it is refused in a READ ONLY transaction.
      await c.query('SAVEPOINT s');
      await expect(c.query('SELECT public.retention_dry_run($1, $2, $3)', ['clinical_records', `ro-${randomUUID()}`, FUTURE])).rejects.toMatchObject({ code: '25006' });
      await c.query('ROLLBACK TO s');
      return rows[0]?.res;
    });
    expect(res).toMatchObject({ category: 'clinical_records', state: 'approved', action: 'delete', category_hold: false });
    const hmr = res?.rows.filter((r) => r.t === 'hospital_medical_records') ?? [];
    expect(hmr.reduce((n, r) => n + Number(r.held), 0)).toBeGreaterThanOrEqual(1);
    expect(await snapshot()).toEqual(before); // no source row, evaluation row or hold changed

    const { describeEligibility } = await import('../src/cli/retention-dry-run.service');
    expect(describeEligibility({ policyState: res?.state ?? '', policyAction: res?.action ?? null, categoryLegalHold: false, held: 1, candidates: 3 })).toEqual({
      proposedAction: 'delete', holdStatus: 'rows', reason: expect.stringContaining('eligible: 3') as unknown });
    await db.as({ scope: 'system', userId: admin2 }, (c) => c.query('SELECT public.release_legal_hold($1, $2)', [hold, 'matter closed']));
    await setPolicy('clinical_records', `action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL`);
  }, 120_000);
});

describe('Owner decision — audit partition deletion is paused', () => {
  const NAME = 'audit_events_2002_03';
  const drop = () => db.owner.query(`SELECT public.drop_audit_events_partition('${NAME}')`);
  const exists = async () => (await db.owner.query<{ r: string | null }>(`SELECT to_regclass('public.${NAME}')::text AS r`)).rows[0]?.r !== null;

  it('refuses by default and for every malformed approval; drops only a valid approved period', async () => {
    await db.owner.query(`SELECT create_audit_events_partition('2002-03-01'::date)`);
    expect((await db.owner.query('SELECT public.audit_partition_drop_days() AS d')).rows[0]).toEqual({ d: null });
    await expect(drop()).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('not approved') as unknown });
    expect(await exists()).toBe(true);

    // Not approved: archive instead of delete, period but no approver, approver but no period, retain.
    for (const sql of [
      `action = 'archive', retention_days = 30, approved_by = gen_random_uuid(), approved_at = now()`,
      `action = 'delete', retention_days = 30, approved_by = NULL, approved_at = NULL`,
      `action = 'retain', retention_days = NULL`,
    ]) {
      await setPolicy('audit_logs', 'action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL');
      await db.owner.query(`UPDATE retention_policies SET ${sql} WHERE category = 'audit_logs'`).catch(() => undefined);
      await expect(drop()).rejects.toMatchObject({ code: '55000' });
      expect(await exists()).toBe(true);
    }
    // The runtime role cannot approve anything.
    const attempt = await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query(`UPDATE retention_policies SET action = 'delete', retention_days = 1, approved_by = gen_random_uuid(), approved_at = now() WHERE category = 'audit_logs'`).then((r) => r.rowCount, () => 0));
    expect(attempt).toBe(0); // refused outright, or RLS leaves no row to update
    expect((await db.owner.query('SELECT public.audit_partition_drop_days() AS d')).rows[0]).toEqual({ d: null });

    // Approved but the month is inside the approved period: still refused.
    await setPolicy('audit_logs', `action = 'delete', retention_days = 36500, approved_by = gen_random_uuid(), approved_at = now()`);
    await expect(drop()).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('approved audit retention period') as unknown });
    expect(await exists()).toBe(true);

    // A hold still wins over an approval.
    const hold = (await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_legal_hold($1, $2, $3, $4, $5) AS id', ['audit_logs', 'user', world.users[0], world.hospitals[0], 'regulator request 52']))).rows[0]?.id as string;
    await setPolicy('audit_logs', `retention_days = 1`);
    await expect(drop()).rejects.toMatchObject({ code: '55000', message: expect.stringContaining('legal hold') as unknown });
    await db.as({ scope: 'system', userId: admin2 }, (c) => c.query('SELECT public.release_legal_hold($1, $2)', [hold, 'closed']));

    // Both open: dropped, and the drop is on the privileged trail with the approved period.
    await drop();
    expect(await exists()).toBe(false);
    const trail = await db.owner.query<{ detail: unknown }>(`SELECT detail FROM app_rls_private.privileged_operations WHERE operation = 'audit.retention.drop_partition' AND detail ->> 'partition' = $1`, [NAME]);
    expect(trail.rows[0]?.detail).toMatchObject({ approved_days: 1 });
    await setPolicy('audit_logs', 'action = NULL, retention_days = NULL, approved_by = NULL, approved_at = NULL');
  }, 120_000);
});

describe('Review M1/M2 — holdable categories and table-level two-person rule', () => {
  it('refuses a hold on a category whose deleter does not honour holds (0A000), and still accepts an enforced one', async () => {
    const [hospA] = world.hospitals as [string];
    const doctor = world.users[0] ?? '';
    for (const [category, type, subject] of [
      ['ai_conversations', 'user', doctor],
      ['ai_conversations', 'patient', world.patient],
      ['idempotency_records', 'user', doctor],
      ['sessions', 'user', doctor],
    ] as const) {
      await expect(
        db.as({ scope: 'system', userId: admin }, (c) =>
          c.query('SELECT public.place_legal_hold($1, $2, $3, $4, $5)', [category, type, subject, hospA, 'matter 2026-77'])),
        category,
      ).rejects.toMatchObject({ code: '0A000' });
      await expect(
        db.as({ scope: 'system', userId: admin }, (c) =>
          c.query('SELECT public.place_platform_legal_hold($1, $2, $3, $4)', [category, type, subject, 'matter 2026-77'])),
        `${category} platform`,
      ).rejects.toMatchObject({ code: '0A000' });
    }
    const enforced = (await db.owner.query<{ source_table: string }>('SELECT source_table FROM retention_sources WHERE holds_enforced ORDER BY 1')).rows.map((r) => r.source_table);
    expect(enforced).toContain('audit_events');
    expect(enforced).not.toContain('ai_conversations');
    expect(enforced).not.toContain('idempotency_records');
    expect(enforced).not.toContain('job_dead_letters');
    expect(enforced).not.toContain('job_schedule_leases');
    const ok = await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_platform_legal_hold($1, $2, $3, $4) AS id', ['notifications', 'user', doctor, 'matter 2026-78']));
    await db.as({ scope: 'system', userId: admin2 }, (c) => c.query('SELECT public.release_legal_hold($1, $2)', [ok.rows[0]?.id, 'matter closed']));
  });

  it('enforces the two-person rule and the audit trail in the table itself, for the owner too', async () => {
    const doctor = world.users[0] ?? '';
    const ops = async (id: string) =>
      (await db.owner.query<{ operation: string; detail: Record<string, unknown> }>(
        `SELECT operation, detail FROM app_rls_private.privileged_operations WHERE detail ->> 'hold' = $1 ORDER BY id`, [id])).rows;
    const inserted = await db.owner.query<{ id: string }>(
      `INSERT INTO legal_holds (category, subject_type, subject_id, hospital_id, scope, reason, placed_by)
       VALUES ('notifications', 'user', $1, NULL, 'platform', 'direct owner insert', $2) RETURNING id`, [doctor, admin]);
    const id = inserted.rows[0]?.id as string;
    expect((await ops(id)).map((o) => o.operation)).toEqual(['retention.legal_hold.place']); // exactly one row
    expect((await ops(id))[0]?.detail).toMatchObject({ scope: 'platform', placed_by: admin });

    await expect(
      db.owner.query(`UPDATE legal_holds SET released_by = placed_by, released_at = now(), release_reason = 'self release' WHERE id = $1`, [id]),
    ).rejects.toMatchObject({ code: '23514' });
    expect((await db.owner.query('SELECT released_at FROM legal_holds WHERE id = $1', [id])).rows[0]).toEqual({ released_at: null });
    expect(await ops(id)).toHaveLength(1);

    await db.owner.query(`UPDATE legal_holds SET released_by = $2, released_at = now(), release_reason = 'owner release' WHERE id = $1`, [id, admin2]);
    const after = await ops(id);
    expect(after.map((o) => o.operation)).toEqual(['retention.legal_hold.place', 'retention.legal_hold.release']);
    expect(after[1]?.detail).toMatchObject({ placed_by: admin, released_by: admin2 });
    expect(JSON.stringify(after)).not.toContain('direct owner insert');

    // Through the functions there is still exactly one row per change (no double audit).
    const viaFn = (await db.as({ scope: 'system', userId: admin }, (c) =>
      c.query<{ id: string }>('SELECT public.place_platform_legal_hold($1, $2, $3, $4) AS id', ['notifications', 'user', doctor, 'matter 2026-79']))).rows[0]?.id as string;
    await db.as({ scope: 'system', userId: admin2 }, (c) => c.query('SELECT public.release_legal_hold($1, $2)', [viaFn, 'matter closed']));
    expect((await ops(viaFn)).map((o) => o.operation)).toEqual(['retention.legal_hold.place', 'retention.legal_hold.release']);
  });
});
