/**
 * ADR-057 — tenant context through PgBouncer in TRANSACTION pooling mode.
 *
 * OPT-IN: skipped unless `PGBOUNCER_URL` is set. It names the restricted
 * runtime role's connection THROUGH PgBouncer, e.g.
 * `postgresql://<runtime-role>:<pw>@127.0.0.1:6433/<db>`; `DATABASE_URL`
 * stays the direct owner connection (fixtures, key install, assertions).
 * `PGBOUNCER_POOL_SIZE` (default 2) is PgBouncer's server-connection cap for
 * that user/database; the proof below needs it SMALLER than the application
 * pool (10) so transactions of different hospitals are forced to share
 * backends. Required PgBouncer settings: docs/adr/ADR-057-*.md §PgBouncer.
 *
 * What it proves, all as the NOSUPERUSER NOBYPASSRLS role with signing enforced:
 *  - the signed context is verified inside the same transaction that set it;
 *  - concurrent hospital-A / hospital-B transactions that SHARE server
 *    backends never see each other's rows (RLS decides from that
 *    transaction's context only), and a backend used by both leaves no
 *    context behind;
 *  - an unsigned context set by hand through the pooler sees nothing, nor does
 *    a signed context whose settings were altered, and a context-less write
 *    changes no row (fail closed);
 *  - the application cannot set `app.*` itself.
 */
import { randomUUID } from 'node:crypto';

import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConfigService } from '../src/config';
import { loadEnv } from '../src/config/env';
import { PrismaService, runWithTenantContext } from '../src/shared/database';

import { fixtureHospital, recordPatientAt } from './support/auth-app';
import { contextStatement, installContextKey } from './support/context-key';
import { runtimeConfigService } from './support/runtime-role';

const PGBOUNCER_URL = process.env['PGBOUNCER_URL'] ?? '';
const POOL_SIZE = Number(process.env['PGBOUNCER_POOL_SIZE'] ?? '2');
const TAG = 'pgb';

