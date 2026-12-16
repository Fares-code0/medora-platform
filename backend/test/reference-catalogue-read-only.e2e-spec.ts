import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database';

/**
 * G-7 (database readiness audit, 2026-12-16): the twelve global reference
 * catalogues are read-only for the runtime role (migration 20261216110000),
 * as RLS_DESIGN.md Appendix A documents. Reads are unchanged; writes by any
 * role RLS binds are refused; the owner (migrations, seeds) is unaffected.
 */

const TABLES = [
  'ai_prompt_templates', 'chronic_conditions', 'doctor_specialties', 'drug_interactions',
  'icd_codes', 'lab_analyte_specs', 'lab_test_catalogue', 'medication_monographs',
  'medication_strengths', 'medications', 'specialties', 'visit_types',
] as const;

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_ref_ro_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;

let owner: Client;
let pool: Pool;
let hospitalId: string;
let seededLink: { doctor_id: string; specialty_id: string } | undefined;
let seededMonograph: string | undefined;

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

/** Runs `sql` as the runtime role in one transaction, optionally under a signed context; always rolls back. */
async function asRuntime(
  context: { scope: TenantScope; hospitalId?: string } | null,
  sql: string,
): Promise<{ code: string; rowCount: number; rows: Record<string, unknown>[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (context !== null) {
      const signed = contextStatement(context);
      await client.query(signed.text, signed.values);
    }
    try {
      const result = await client.query(sql);
      return { code: 'ok', rowCount: result.rowCount ?? 0, rows: result.rows as Record<string, unknown>[] };
    } catch (error) {
      return { code: (error as { code?: string }).code ?? 'unknown', rowCount: 0, rows: [] };
    }
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    client.release();
  }
}

beforeAll(async () => {
  owner = new Client({ connectionString: OWNER_URL });
  await owner.connect();
  const ownerRole = (await owner.query<{ r: string }>('SELECT current_user AS r')).rows[0]?.r ?? '';
  const template = readFileSync(join(__dirname, '../prisma/roles/provision-runtime-role.sql'), 'utf8')
    .replaceAll('__RUNTIME_ROLE__', ROLE)
    .replaceAll('__OWNER_ROLE__', ownerRole);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, template);
    await owner.query(`ALTER ROLE ${ROLE} LOGIN PASSWORD '${PASSWORD}'`);
  });
  await installContextKey(owner);
  hospitalId = (await owner.query<{ id: string }>('SELECT id FROM hospitals ORDER BY created_at LIMIT 1')).rows[0]?.id ?? '';
  // Every catalogue needs one row, so the INSERT … SELECT probe really tries
  // to write: an empty table would "succeed" by inserting nothing. The seed
  // leaves doctor_specialties empty; the owner adds one synthetic link.
  seededLink = (
    await owner.query<{ doctor_id: string; specialty_id: string }>(
      `INSERT INTO doctor_specialties (doctor_id, specialty_id)
       SELECT d.id, s.id FROM doctors d, specialties s
        WHERE NOT EXISTS (SELECT 1 FROM doctor_specialties)
        LIMIT 1
       RETURNING doctor_id, specialty_id`,
    )
  ).rows[0];
  // The seed leaves medication_monographs empty as well.
  seededMonograph = (
    await owner.query<{ medication_id: string }>(
      `INSERT INTO medication_monographs (medication_id, indications, updated_at)
       SELECT m.id, 'Synthetic monograph for the G-7 write probes', now() FROM medications m
        WHERE NOT EXISTS (SELECT 1 FROM medication_monographs)
        LIMIT 1
       RETURNING medication_id`,
    )
  ).rows[0]?.medication_id;
  for (const table of TABLES) {
    const n = Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM public.${table}`)).rows[0]?.n);
    expect(n, `${table} needs a row for the write probes`).toBeGreaterThan(0);
  }
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  if (seededMonograph !== undefined) {
    await owner.query('DELETE FROM medication_monographs WHERE medication_id = $1', [seededMonograph]);
  }
  if (seededLink !== undefined) {
    await owner.query('DELETE FROM doctor_specialties WHERE doctor_id = $1 AND specialty_id = $2', [
      seededLink.doctor_id,
      seededLink.specialty_id,
    ]);
  }
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

describe('reference catalogues are read-only for the runtime role (G-7)', () => {
  it('has RLS with exactly the read policy and signed_tenant_context on every catalogue', async () => {
    const { rows } = await owner.query<{ relname: string; rls: boolean; force: boolean; policies: string[] }>(
      `SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force,
              array(SELECT p.polname || ':' || p.polcmd::text || ':' || p.polpermissive::text FROM pg_policy p WHERE p.polrelid = c.oid ORDER BY 1) AS policies
         FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relname = ANY($1::text[]) ORDER BY 1`,
      [[...TABLES]],
    );
    expect(rows.map((row) => row.relname)).toEqual([...TABLES].sort());
    for (const row of rows) {
      expect({ table: row.relname, rls: row.rls, force: row.force }).toEqual({ table: row.relname, rls: true, force: false });
      expect([...row.policies].sort(), row.relname).toEqual([`${row.relname}_read:r:true`, 'signed_tenant_context:*:false'].sort());
    }
  });

  it('reads every row the owner reads, with no context and with a signed hospital context', async () => {
    for (const table of TABLES) {
      const expected = Number((await owner.query<{ n: string }>(`SELECT count(*) AS n FROM public.${table}`)).rows[0]?.n);
      for (const context of [null, { scope: 'hospital' as TenantScope, hospitalId }]) {
        const result = await asRuntime(context, `SELECT count(*)::int AS n FROM public.${table}`);
        expect({ table, context: context?.scope ?? 'none', n: result.rows[0]?.['n'] }).toEqual({
          table,
          context: context?.scope ?? 'none',
          n: expected,
        });
      }
    }
  });

  it('refuses INSERT and changes no row on UPDATE / DELETE, in every scope', async () => {
    for (const table of TABLES) {
      for (const context of [null, { scope: 'hospital' as TenantScope, hospitalId }, { scope: 'system' as TenantScope }]) {
        const label = { table, context: context?.scope ?? 'none' };
        const insert = await asRuntime(context, `INSERT INTO public.${table} SELECT * FROM public.${table} LIMIT 1`);
        expect({ ...label, code: insert.code }).toEqual({ ...label, code: '42501' });
        const update = await asRuntime(context, `UPDATE public.${table} SET created_at = created_at`);
        expect({ ...label, code: update.code, rows: update.rowCount }).toEqual({ ...label, code: 'ok', rows: 0 });
        const remove = await asRuntime(context, `DELETE FROM public.${table}`);
        expect({ ...label, code: remove.code, rows: remove.rowCount }).toEqual({ ...label, code: 'ok', rows: 0 });
      }
    }
  });

  it('leaves the owner (migrations, seeds) able to write', async () => {
    await owner.query('BEGIN');
    try {
      const updated = await owner.query('UPDATE public.visit_types SET updated_at = updated_at');
      expect(updated.rowCount ?? 0).toBeGreaterThan(0);
    } finally {
      await owner.query('ROLLBACK');
    }
  });

  it('reads nothing under a forged context', async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        "SELECT set_config('app.scope', 'system', true), set_config('app.ctx_sig', 'v1.0000000000000000.9999999999.' || repeat('0', 64), true)",
      );
      const result = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM public.visit_types');
      expect(result.rows[0]?.n).toBe(0);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      client.release();
    }
  });
});
