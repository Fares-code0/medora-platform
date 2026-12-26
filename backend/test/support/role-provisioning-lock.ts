import type { Client } from 'pg';

/**
 * Serialises, and makes retry-safe, the test suites that provision or drop
 * database roles.
 *
 * The role templates (`prisma/roles/*.sql`) and `DROP OWNED BY` rewrite shared
 * catalog rows — the ACL of every table and audit partition, the maintenance
 * functions' ACLs, the owner's default privileges — whichever role they name.
 * PostgreSQL refuses two concurrent updates of one catalog row with
 * `tuple concurrently updated` (XX000). In production an operator runs a
 * template once; in a parallel test run several files provision at the same
 * moment, and others create and drop audit partitions while a template is
 * granting on them. One dropped between a `GRANT ON ALL TABLES` finding it and
 * granting on it fails with `cache lookup failed for relation` (also XX000),
 * having granted nothing.
 *
 * Two measures, neither of which changes what the templates do:
 *
 * - a session-level advisory lock, taken around the whole provisioning (or the
 *   whole rolled-back transaction that contains it), so provisioning files
 *   take turns;
 * - a bounded retry of the idempotent template on that one transient error, for
 *   collisions with concurrent partition DDL the lock cannot cover. Inside an
 *   open transaction the retry rolls back to a savepoint, so a failed attempt's
 *   partial work never survives into the next.
 */

interface Queryable {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

const KEY = 'medora.test.role_provisioning';
const ATTEMPTS = 5;

export async function withRoleProvisioningLock<T>(client: Queryable, work: () => Promise<T>): Promise<T> {
  await client.query('SELECT pg_advisory_lock(hashtextextended($1, 0))', [KEY]);
  try {
    return await work();
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtextextended($1, 0))', [KEY]);
  }
}

function isConcurrentCatalogUpdate(error: unknown): boolean {
  const { code, message } = error as { code?: string; message?: string };
  return (
    code === 'XX000' && /tuple concurrently (updated|deleted)|^cache lookup failed for relation /.test(message ?? '')
  );
}

/**
 * Runs an idempotent role statement (a template, `DROP OWNED BY`), retrying
 * only on a concurrent catalog update or a table dropped meanwhile. `inTransaction` wraps each attempt in a
 * savepoint, for callers that hold a transaction open around it.
 */
export async function applyRoleStatement(
  client: Queryable,
  sql: string,
  options: { readonly inTransaction?: boolean } = {},
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    if (options.inTransaction === true) await client.query('SAVEPOINT role_statement');
    try {
      await client.query(sql);
      if (options.inTransaction === true) await client.query('RELEASE SAVEPOINT role_statement');
      return;
    } catch (error) {
      if (options.inTransaction === true) await client.query('ROLLBACK TO SAVEPOINT role_statement');
      if (!isConcurrentCatalogUpdate(error) || attempt >= ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}

/**
 * Drops a role a suite provisioned from the runtime template, raising every
 * failure. The caller holds the provisioning lock.
 *
 * The template's `ALTER DEFAULT PRIVILEGES` gives the role a privilege on
 * every table (and sequence) the owner creates in `public` while it exists,
 * and other spec files create and drop such tables in the shared database.
 * Two races followed, both
 * reproduced beside a loop of owner `CREATE TABLE` / `DROP TABLE` (issue #257):
 *
 * - a table created while `DROP OWNED BY` runs still read the old default
 *   privileges and commits a grant the statement's snapshot never saw, so
 *   `DROP ROLE` fails with 2BP01 ("cannot be dropped because some objects
 *   depend on it"). The default privileges are therefore revoked first, in a
 *   statement of their own: once it has committed, a new table grants the
 *   role nothing;
 * - a table dropped between `DROP OWNED BY`'s catalogue scan and its REVOKE
 *   fails the whole statement, revoking nothing. That error used to be
 *   ignored, and `DROP ROLE` then failed on every grant still in place
 *   (2BP01). `applyRoleStatement` retries it, and a 2BP01 from a table created
 *   in the instant before the revoke committed is retried here, a bounded
 *   number of times; anything else is raised.
 */
export async function dropTestRole(owner: Client, role: string): Promise<void> {
  const attempts = 5;
  for (let attempt = 1; ; attempt += 1) {
    try {
      // Absent only when provisioning failed before creating it; that failure is reported by beforeAll.
      const exists = await owner.query<{ e: boolean }>('SELECT to_regrole($1) IS NOT NULL AS e', [role]);
      if (exists.rows[0]?.e !== true) return;
      await applyRoleStatement(
        owner,
        `ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA public REVOKE ALL ON TABLES FROM ${role};
         ALTER DEFAULT PRIVILEGES FOR ROLE CURRENT_USER IN SCHEMA public REVOKE ALL ON SEQUENCES FROM ${role};`,
      );
      await applyRoleStatement(owner, `DROP OWNED BY ${role}`);
      await owner.query(`DROP ROLE ${role}`);
      return;
    } catch (error) {
      // A table whose CREATE read the default privileges before the revoke committed, and that
      // committed after DROP OWNED BY's scan, still holds a grant: DROP OWNED BY again removes it.
      if ((error as { code?: string }).code !== '2BP01' || attempt >= attempts) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}
