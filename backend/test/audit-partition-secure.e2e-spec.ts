/**
 * Re-securing an audit partition that is already secure takes no lock.
 *
 * `create_audit_events_partition` re-secures the month's partition on every
 * call, and the retention sweep calls it for the months it keeps ahead on
 * every run. It used to `REVOKE` and `ALTER TABLE … ENABLE ROW LEVEL
 * SECURITY` unconditionally: an AccessExclusiveLock on the current month's
 * partition (blocking every audit write) that deadlocked in CI against
 * autovacuum. These specs pin the fixed behaviour on a partition of their
 * own, far in the future, so no other spec's audit writes are involved, in a
 * database of their own: on the shared one, a role template's `GRANT … ON ALL
 * TABLES` collided with the grants below (`tuple concurrently updated`, #446)
 * and audit-ledger's cleanup drops every month outside the current year:
 *
 *  - a call on a secure partition succeeds while another session holds a
 *    lock that AccessExclusive would wait for, and leaves pg_class untouched;
 *  - a partition knocked out of line by hand (RLS off, grants to PUBLIC and
 *    to a role, at table or column level) is still brought back into line
 *    by the same call, on each path: revoke and ALTER, revoke only, ALTER only.
 */
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CLUSTER_ROLE_LOCK_TIMEOUT_MS } from './support/cluster-role-window';
import { closeThenDrop, createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';

const MONTH = '2097-03-01';
const NAME = 'audit_events_2097_03';
const STRAY_ROLE = 'medora_test_audit_stray_grantee';

let isolated: IsolatedDatabase | undefined;
let owner: Client;
let other: Client;

async function facts(): Promise<{ rls: boolean; grantees: string; xmin: string }> {
  const result = await owner.query<{ rls: boolean; grantees: string; xmin: string }>(
    `SELECT c.relrowsecurity AS rls,
            coalesce((SELECT string_agg(DISTINCT CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END, ',')
                        FROM (SELECT relacl AS acl UNION ALL
                              SELECT attacl FROM pg_attribute WHERE attrelid = c.oid AND attnum > 0) s,
                             LATERAL aclexplode(s.acl) a
                       WHERE a.grantee <> c.relowner), '') AS grantees,
            c.xmin::text AS xmin
       FROM pg_class c
      WHERE c.oid = to_regclass($1)`,
    [`public.${NAME}`],
  );
  const row = result.rows[0];
  if (row === undefined) throw new Error(`${NAME} does not exist`);
  return row;
}

describe('audit_events_secure_partition on an already-secure partition', () => {
  beforeAll(async () => {
    isolated = await createIsolatedDatabase(process.env.DATABASE_URL ?? '', 'auditsecure');
    owner = new Client({ connectionString: isolated.url });
    other = new Client({ connectionString: isolated.url });
    await owner.connect();
    await other.connect();
    await owner.query(`DROP TABLE IF EXISTS public.${NAME}`);
    await owner.query(`SELECT create_audit_events_partition($1::date)`, [MONTH]);
    // createIsolatedDatabase may first wait for the cluster-role lock (#257).
  }, 120_000 + CLUSTER_ROLE_LOCK_TIMEOUT_MS);

  afterAll(async () => {
    // Reports a failed step here and a failed drop, and drops the database either way.
    const end = async (): Promise<void> => {
      try {
        await other?.query('ROLLBACK').catch(() => undefined);
        await owner?.query(`DROP TABLE IF EXISTS public.${NAME}`);
        await owner?.query(`DROP ROLE IF EXISTS ${STRAY_ROLE}`).catch(() => undefined);
      } finally {
        await other?.end();
        await owner?.end();
      }
    };
    await closeThenDrop({ end }, isolated);
  }, 60_000);

  it('starts secure: RLS on and no grantee but the owner', async () => {
    expect(await facts()).toMatchObject({ rls: true, grantees: '' });
  });

  it('re-secures without waiting on a reader and without rewriting pg_class', async () => {
    const before = await facts();
    // A reader holds ACCESS SHARE on the partition, which an
    // AccessExclusiveLock (the old unconditional ALTER) would wait behind.
    await other.query('BEGIN');
    await other.query(`LOCK TABLE public.${NAME} IN ACCESS SHARE MODE`);
    try {
      await owner.query('BEGIN');
      await owner.query("SET LOCAL lock_timeout = '1s'");
      await owner.query(`SELECT create_audit_events_partition($1::date)`, [MONTH]);
      await owner.query('COMMIT');
    } finally {
      await owner.query('ROLLBACK').catch(() => undefined);
      await other.query('ROLLBACK');
    }
    // No REVOKE or ALTER ran: the catalogue row is the same version.
    expect(await facts()).toEqual(before);
  });

  it('still brings a partition knocked out of line back into line', async () => {
    await owner.query(`DROP ROLE IF EXISTS ${STRAY_ROLE}`);
    await owner.query(`CREATE ROLE ${STRAY_ROLE} NOLOGIN`);
    await owner.query(`ALTER TABLE public.${NAME} DISABLE ROW LEVEL SECURITY`);
    await owner.query(`GRANT SELECT ON public.${NAME} TO PUBLIC`);
    await owner.query(`GRANT SELECT, INSERT ON public.${NAME} TO ${STRAY_ROLE}`);
    const broken = await facts();
    expect(broken.rls).toBe(false);
    expect(broken.grantees.split(',').sort()).toEqual(['PUBLIC', STRAY_ROLE].sort());

    await owner.query(`SELECT create_audit_events_partition($1::date)`, [MONTH]);

    expect(await facts()).toMatchObject({ rls: true, grantees: '' });
  });

  it('revokes column-level grants, to PUBLIC and to a role, while RLS is already on', async () => {
    await owner.query(`DROP ROLE IF EXISTS ${STRAY_ROLE}`);
    await owner.query(`CREATE ROLE ${STRAY_ROLE} NOLOGIN`);
    // Column grants live in pg_attribute.attacl and leave relacl untouched.
    await owner.query(`GRANT SELECT (id, event_type), REFERENCES (id) ON public.${NAME} TO PUBLIC`);
    await owner.query(`GRANT REFERENCES (id, occurred_at) ON public.${NAME} TO ${STRAY_ROLE}`);
    const broken = await facts();
    expect(broken.rls).toBe(true);
    expect(broken.grantees.split(',').sort()).toEqual(['PUBLIC', STRAY_ROLE].sort());

    await owner.query(`SELECT create_audit_events_partition($1::date)`, [MONTH]);

    expect(await facts()).toMatchObject({ rls: true, grantees: '' });
  });

  it('turns RLS back on when it is the only thing out of line', async () => {
    await owner.query(`ALTER TABLE public.${NAME} DISABLE ROW LEVEL SECURITY`);
    expect(await facts()).toMatchObject({ rls: false, grantees: '' });

    await owner.query(`SELECT create_audit_events_partition($1::date)`, [MONTH]);

    expect(await facts()).toMatchObject({ rls: true, grantees: '' });
  });
});
