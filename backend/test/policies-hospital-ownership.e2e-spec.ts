import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database';

/**
 * #261, D-261-02 (ADR-062): policies are hospital-owned (migration
 * 20261219110000).
 *
 * Runs as a provisioned runtime role with a signed tenant context, like the
 * other RLS specs. Proves that hospital-owned rows are isolated by hospital
 * and never re-assigned, that (title, version) is unique per hospital
 * (owner-approved, ADR-062 Q-1), and that every existing (legacy) row keeps
 * the original platform-wide rule, a soft-deleted policy still holding its key.
 */

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_policies_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const TAG = randomUUID().replaceAll('-', '').slice(0, 8);

let owner: Client;
let pool: Pool;
let hospitalA = '';
let hospitalB = '';

type Ctx = { scope: TenantScope; hospitalId?: string; userId?: string };
const platform: Ctx = { scope: 'platform' };
const system: Ctx = { scope: 'system' };
const atA = (): Ctx => ({ scope: 'hospital', hospitalId: hospitalA });
const atB = (): Ctx => ({ scope: 'hospital', hospitalId: hospitalB });
const name = (label: string): string => `${TAG} ${label}`;

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

/** One statement as the runtime role under a signed context; commits on success. */
async function run(
  context: Ctx,
  sql: string,
  params: unknown[] = [],
): Promise<{ code: string; rows: Record<string, unknown>[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const signed = contextStatement(context);
    await client.query(signed.text, signed.values);
    try {
      const result = await client.query(sql, params);
      await client.query('COMMIT');
      return { code: 'ok', rows: result.rows as Record<string, unknown>[] };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      return { code: (error as { code?: string }).code ?? 'unknown', rows: [] };
    }
  } finally {
    client.release();
  }
}

const INSERT = `INSERT INTO policies (title, category, summary, version, hospital_id, updated_at)
                VALUES ($1, 'Clinical', 'Synthetic', $2, $3, now()) RETURNING id`;
const add = (context: Ctx, label: string, version: string, hospital: string | null) =>
  run(context, INSERT, [name(label), version, hospital]);
const visible = async (context: Ctx): Promise<string[]> =>
  (
    await run(context, 'SELECT title FROM policies WHERE title LIKE $1 ORDER BY title', [`${TAG}%`])
  ).rows.map((row) => String(row['title']).slice(TAG.length + 1));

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
      [hospital, `hsp_pol_${hospital.slice(0, 8)}`, `Policies Hospital ${label} ${TAG}`],
    );
  }
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM policies WHERE title LIKE $1', [`${TAG}%`]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

