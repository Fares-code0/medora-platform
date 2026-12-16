/**
 * queue_entries ticket uniqueness per hospital and hospital-local day (#275;
 * migration 20261212110000_queue_ticket_per_hospital_day).
 *
 * Every assertion runs as a real LOGIN role provisioned from
 * `prisma/roles/provision-runtime-role.sql` (NOSUPERUSER, NOBYPASSRLS) over a
 * `pg` pool, with the signed tenant context set transaction-locally as
 * `TenantContextAdapter` sets it. Two hospitals sit far from UTC on opposite
 * sides: Pacific/Kiritimati (UTC+14) and Pacific/Pago_Pago (UTC-11). Probes
 * that must persist (the unique key spans transactions) commit; the owner
 * removes every row in afterAll.
 */

import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { Client, Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { contextStatement, installContextKey } from './support/context-key';
import { applyRoleStatement, withRoleProvisioningLock } from './support/role-provisioning-lock';
import type { TenantScope } from '../src/shared/database';

const OWNER_URL = process.env['DATABASE_URL'] ?? '';
const ROLE = 'medora_rls_qtd_e2e';
const PASSWORD = `rt_${randomUUID().replace(/-/g, '')}`;
const TAG = randomUUID().replaceAll('-', '').slice(0, 6);

const east = randomUUID(); // UTC+14
const west = randomUUID(); // UTC-11
const offset = randomUUID(); // '+03:00': POSIX offset, not an IANA zone
const stamp = randomUUID(); // unrecognised ICU-style name
// G-1 boundary oracle: zones with DST, half- and quarter-hour offsets.
const ORACLE_ZONES = ['Africa/Cairo', 'America/New_York', 'Europe/London', 'Asia/Kolkata', 'Pacific/Chatham', 'America/St_Johns'] as const;
const oracle = new Map<string, string>(ORACLE_ZONES.map((zone) => [zone, randomUUID()]));
const ctx = (hospitalId: string): { scope: TenantScope; hospitalId: string } => ({ scope: 'hospital', hospitalId });

let owner: Client;
let pool: Pool;
let seq = 0;
const ticket = (): string => `${TAG}${(seq += 1).toString().padStart(3, '0')}`;

function runtimeUrl(): string {
  const url = new URL(OWNER_URL);
  url.username = ROLE;
  url.password = PASSWORD;
  url.searchParams.delete('schema');
  return url.toString();
}

/** Runs one statement in its own committed transaction under `context`; returns the SQLSTATE or 'ok'. */
async function run(
  context: { scope: TenantScope; hospitalId?: string },
  sql: string,
  params: unknown[] = [],
): Promise<{ code: string; rows: Record<string, unknown>[] }> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const signed = contextStatement({ scope: context.scope, hospitalId: context.hospitalId });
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

const INSERT = `INSERT INTO queue_entries (ticket, patient_name, reason, estimated_minutes, enqueued_at, hospital_id, updated_at)
                VALUES ($1, 'Q Patient', 'Check', 10, $2, $3, now()) RETURNING id, service_day::text AS day`;
const issue = (hospital: string, t: string, at: string): ReturnType<typeof run> =>
  run(ctx(hospital), INSERT, [t, at, hospital]);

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
  // hospitals_timezone_iana_trg already refuses non-IANA zones, so the two
  // bad-zone hospitals are written in one transaction that disables it and
  // re-enables it before COMMIT (never visible to other sessions). They prove
  // the queue trigger fails closed even if a bad zone is ever stored.
  await owner.query('BEGIN');
  try {
    await owner.query('ALTER TABLE hospitals DISABLE TRIGGER hospitals_timezone_iana_trg');
    for (const [hospital, zone] of [
      [east, 'Pacific/Kiritimati'],
      [west, 'Pacific/Pago_Pago'],
      [offset, '+03:00'],
      [stamp, 'Not/AZone'],
      ...[...oracle].map(([zone, id]) => [id, zone] as const),
    ] as const) {
      await owner.query(
        `INSERT INTO hospitals (id, public_id, name, timezone, updated_at) VALUES ($1, $2, $3, $4, now())`,
        [hospital, `hsp_q_${hospital.slice(0, 8)}`, `Queue Day ${hospital.slice(0, 8)}`, zone],
      );
    }
    await owner.query('ALTER TABLE hospitals ENABLE TRIGGER hospitals_timezone_iana_trg');
    await owner.query('COMMIT');
  } catch (error) {
    await owner.query('ROLLBACK');
    throw error;
  }
  pool = new Pool({ connectionString: runtimeUrl(), max: 1 });
}, 120_000);

