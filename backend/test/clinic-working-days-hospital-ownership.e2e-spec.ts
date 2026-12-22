import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database';

/**
 * #261 (D-02): the working week is hospital-owned (migration 20261218110000).
 *
 * Runs as a provisioned runtime role with a signed tenant context, like the
 * other RLS specs. The hospital-less rows are the platform-wide default:
 * every hospital reads them, only platform and system scope write them. A
 * hospital reads and writes its own seven rows and never another's.
 *
 * The default rows are shared with other specs, so this spec never changes
 * them: it proves the refusals against them, and writes only rows of its own
 * two hospitals.
 */

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_working_days_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const TAG = randomUUID().replaceAll('-', '').slice(0, 8);

let owner: Client;
let pool: Pool;
let hospitalA = '';
let hospitalB = '';

type Ctx = { scope: TenantScope; hospitalId?: string; userId?: string; patientId?: string };
const platform: Ctx = { scope: 'platform' };
const system: Ctx = { scope: 'system' };
const atA = (): Ctx => ({ scope: 'hospital', hospitalId: hospitalA });
const atB = (): Ctx => ({ scope: 'hospital', hospitalId: hospitalB });

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

/** One statement as the runtime role under a signed context; rolled back unless `commit`. */
async function run(
  context: Ctx,
  sql: string,
  params: unknown[] = [],
  commit = false,
): Promise<{ code: string; rows: Record<string, unknown>[]; count: number }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const signed = contextStatement(context);
    await client.query(signed.text, signed.values);
    try {
      const result = await client.query(sql, params);
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
      return {
        code: 'ok',
        rows: result.rows as Record<string, unknown>[],
        count: result.rowCount ?? 0,
      };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return { code: (error as { code?: string }).code ?? 'unknown', rows: [], count: 0 };
    }
  } finally {
    client.release();
  }
}

const INSERT = `INSERT INTO clinic_working_days (hospital_id, day, open, start_time, end_time, break_label, updated_at)
                VALUES ($1, $2::weekday, true, '09:00', '13:00', $3, now()) RETURNING id`;
const insertDay = (context: Ctx, hospital: string | null, day: string, commit = false) =>
  run(context, INSERT, [hospital, day, TAG], commit);
/** The hospitals (or 'default') whose rows this context sees. */
async function visibleOwners(context: Ctx): Promise<string[]> {
  const result = await run(
    context,
    `SELECT DISTINCT coalesce(hospital_id::text, 'default') AS owner FROM clinic_working_days
      WHERE hospital_id IS NULL OR hospital_id = ANY($1::uuid[]) ORDER BY 1`,
    [[hospitalA, hospitalB]],
  );
  return result.rows.map((row) => String(row['owner'])).sort();
}

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(
    join(__dirname, '../prisma/roles/provision-runtime-role.sql'),
    'utf8',
  )
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  await installContextKey(owner);
  hospitalA = randomUUID();
  hospitalB = randomUUID();
  for (const [hospital, label] of [
    [hospitalA, 'A'],
    [hospitalB, 'B'],
  ] as const) {
    await owner.query(
      `INSERT INTO hospitals (id, public_id, name, updated_at) VALUES ($1, $2, $3, now())`,
      [hospital, `hsp_cwd_${hospital.slice(0, 8)}`, `Working Days Hospital ${label} ${TAG}`],
    );
  }
  // A default row must exist for the read and refusal checks; Monday is
  // created only if no other spec has written the default week yet.
  await owner.query(
    `INSERT INTO clinic_working_days (day, open, start_time, end_time, updated_at)
     SELECT 'Mon', true, '08:00', '17:00', now()
      WHERE NOT EXISTS (SELECT 1 FROM clinic_working_days WHERE hospital_id IS NULL AND day = 'Mon')`,
  );
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM clinic_working_days WHERE hospital_id = ANY($1::uuid[])', [
    [hospitalA, hospitalB],
  ]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