describe.skipIf(PGBOUNCER_URL === '')('tenant context through PgBouncer (transaction pooling, ADR-057)', () => {
  let owner: PrismaService;
  let runtime: PrismaService;
  const hospital: Record<'A' | 'B', string> = { A: '', B: '' };
  const hmrs: Record<'A' | 'B', string[]> = { A: [], B: [] };
  const patientIds: string[] = [];

  beforeAll(async () => {
    const ownerEnv = loadEnv();
    const key = new Client({ connectionString: ownerEnv.DATABASE_URL.replace(/\?.*$/, '') });
    await key.connect();
    try {
      await installContextKey(key);
    } finally {
      await key.end();
    }
    owner = new PrismaService(new ConfigService({ ...ownerEnv, DATABASE_TENANT_CONTEXT: false }));
    await owner.$connect();
    runtime = new PrismaService(runtimeConfigService(PGBOUNCER_URL));
    // Role check + signed-context probe, exactly as the API runs them at boot.
    await runtime.onModuleInit();

    hospital.A = await fixtureHospital(owner, `${TAG}a`);
    hospital.B = await fixtureHospital(owner, `${TAG}b`);
    let index = 0;
    for (const side of ['A', 'B'] as const) {
      for (let n = 0; n < 3; n += 1) {
        const patient = await owner.patient.create({
          data: {
            publicId: `PT-T${TAG}${side}${n}`,
            mrn: `MRN-T${TAG}${side}${n}`,
            fullName: `Pgbouncer ${side} ${n}`,
            dateOfBirth: new Date('1984-05-12'),
            gender: index % 2 === 0 ? 'FEMALE' : 'MALE',
            bloodType: 'O_POSITIVE',
            phone: '+20 100 214 3387',
          },
          select: { id: true },
        });
        index += 1;
        patientIds.push(patient.id);
        hmrs[side].push(await recordPatientAt(owner, patient.id, hospital[side]));
      }
    }
  }, 120_000);

  afterAll(async () => {
    if (owner !== undefined) {
      await owner.hospitalMedicalRecord.deleteMany({ where: { patientId: { in: patientIds } } });
      await owner.patient.deleteMany({ where: { id: { in: patientIds } } });
      await owner.$disconnect();
    }
    if (runtime !== undefined) await runtime.$disconnect();
  });

  const scopeOf = (side: 'A' | 'B') => ({
    scope: 'hospital' as const,
    hospitalId: hospital[side],
    userId: randomUUID(),
  });

  interface Seen {
    side: 'A' | 'B';
    pid: number;
    records: string[];
    scope: string;
    hospitalSetting: string;
  }

  /** One transaction as `side`: which backend, what it sees, what context it carries. */
  function probe(side: 'A' | 'B', sleep = 0.02): Promise<Seen> {
    return runWithTenantContext(scopeOf(side), () =>
      runtime.$transaction(async (tx) => {
        const [meta] = await tx.$queryRawUnsafe<{ pid: number; scope: string; hospital: string }[]>(
          `SELECT pg_backend_pid() AS pid, current_setting('app.scope', true) AS scope,
                  current_setting('app.hospital_id', true) AS hospital`,
        );
        await tx.$queryRawUnsafe(`SELECT pg_sleep(${String(sleep)})::text`);
        const rows = await tx.hospitalMedicalRecord.findMany({
          where: { patientId: { in: patientIds } },
          select: { id: true },
        });
        return {
          side,
          pid: Number(meta?.pid),
          records: rows.map((r) => r.id).sort(),
          scope: meta?.scope ?? '',
          hospitalSetting: meta?.hospital ?? '',
        };
      }),
    );
  }

  it('runs as the restricted runtime role', async () => {
    const [facts] = await runtime.$queryRawUnsafe<{ bypass: boolean; superuser: boolean }[]>(
      'SELECT rolbypassrls AS bypass, rolsuper AS superuser FROM pg_roles WHERE rolname = current_user',
    );
    expect(facts).toEqual({ bypass: false, superuser: false });
  });

  it('interleaved hospital A and B transactions sharing server backends see exactly their own rows', async () => {
    const jobs: Promise<Seen>[] = [];
    for (let round = 0; round < 40; round += 1) {
      jobs.push(probe('A'), probe('B'));
    }
    const seen = await Promise.all(jobs);

    const wrong = seen.filter(
      (s) =>
        JSON.stringify(s.records) !== JSON.stringify([...hmrs[s.side]].sort()) ||
        s.scope !== 'hospital' ||
        s.hospitalSetting !== hospital[s.side],
    );
    expect(wrong).toEqual([]);

    // The proof is only meaningful if backends really were shared.
    const byPid = new Map<number, Set<string>>();
    for (const s of seen) byPid.set(s.pid, (byPid.get(s.pid) ?? new Set()).add(s.side));
    expect(byPid.size).toBeLessThanOrEqual(POOL_SIZE);
    expect([...byPid.values()].some((sides) => sides.size === 2)).toBe(true);
  }, 60_000);

  it('standalone statements (no interactive transaction) are wrapped and isolated too', async () => {
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const side = i % 2 === 0 ? 'A' : 'B';
        return runWithTenantContext(scopeOf(side), () =>
          runtime.hospitalMedicalRecord
            .findMany({ where: { patientId: { in: patientIds } }, select: { id: true } })
            .then((rows) => ({ side, ids: rows.map((r) => r.id).sort() })),
        );
      }),
    );
    for (const r of results) expect(r.ids).toEqual([...hmrs[r.side as 'A' | 'B']].sort());
  });

  it('leaves no context on a backend after its transaction: a context-less query sees nothing', async () => {
    await Promise.all([probe('A'), probe('B'), probe('A'), probe('B')]);
    const outside = await runtime.hospitalMedicalRecord.count({ where: { patientId: { in: patientIds } } });
    expect(outside).toBe(0);
    const [setting] = await runtime.$queryRawUnsafe<{ scope: string | null }[]>(
      `SELECT NULLIF(current_setting('app.scope', true), '') AS scope`,
    );
    expect(setting?.scope ?? null).toBeNull();
  });

  it('a hand-set UNSIGNED context through the pooler sees nothing; the signed statement does', async () => {
    const client = new Client({ connectionString: PGBOUNCER_URL, options: '-c TimeZone=UTC' });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `SELECT set_config('app.scope', 'hospital', true), set_config('app.hospital_id', $1, true)`,
        [hospital.A],
      );
      const forged = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM hospital_medical_records');
      await client.query('ROLLBACK');
      expect(forged.rows[0]?.n).toBe(0);

      await client.query('BEGIN');
      const signed = contextStatement(scopeOf('A'));
      await client.query(signed.text, signed.values);
      const ok = await client.query<{ n: number }>('SELECT count(*)::int AS n FROM hospital_medical_records WHERE patient_id = ANY($1::uuid[])', [
        patientIds,
      ]);
      await client.query('ROLLBACK');
      expect(ok.rows[0]?.n).toBe(hmrs.A.length);
    } finally {
      await client.end();
    }
  });

  it('FAIL CLOSED: a context signed for hospital A but altered to name hospital B sees nothing', async () => {
    const client = new Client({ connectionString: PGBOUNCER_URL, options: '-c TimeZone=UTC' });
    await client.connect();
    try {
      const signed = contextStatement(scopeOf('A'));
      // Same signature, hospital id swapped: the signature no longer covers the settings.
      const tampered = signed.values.map((value) => (value === hospital.A ? hospital.B : value));
      expect(tampered).not.toEqual(signed.values);
      await client.query('BEGIN');
      await client.query(signed.text, tampered);
      const seen = await client.query<{ n: number }>(
        'SELECT count(*)::int AS n FROM hospital_medical_records WHERE patient_id = ANY($1::uuid[])',
        [patientIds],
      );
      await client.query('ROLLBACK');
      expect(seen.rows[0]?.n).toBe(0);
    } finally {
      await client.end();
    }
  });

  it('FAIL CLOSED: with no context a write through the pooler affects no row', async () => {
    const changed = await runtime.$executeRawUnsafe(
      `UPDATE hospital_medical_records SET updated_at = updated_at WHERE patient_id = ANY($1::uuid[])`,
      patientIds,
    );
    expect(changed).toBe(0);
  });

  it('the application still refuses to set app.* itself', async () => {
    await expect(
      runWithTenantContext(scopeOf('A'), () =>
        runtime.$transaction((tx) => tx.$queryRawUnsafe(`SELECT set_config('app.scope', 'system', true)`)),
      ),
    ).rejects.toThrow();
  });

  it('named prepared statements work (PgBouncer max_prepared_statements > 0)', async () => {
    const clients = [new Client({ connectionString: PGBOUNCER_URL }), new Client({ connectionString: PGBOUNCER_URL })];
    await Promise.all(clients.map((c) => c.connect()));
    try {
      for (let i = 0; i < 5; i += 1) {
        for (const c of clients) {
          const r = await c.query<{ n: number }>({ name: 'adr057_named', text: 'SELECT $1::int + 1 AS n', values: [i] });
          expect(r.rows[0]?.n).toBe(i + 1);
        }
      }
    } finally {
      await Promise.all(clients.map((c) => c.end()));
    }
  });

  it('NEGATIVE CONTROL: a SESSION-level setting leaks to the next client on a shared backend', async () => {
    // Why the application must only ever use transaction-local settings
    // (set_config(..., true)) behind PgBouncer: this one is not.
    const setter = new Client({ connectionString: PGBOUNCER_URL });
    await setter.connect();
    await setter.query(`SELECT set_config('app.adr057_leak_probe', 'leaked', false)`);
    await setter.end();
    let leaked = false;
    for (let i = 0; i < 20 && !leaked; i += 1) {
      const reader = new Client({ connectionString: PGBOUNCER_URL });
      await reader.connect();
      const r = await reader.query<{ v: string | null }>(`SELECT current_setting('app.adr057_leak_probe', true) AS v`);
      await reader.end();
      leaked = r.rows[0]?.v === 'leaked';
    }
    expect(leaked).toBe(true);
  });

  it('keeps the application pool within its bound and reports it', () => {
    const stats = runtime.poolStats();
    expect(stats.total).toBeLessThanOrEqual(stats.max);
    expect(stats.waiting).toBe(0);
  });
});