afterAll(async () => {
  await pool?.end();
  if (owner === undefined) return;
  await owner.query('DELETE FROM queue_entries WHERE hospital_id = ANY($1::uuid[]) OR ticket LIKE $2', [
    [east, west, offset, stamp, ...oracle.values()],
    `${TAG}%`,
  ]);
  await owner.query('DELETE FROM hospitals WHERE id = ANY($1::uuid[])', [[east, west, offset, stamp, ...oracle.values()]]);
  await withRoleProvisioningLock(owner, async () => {
    await applyRoleStatement(owner, `DROP OWNED BY ${ROLE}`).catch(() => undefined);
    await owner.query(`DROP ROLE IF EXISTS ${ROLE}`);
  });
  await owner.end();
});

describe('queue ticket uniqueness per hospital and local day (#275)', () => {
  it('refuses a queue insert for a hospital whose timezone is not an IANA zone (22023), never a wrong day', async () => {
    // '+03:00' would be read with the POSIX sign flip (UTC-3) by AT TIME ZONE.
    expect((await issue(offset, ticket(), '2026-06-01T22:30:00Z')).code).toBe('22023');
    expect((await issue(stamp, ticket(), '2026-06-01T22:30:00Z')).code).toBe('22023');
    // recognised zones are unaffected
    expect((await issue(east, ticket(), '2026-06-01T22:30:00Z')).rows[0]?.['day']).toBe('2026-06-02');
  });

  it('stores the hospital-local day, not the UTC date', async () => {
    // 2026-03-10T11:00Z is 03-11 01:00 at UTC+14 and 03-10 00:00 at UTC-11.
    expect((await issue(east, ticket(), '2026-03-10T11:00:00Z')).rows[0]?.['day']).toBe('2026-03-11');
    expect((await issue(west, ticket(), '2026-03-10T11:00:00Z')).rows[0]?.['day']).toBe('2026-03-10');
  });

  it('lets two hospitals issue the same ticket on the same day', async () => {
    const t = ticket();
    expect((await issue(east, t, '2026-03-10T11:00:00Z')).code).toBe('ok');
    expect((await issue(west, t, '2026-03-10T11:00:00Z')).code).toBe('ok');
  });

  it('refuses a reused ticket inside one hospital local day (23505), across different UTC dates', async () => {
    const t = ticket();
    // UTC+14: 03-10T10:30Z = 03-11 00:30 local; 03-11T09:00Z = 03-11 23:00 local — same local day, different UTC dates.
    expect((await issue(east, t, '2026-03-10T10:30:00Z')).code).toBe('ok');
    expect((await issue(east, t, '2026-03-11T09:00:00Z')).code).toBe('23505');
    // identical instant too
    expect((await issue(east, t, '2026-03-10T10:30:00Z')).code).toBe('23505');
  });

  it('allows the same ticket on two local days that share a UTC date', async () => {
    const t = ticket();
    // UTC+14: 03-10T09:00Z = 03-10 23:00 local; 03-10T11:00Z = 03-11 01:00 local — same UTC date, different local days.
    expect((await issue(east, t, '2026-03-10T09:00:00Z')).code).toBe('ok');
    expect((await issue(east, t, '2026-03-10T11:00:00Z')).code).toBe('ok');
    // UTC-11: 03-10T12:00Z = 03-10 01:00 local; 03-11T10:00Z = 03-10 23:00 local (same local day, other UTC date).
    const w = ticket();
    expect((await issue(west, w, '2026-03-10T12:00:00Z')).code).toBe('ok');
    expect((await issue(west, w, '2026-03-11T10:00:00Z')).code).toBe('23505');
  });

  it('ignores a soft-deleted entry', async () => {
    const t = ticket();
    const first = await issue(east, t, '2026-03-12T05:00:00Z');
    expect(first.code).toBe('ok');
    expect(
      (await run(ctx(east), 'UPDATE queue_entries SET deleted_at = now(), updated_at = now() WHERE id = $1', [first.rows[0]?.['id']])).code,
    ).toBe('ok');
    expect((await issue(east, t, '2026-03-12T06:00:00Z')).code).toBe('ok');
  });

  it('overwrites a writer-supplied service_day and recomputes it when enqueued_at moves', async () => {
    const forged = await run(
      ctx(east),
      `INSERT INTO queue_entries (ticket, patient_name, reason, estimated_minutes, enqueued_at, hospital_id, service_day, updated_at)
       VALUES ($1, 'Q', 'Check', 10, '2026-03-10T11:00:00Z', $2, '1999-01-01', now()) RETURNING id, service_day::text AS day`,
      [ticket(), east],
    );
    expect(forged.rows[0]?.['day']).toBe('2026-03-11');
    const moved = await run(
      ctx(east),
      `UPDATE queue_entries SET enqueued_at = '2026-03-10T09:00:00Z', updated_at = now() WHERE id = $1 RETURNING service_day::text AS day`,
      [forged.rows[0]?.['id']],
    );
    expect(moved.rows[0]?.['day']).toBe('2026-03-10');
    const tampered = await run(
      ctx(east),
      `UPDATE queue_entries SET service_day = '1999-01-01', updated_at = now() WHERE id = $1 RETURNING service_day::text AS day`,
      [forged.rows[0]?.['id']],
    );
    expect(tampered.rows[0]?.['day']).toBe('2026-03-10');
  });

  it('keeps legacy rows without a hospital on the old global UTC-day rule (no hospital inferred)', async () => {
    const t = ticket();
    const legacy = (at: string): Promise<{ rows: { service_day: unknown }[] }> =>
      owner.query(
        `INSERT INTO queue_entries (ticket, patient_name, reason, estimated_minutes, enqueued_at, updated_at)
         VALUES ($1, 'Legacy', 'Check', 10, $2, now()) RETURNING service_day`,
        [t, at],
      );
    expect((await legacy('2026-03-20T01:00:00Z')).rows[0]?.service_day).toBeNull();
    await expect(legacy('2026-03-20T23:00:00Z')).rejects.toMatchObject({ code: '23505' });
    await expect(legacy('2026-03-21T01:00:00Z')).resolves.toBeDefined();
  });

  it('leaves a missing hospital to the foreign key (23503) and commits no row without a day', async () => {
    const missing = randomUUID();
    const t = ticket();
    // owner: not subject to RLS, so the trigger and the FK alone decide
    await expect(
      owner.query(
        `INSERT INTO queue_entries (ticket, patient_name, reason, estimated_minutes, hospital_id, updated_at)
         VALUES ($1, 'Q', 'Check', 10, $2, now())`,
        [t, missing],
      ),
    ).rejects.toMatchObject({ code: '23503' });
    const bad = await owner.query('SELECT count(*)::int AS n FROM queue_entries WHERE hospital_id IS NOT NULL AND service_day IS NULL');
    expect((bad.rows[0] as { n: number }).n).toBe(0);
  });

  it('still isolates queue rows between hospitals', async () => {
    const t = ticket();
    expect((await issue(east, t, '2026-03-14T00:00:00Z')).code).toBe('ok');
    expect((await run(ctx(west), 'SELECT id FROM queue_entries WHERE ticket = $1', [t])).rows).toHaveLength(0);
    expect((await run(ctx(east), 'SELECT id FROM queue_entries WHERE ticket = $1', [t])).rows).toHaveLength(1);
    // west cannot write a row owned by east
    expect((await run(ctx(west), INSERT, [ticket(), '2026-03-14T00:00:00Z', east])).code).toBe('42501');
  });

  it('does not scan pg_timezone_names per row: the trigger validates through the cached check (G-1)', async () => {
    const body = await owner.query<{ src: string }>(
      "SELECT pg_get_functiondef('public.set_queue_entry_service_day()'::regprocedure) AS src",
    );
    const src = body.rows[0]?.src ?? '';
    expect(src).toContain('app_rls.is_iana_timezone(tz)');
    // The comment may still name the rule; the per-row scan must be gone.
    expect(src).not.toMatch(/FROM\s+pg_catalog\.pg_timezone_names/i);
  });

  it('caches only zones it proved valid, never a refused one (G-1)', async () => {
    expect((await issue(offset, ticket(), '2026-06-02T10:00:00Z')).code).toBe('22023');
    expect((await issue(stamp, ticket(), '2026-06-02T10:00:00Z')).code).toBe('22023');
    expect((await issue(east, ticket(), '2026-06-02T10:00:00Z')).code).toBe('ok');
    const cached = await owner.query<{ name: string }>(
      'SELECT name FROM app_rls_private.iana_timezone_cache WHERE name = ANY($1::text[])',
      [['Pacific/Kiritimati', '+03:00', 'Not/AZone']],
    );
    expect(cached.rows.map((row) => row.name)).toEqual(['Pacific/Kiritimati']);
    // A refused name is re-checked (and refused again) every time, not remembered.
    expect((await issue(offset, ticket(), '2026-06-02T11:00:00Z')).code).toBe('22023');
  });

  it('keeps the zone cache out of reach of the runtime role (G-1)', async () => {
    expect((await run(ctx(east), 'SELECT count(*) FROM app_rls_private.iana_timezone_cache')).code).toBe('42501');
    expect(
      (await run(ctx(east), "INSERT INTO app_rls_private.iana_timezone_cache (name) VALUES ('+03:00')")).code,
    ).toBe('42501');
    // The checker itself answers with the unchanged rule.
    const answers = await run(
      ctx(east),
      "SELECT app_rls.is_iana_timezone('Europe/London') AS iana, app_rls.is_iana_timezone('+03:00') AS posix, app_rls.is_iana_timezone('europe/london') AS lower",
    );
    expect(answers.rows[0]).toEqual({ iana: true, posix: false, lower: false });
  });

  it('stores the same local day an independent clock computes, across midnight, DST and fractional offsets (G-1)', async () => {
    const instants = [
      '2026-03-08T04:59:00Z', '2026-03-08T05:00:00Z', '2026-03-08T06:59:00Z', '2026-03-08T07:00:00Z', // New York DST start
      '2026-03-29T00:59:00Z', '2026-03-29T01:00:00Z', '2026-10-25T00:30:00Z', '2026-10-25T23:30:00Z', // London DST
      '2026-04-23T21:59:00Z', '2026-04-23T22:00:00Z', '2026-10-29T20:59:00Z', '2026-10-29T21:00:00Z', // Cairo DST edges
      '2026-06-01T18:29:00Z', '2026-06-01T18:30:00Z', // Kolkata midnight (+05:30)
      '2026-06-01T11:14:00Z', '2026-06-01T11:15:00Z', // Chatham midnight (+12:45 winter)
      '2026-06-01T02:29:00Z', '2026-06-01T02:30:00Z', // St John's midnight (-02:30 summer)
      '2026-12-31T23:59:59Z', '2027-01-01T00:00:00Z',
    ];
    const localDay = (zone: string, at: string): string =>
      new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at));
    for (const [zone, hospital] of oracle) {
      for (const at of instants) {
        const result = await issue(hospital, ticket(), at);
        expect({ zone, at, day: result.rows[0]?.['day'] }).toEqual({ zone, at, day: localDay(zone, at) });
      }
    }
  });

  it('computes the day for a bulk insert in one statement without per-row zone scans (G-1)', async () => {
    const hospital = oracle.get('Africa/Cairo')!;
    const started = Date.now();
    const bulk = await run(
      ctx(hospital),
      `INSERT INTO queue_entries (ticket, patient_name, reason, estimated_minutes, enqueued_at, hospital_id, updated_at)
       SELECT $1 || g, 'Q Patient', 'Check', 10, timestamptz '2026-04-20 00:00Z' + g * interval '7 minutes', $2::uuid, now()
         FROM generate_series(1, 500) g
       RETURNING enqueued_at, service_day::text AS day`,
      [`${TAG}B`, hospital],
    );
    const elapsed = Date.now() - started;
    expect(bulk.code).toBe('ok');
    expect(bulk.rows).toHaveLength(500);
    for (const row of bulk.rows) {
      const at = (row['enqueued_at'] as Date).toISOString();
      expect(row['day']).toBe(
        new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(at)),
      );
    }
    // One pg_timezone_names scan costs ~0.3 s; 500 of them would take minutes.
    expect(elapsed).toBeLessThan(10_000);
  });
});