describe('policies are hospital-owned (#261, D-261-02)', () => {
  it('has a nullable hospital_id with a RESTRICT foreign key, RLS, the reassignment guard and both partial uniques', async () => {
    const column = await owner.query(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'policies' AND column_name = 'hospital_id'`,
    );
    expect(column.rows[0]).toEqual({ data_type: 'uuid', is_nullable: 'YES' });
    const fk = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'policies_hospital_id_fkey'`,
    );
    expect(fk.rows[0]?.def).toMatch(/REFERENCES hospitals\(id\).*ON DELETE RESTRICT/);
    const table = await owner.query(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = 'public.policies'::regclass`,
    );
    expect(table.rows[0]).toEqual({ rls: true, force: false });
    const policies = await owner.query<{ p: string }>(
      `SELECT polname || ':' || polpermissive::text AS p FROM pg_policy WHERE polrelid = 'public.policies'::regclass`,
    );
    expect(policies.rows.map((row) => row.p).sort()).toEqual([
      'policies_tenant:true',
      'signed_tenant_context:false',
    ]);
    const trigger = await owner.query(
      `SELECT 1 FROM pg_trigger WHERE tgname = 'hospitalscope_policy_trg' AND tgrelid = 'public.policies'::regclass`,
    );
    expect(trigger.rowCount).toBe(1);
    const indexes = await owner.query<{ name: string; def: string }>(
      `SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS def FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE i.indrelid = 'public.policies'::regclass AND i.indisunique AND NOT i.indisprimary ORDER BY 1`,
    );
    expect(indexes.rows.map((row) => row.name)).toEqual([
      'policies_hospital_title_version_key',
      'policies_title_version_key',
    ]);
    expect(indexes.rows[0]?.def).toMatch(
      /\(hospital_id, title, version\) WHERE \(hospital_id IS NOT NULL\)$/,
    );
    expect(indexes.rows[1]?.def).toMatch(/\(title, version\) WHERE \(hospital_id IS NULL\)$/);
  });

  it('keeps legacy rows exactly as before: (title, version) unique platform-wide, a retired policy still holding its key', async () => {
    const created = await add(platform, 'Legacy', '1', null);
    expect(created.code).toBe('ok');
    expect((await add(platform, 'Legacy', '1', null)).code).toBe('23505');
    const id = String(created.rows[0]?.['id']);
    expect(
      (await run(platform, 'UPDATE policies SET deleted_at = now() WHERE id = $1', [id])).code,
    ).toBe('ok');
    expect((await add(platform, 'Legacy', '1', null)).code).toBe('23505');
    // A later version of the same title is still free, as before.
    expect((await add(platform, 'Legacy', '2', null)).code).toBe('ok');
  });

  it('is unique per hospital: the same title and version at two hospitals, never twice at one, a retired one still holding its key', async () => {
    const inA = await add(atA(), 'Shared', '1', hospitalA);
    expect(inA.code).toBe('ok');
    expect((await add(atB(), 'Shared', '1', hospitalB)).code).toBe('ok');
    expect((await add(atA(), 'Shared', '1', hospitalA)).code).toBe('23505');
    // A legacy row with the same title and version does not collide with a hospital's.
    expect((await add(platform, 'Shared', '1', null)).code).toBe('ok');
    const id = String(inA.rows[0]?.['id']);
    expect(
      (await run(atA(), 'UPDATE policies SET deleted_at = now() WHERE id = $1', [id])).code,
    ).toBe('ok');
    expect((await add(atA(), 'Shared', '1', hospitalA)).code).toBe('23505');
  });

  it('isolates hospital-owned rows: each hospital sees and writes only its own', async () => {
    expect((await add(atA(), 'Policy A', '1', hospitalA)).code).toBe('ok');
    expect((await add(atB(), 'Policy B', '1', hospitalB)).code).toBe('ok');
    expect(await visible(atA())).toContain('Policy A');
    expect(await visible(atA())).not.toContain('Policy B');
    expect(await visible(atB())).toContain('Policy B');
    expect(await visible(atB())).not.toContain('Policy A');
    expect((await add(atA(), 'Into B', '1', hospitalB)).code).toBe('42501');
    expect((await add(atA(), 'Legacy from A', '1', null)).code).toBe('42501');
    const foreign = await run(
      atA(),
      'UPDATE policies SET summary = $2 WHERE title = $1 RETURNING id',
      [name('Policy B'), 'x'],
    );
    expect(foreign.rows).toHaveLength(0);
    expect(await visible(atA())).not.toContain('Legacy');
    expect(await visible(platform)).toEqual(
      expect.arrayContaining(['Policy A', 'Policy B', 'Legacy']),
    );
    expect(await visible(system)).toEqual(
      expect.arrayContaining(['Policy A', 'Policy B', 'Legacy']),
    );
  });

  it('shows nothing to scopes that do not own policies, and nothing under a forged context', async () => {
    expect(await visible({ scope: 'self', userId: randomUUID() })).toEqual([]);
    expect(await visible({ scope: 'patient', patientId: randomUUID() } as Ctx)).toEqual([]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.scope', 'system', true), set_config('app.ctx_sig', 'v1.0000000000000000.9999999999.' || repeat('0', 64), true)",
      );
      const forged = await client.query(
        'SELECT count(*)::int AS n FROM policies WHERE title LIKE $1',
        [`${TAG}%`],
      );
      expect(forged.rows[0]).toEqual({ n: 0 });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('never re-assigns an owned policy, and gives a legacy one a hospital only with recorded evidence (#17)', async () => {
    const owned = String((await add(atA(), 'Owned', '1', hospitalA)).rows[0]?.['id']);
    expect(
      (await run(system, 'UPDATE policies SET hospital_id = $2 WHERE id = $1', [owned, hospitalB]))
        .code,
    ).toBe('23514');
    const legacy = String((await add(platform, 'Orphan', '1', null)).rows[0]?.['id']);
    expect(
      (await run(system, 'UPDATE policies SET hospital_id = $2 WHERE id = $1', [legacy, hospitalA]))
        .code,
    ).toBe('23514');
    await owner.query(
      `INSERT INTO ownership_assignments (table_name, row_id, hospital_id, evidence_rule, evidence)
       VALUES ('policies', $1, $2, 'e2e_policies_261', $3::jsonb)`,
      [legacy, hospitalA, JSON.stringify({ spec: 'policies-hospital-ownership', tag: TAG })],
    );
    expect(
      (await run(system, 'UPDATE policies SET hospital_id = $2 WHERE id = $1', [legacy, hospitalA]))
        .code,
    ).toBe('ok');
    expect(await visible(atA())).toContain('Orphan');
  });

  it('refuses a hospital that does not exist', async () => {
    expect((await add(system, 'Nowhere', '1', randomUUID())).code).toBe('23503');
  });
});
