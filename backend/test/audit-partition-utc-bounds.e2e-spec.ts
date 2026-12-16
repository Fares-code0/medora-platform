import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

/**
 * G-9 (database readiness audit, 2026-12-16): audit partitions must be bounded
 * at UTC month starts even when the database itself is not UTC.
 *
 * The first audit migration bounds a year of `audit_events` partitions in the
 * SESSION time zone, and later partitions stay contiguous with their
 * neighbours, so a `prisma migrate deploy` run in a non-UTC session builds the
 * whole chain on local midnights (12 partitions at Europe/Bucharest midnight in
 * the audit). The Prisma CLI now pins `-c TimeZone=UTC` on its connections
 * (`withUtcSession`, prisma.config.ts).
 *
 * This spec gives a fresh isolated database a far-from-UTC database time zone
 * (Pacific/Kiritimati, UTC+14) BEFORE `migrate deploy` runs through the real
 * prisma.config.ts, then reads every partition bound in a UTC session.
 */

let isolated: IsolatedDatabase;
let client: Client;

const ZONE = 'Pacific/Kiritimati';

interface Bound {
  name: string;
  lower: string | null;
  upper: string | null;
}

beforeAll(async () => {
  isolated = await createIsolatedDatabase(process.env['DATABASE_URL'] ?? '', 'utcbounds', {
    beforeDeploy: async (admin, name) => {
      await admin.query(`ALTER DATABASE "${name}" SET timezone = '${ZONE}'`);
    },
  });
  client = new Client({ connectionString: isolated.url, options: '-c TimeZone=UTC' });
  await client.connect();
}, 600_000);

afterAll(async () => {
  await client?.end();
  await isolated?.drop();
});

async function bounds(): Promise<Bound[]> {
  const { rows } = await client.query<{ name: string; expr: string }>(
    `SELECT c.relname AS name, pg_get_expr(c.relpartbound, c.oid) AS expr
       FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid
      WHERE i.inhparent = 'public.audit_events'::regclass
      ORDER BY c.relname`,
  );
  return rows
    .filter((row) => row.expr !== 'DEFAULT')
    .map((row) => {
      const match = /FROM \('([^']+)'\) TO \('([^']+)'\)/.exec(row.expr);
      return { name: row.name, lower: match?.[1] ?? null, upper: match?.[2] ?? null };
    });
}

describe('audit partitions are bounded at UTC month starts on a non-UTC database (G-9)', () => {
  it('runs against a database whose own time zone is not UTC', async () => {
    const { rows } = await client.query<{ setting: string }>(
      `SELECT unnest(setconfig) AS setting FROM pg_db_role_setting s
         JOIN pg_database d ON d.oid = s.setdatabase
        WHERE d.datname = current_database() AND s.setrole = 0`,
    );
    expect(rows.map((row) => row.setting)).toContain(`TimeZone=${ZONE}`);
  });

  it('bounds every partition the migrations created at 00:00 UTC on the first of a month', async () => {
    const all = await bounds();
    expect(all.length).toBeGreaterThanOrEqual(12);
    for (const bound of all) {
      const month = bound.name.replace('audit_events_', '').replace('_', '-');
      expect({ name: bound.name, lower: bound.lower }).toEqual({ name: bound.name, lower: `${month}-01 00:00:00+00` });
      expect(bound.upper).toMatch(/^\d{4}-\d{2}-01 00:00:00\+00$/);
    }
  });

  it('keeps the chain contiguous: each partition starts where the previous one ends', async () => {
    const all = await bounds();
    for (let i = 1; i < all.length; i += 1) {
      expect({ name: all[i]!.name, lower: all[i]!.lower }).toEqual({ name: all[i]!.name, lower: all[i - 1]!.upper });
    }
  });

  it('extends the chain on UTC boundaries too, even from a session in the database zone', async () => {
    const local = new Client({ connectionString: isolated.url });
    await local.connect();
    try {
      expect((await local.query<{ tz: string }>("SELECT current_setting('TimeZone') AS tz")).rows[0]?.tz).toBe(ZONE);
      const last = (await bounds()).at(-1)!;
      const next = last.upper!.slice(0, 10);
      await local.query('SELECT public.create_audit_events_partition($1::date)', [next]);
    } finally {
      await local.end();
    }
    const after = (await bounds()).at(-1)!;
    expect(after.lower).toMatch(/^\d{4}-\d{2}-01 00:00:00\+00$/);
  });
});
