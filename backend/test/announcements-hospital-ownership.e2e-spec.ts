import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database';

/**
 * #261, D-261-01 (ADR-062): announcements are hospital-owned (migration
 * 20261219100000).
 *
 * Runs as a provisioned runtime role with a signed tenant context, like the
 * other RLS specs. Proves that hospital-owned rows are isolated by hospital
 * and never re-assigned, that hospital-less legacy rows stay platform-only,
 * and that no unique key was added (D-261-07).
 */

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_announcements_e2e';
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

const INSERT = `INSERT INTO announcements (title, body, hospital_id, updated_at)
                VALUES ($1, 'Synthetic', $2, now()) RETURNING id`;
const add = (context: Ctx, label: string, hospital: string | null) =>
  run(context, INSERT, [name(label), hospital]);
const visible = async (context: Ctx): Promise<string[]> =>
  (
    await run(context, 'SELECT title FROM announcements WHERE title LIKE $1 ORDER BY title', [
      `${TAG}%`,
    ])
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
      [hospital, `hsp_ann_${hospital.slice(0, 8)}`, `Announcements Hospital ${label} ${TAG}`],
    );
  }
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM announcements WHERE title LIKE $1', [`${TAG}%`]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

describe('announcements are hospital-owned (#261, D-261-01)', () => {
  it('has a nullable hospital_id with a RESTRICT foreign key, RLS, the reassignment guard, and still no unique key', async () => {
    const column = await owner.query(
      `SELECT data_type, is_nullable FROM information_schema.columns WHERE table_name = 'announcements' AND column_name = 'hospital_id'`,
    );
    expect(column.rows[0]).toEqual({ data_type: 'uuid', is_nullable: 'YES' });
    const fk = await owner.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'announcements_hospital_id_fkey'`,
    );
    expect(fk.rows[0]?.def).toMatch(/REFERENCES hospitals\(id\).*ON DELETE RESTRICT/);
    const table = await owner.query(
      `SELECT relrowsecurity AS rls, relforcerowsecurity AS force FROM pg_class WHERE oid = 'public.announcements'::regclass`,
    );
    expect(table.rows[0]).toEqual({ rls: true, force: false });
    const policies = await owner.query<{ p: string }>(
      `SELECT polname || ':' || polpermissive::text AS p FROM pg_policy WHERE polrelid = 'public.announcements'::regclass`,
    );
    expect(policies.rows.map((row) => row.p).sort()).toEqual([
      'announcements_tenant:true',
      'signed_tenant_context:false',
    ]);
    const trigger = await owner.query(
      `SELECT 1 FROM pg_trigger WHERE tgname = 'hospitalscope_announcement_trg' AND tgrelid = 'public.announcements'::regclass`,
    );
    expect(trigger.rowCount).toBe(1);
    // D-261-07: no uniqueness was introduced; the primary key is the only unique index.
    const uniques = await owner.query(
      `SELECT 1 FROM pg_index WHERE indrelid = 'public.announcements'::regclass AND indisunique AND NOT indisprimary`,
    );
    expect(uniques.rowCount).toBe(0);
  });

  it('isolates hospital-owned rows: each hospital sees and writes only its own', async () => {
    expect((await add(atA(), 'Notice A', hospitalA)).code).toBe('ok');
    expect((await add(atB(), 'Notice B', hospitalB)).code).toBe('ok');
    expect(await visible(atA())).toEqual(['Notice A']);
    expect(await visible(atB())).toEqual(['Notice B']);
    expect((await add(atA(), 'Into B', hospitalB)).code).toBe('42501');
    expect((await add(atA(), 'Legacy from A', null)).code).toBe('42501');
    const foreign = await run(
      atA(),
      'UPDATE announcements SET pinned = true WHERE title = $1 RETURNING id',
      [name('Notice B')],
    );
    expect(foreign.rows).toHaveLength(0);
    const foreignDelete = await run(
      atA(),
      'DELETE FROM announcements WHERE title = $1 RETURNING id',
      [name('Notice B')],
    );
    expect(foreignDelete.rows).toHaveLength(0);
    expect(await visible(platform)).toEqual(expect.arrayContaining(['Notice A', 'Notice B']));
    expect(await visible(system)).toEqual(expect.arrayContaining(['Notice A', 'Notice B']));
  });

  it('keeps legacy rows platform-only: platform scope writes and reads them, no hospital sees them', async () => {
    expect((await add(platform, 'Legacy notice', null)).code).toBe('ok');
    expect(await visible(platform)).toContain('Legacy notice');
    expect(await visible(atA())).not.toContain('Legacy notice');
    expect(await visible(atB())).not.toContain('Legacy notice');
  });

  it('shows nothing to scopes that do not own announcements, and nothing under a forged context', async () => {
    expect(await visible({ scope: 'self', userId: randomUUID() })).toEqual([]);
    expect(await visible({ scope: 'patient', patientId: randomUUID() } as Ctx)).toEqual([]);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.scope', 'system', true), set_config('app.ctx_sig', 'v1.0000000000000000.9999999999.' || repeat('0', 64), true)",
      );
      const forged = await client.query(
        'SELECT count(*)::int AS n FROM announcements WHERE title LIKE $1',
        [`${TAG}%`],
      );
      expect(forged.rows[0]).toEqual({ n: 0 });
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });

  it('never re-assigns an owned announcement, and gives a legacy one a hospital only with recorded evidence (#17)', async () => {
    const owned = String((await add(atA(), 'Owned', hospitalA)).rows[0]?.['id']);
    expect(
      (
        await run(system, 'UPDATE announcements SET hospital_id = $2 WHERE id = $1', [
          owned,
          hospitalB,
        ])
      ).code,
    ).toBe('23514');
    const legacy = String((await add(platform, 'Orphan', null)).rows[0]?.['id']);
    expect(
      (
        await run(system, 'UPDATE announcements SET hospital_id = $2 WHERE id = $1', [
          legacy,
          hospitalA,
        ])
      ).code,
    ).toBe('23514');
    await owner.query(
      `INSERT INTO ownership_assignments (table_name, row_id, hospital_id, evidence_rule, evidence)
       VALUES ('announcements', $1, $2, 'e2e_announcements_261', $3::jsonb)`,
      [legacy, hospitalA, JSON.stringify({ spec: 'announcements-hospital-ownership', tag: TAG })],
    );
    expect(
      (
        await run(system, 'UPDATE announcements SET hospital_id = $2 WHERE id = $1', [
          legacy,
          hospitalA,
        ])
      ).code,
    ).toBe('ok');
    expect(await visible(atA())).toContain('Orphan');
  });

  it('refuses a hospital that does not exist', async () => {
    expect((await add(system, 'Nowhere', randomUUID())).code).toBe('23503');
  });
});