describe('clinic_working_days is hospital-owned (#261)', () => {
  it('has a surrogate key, a nullable hospital_id with a RESTRICT FK, both unique keys, the guard trigger and RLS', async () => {
    const pk = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'clinic_working_days_pkey'`,
    );
    expect(pk.rows[0]?.def).toBe('PRIMARY KEY (id)');
    const column = await owner.query(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'clinic_working_days' AND column_name = 'hospital_id'`,
    );
    expect(column.rows[0]).toEqual({ data_type: 'uuid', is_nullable: 'YES' });
    const fk = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'clinic_working_days_hospital_id_fkey'`,
    );
    expect(fk.rows[0]?.def).toMatch(/REFERENCES hospitals\(id\).*ON DELETE RESTRICT/);
    const indexes = await owner.query<{ name: string; def: string }>(
      `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE i.indrelid = 'public.clinic_working_days'::regclass AND i.indisunique AND NOT i.indisprimary ORDER BY 1`,
    );
    expect(indexes.rows.map((row) => row.name)).toEqual([
      'clinic_working_days_hospital_day_key',
      'clinic_working_days_legacy_day_key',
    ]);
    expect(indexes.rows[0]?.def).toMatch(/\(hospital_id, day\)$/);
    expect(indexes.rows[1]?.def).toMatch(/\(day\) WHERE \(hospital_id IS NULL\)$/);
    const table = await owner.query(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = 'public.clinic_working_days'::regclass`,
    );
    expect(table.rows[0]).toEqual({ rls: true, force: false });
    const policies = await owner.query<{ p: string }>(
      `SELECT polname || ':' || polcmd::text || ':' || polpermissive::text AS p FROM pg_policy
        WHERE polrelid = 'public.clinic_working_days'::regclass ORDER BY 1`,
    );
    expect(policies.rows.map((row) => row.p)).toEqual([
      'clinic_working_days_delete:d:true',
      'clinic_working_days_insert:a:true',
      'clinic_working_days_read:r:true',
      'clinic_working_days_update:w:true',
      'signed_tenant_context:*:false',
    ]);
    const trigger = await owner.query(
      `SELECT 1 FROM pg_trigger WHERE tgname = 'hospitalscope_working_day_trg' AND tgrelid = 'public.clinic_working_days'::regclass`,
    );
    expect(trigger.rowCount).toBe(1);
  });

  it('lets each hospital write and read its own week, and see the default, never another hospital’s week', async () => {
    expect((await insertDay(atA(), hospitalA, 'Mon', true)).code).toBe('ok');
    expect((await insertDay(atB(), hospitalB, 'Mon', true)).code).toBe('ok');
    expect(await visibleOwners(atA())).toEqual([hospitalA, 'default'].sort());
    expect(await visibleOwners(atB())).toEqual([hospitalB, 'default'].sort());
    expect(await visibleOwners(platform)).toEqual([hospitalA, hospitalB, 'default'].sort());
    expect(await visibleOwners(system)).toEqual([hospitalA, hospitalB, 'default'].sort());
  });

  it('refuses a hospital writing another hospital’s week or the default', async () => {
    expect((await insertDay(atA(), hospitalB, 'Tue')).code).toBe('42501');
    expect((await insertDay(atA(), null, 'Tue')).code).toBe('42501');
    const updateForeign = await run(
      atA(),
      `UPDATE clinic_working_days SET open = false WHERE hospital_id = $1`,
      [hospitalB],
    );
    expect(updateForeign).toMatchObject({ code: 'ok', count: 0 });
    const updateDefault = await run(
      atA(),
      `UPDATE clinic_working_days SET open = false WHERE hospital_id IS NULL`,
    );
    expect(updateDefault).toMatchObject({ code: 'ok', count: 0 });
    const deleteDefault = await run(
      atA(),
      `DELETE FROM clinic_working_days WHERE hospital_id IS NULL`,
    );
    expect(deleteDefault).toMatchObject({ code: 'ok', count: 0 });
  });

  it('keeps one row per (hospital, day) and one default row per day', async () => {
    expect((await insertDay(atA(), hospitalA, 'Mon')).code).toBe('23505');
    expect((await insertDay(platform, null, 'Mon')).code).toBe('23505');
    // The same day at another hospital is free (rolled back).
    expect((await insertDay(atB(), hospitalB, 'Wed')).code).toBe('ok');
  });

  it('shows nothing to scopes that do not own working weeks, and nothing under a forged context', async () => {
    expect(await visibleOwners({ scope: 'self', userId: randomUUID() })).toEqual([]);
    expect(await visibleOwners({ scope: 'patient', patientId: randomUUID() })).toEqual([]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.scope', 'system', true), set_config('app.ctx_sig', 'v1.0000000000000000.9999999999.' || repeat('0', 64), true)",
      );
      const forged = await client.query('SELECT count(*)::int AS n FROM clinic_working_days');
      expect(forged.rows[0]).toEqual({ n: 0 });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('never re-assigns a hospital’s row, and refuses a hospital that does not exist', async () => {
    const mine = await run(
      atA(),
      `SELECT id FROM clinic_working_days WHERE hospital_id = $1 AND day = 'Mon'`,
      [hospitalA],
    );
    const id = String(mine.rows[0]?.['id']);
    expect(
      (
        await run(system, 'UPDATE clinic_working_days SET hospital_id = $2 WHERE id = $1', [
          id,
          hospitalB,
        ])
      ).code,
    ).toBe('23514');
    expect((await insertDay(system, randomUUID(), 'Fri')).code).toBe('23503');
  });
});
