import { Client } from 'pg';

/**
 * Keeps `prisma migrate deploy` of an isolated database out of the time in
 * which a spec holds the fixed-name, cluster-wide role
 * `medora_audit_maintenance` (issue #257).
 *
 * Why: roles are cluster-wide, grants are per database. Two migrations
 * (`20261206150000_retention_framework`, `20261206155000_retention_hold_scope_
 * audit_drop_gate`) grant EXECUTE to `medora_audit_maintenance` **if the role
 * exists** when they run. The H1 block of `rls-runtime-role` must provision
 * that real name (`audit_retention_entitled()` checks it), so an isolated
 * database (`isolated-database.ts`) migrated by another spec file while H1
 * held the role received two grants to it. H1's `DROP OWNED BY` only reaches
 * the database it is connected to, so its `DROP ROLE` failed with
 * `2BP01` ("cannot be dropped because some objects depend on it") until that
 * other file dropped its database. Reproduced 2 times in 3 on one stack, 3 in
 * 3 on another, running `rls-runtime-role` beside the eight isolated-database
 * specs.
 *
 * The measure is a reader/writer PostgreSQL advisory lock, taken on
 * connections to the shared `medora_test` (advisory locks are per database,
 * so every holder must use that one):
 *
 * - the spec that owns the role holds it EXCLUSIVE, on a dedicated session,
 *   from before it creates the role until after it has dropped it
 *   ({@link openClusterRoleWindow});
 * - `createIsolatedDatabase` holds it SHARED around `migrate deploy` only
 *   ({@link withMigrationGate}); the seed grants nothing.
 *
 * That is sufficient: a database migrated before the window opened found no
 * role, none can be migrated while it is open, and one migrated after it
 * closed finds no role again. The holder's own isolated database is created
 * before it opens the window, so the window lasts only as long as the role
 * does, never a migration. Isolated databases still migrate in parallel
 * with each other (shared holders do not conflict), and every other spec file
 * is untouched; only those migrations and the one H1 block exclude each
 * other.
 *
 * A session that dies holding the lock releases it with its connection, so a
 * crashed file cannot wedge the next one.
 */

/** Arbitrary, fixed, and used for nothing else in this repository. */
const CLUSTER_ROLE_LOCK = 4_120_420;

/**
 * Server-side bound on every wait for the lock, so an overlong wait fails
 * with PostgreSQL's named `55P03` (lock_not_available) rather than as an
 * anonymous hook timeout. A window lasts as long as the H1 block's cases (a
 * few seconds; its isolated database is created before it opens) and a shared
 * hold one `migrate deploy`; hooks that wait must allow at least this long
 * plus their own work.
 */
export const CLUSTER_ROLE_LOCK_TIMEOUT_MS = 60_000;

/** The exclusive window. */
export interface ClusterRoleWindow {
  /** Releases the lock and closes the session. Call once, after `DROP ROLE`. */
  close(): Promise<void>;
}

async function lockedSession(sharedUrl: string, mode: 'exclusive' | 'shared'): Promise<Client> {
  const client = new Client({ connectionString: sharedUrl });
  await client.connect();
  try {
    const database = await client.query<{ d: string }>('SELECT current_database() AS d');
    if (database.rows[0]?.d !== 'medora_test') {
      throw new Error('The cluster-role lock is only taken on the disposable medora_test.');
    }
    await client.query(`SET lock_timeout = ${String(CLUSTER_ROLE_LOCK_TIMEOUT_MS)}`);
    const fn = mode === 'exclusive' ? 'pg_advisory_lock' : 'pg_advisory_lock_shared';
    try {
      await client.query(`SELECT ${fn}($1)`, [CLUSTER_ROLE_LOCK]);
    } catch (error) {
      if ((error as { code?: unknown }).code !== '55P03') throw error;
      const what =
        mode === 'exclusive' ? 'opening a cluster-role window' : 'migrating an isolated database';
      throw new Error(
        `Timed out after ${String(CLUSTER_ROLE_LOCK_TIMEOUT_MS)} ms waiting for the cluster-role lock (${what}).`,
        { cause: error },
      );
    }
  } catch (error) {
    await client.end();
    throw error;
  }
  return client;
}

/**
 * Opens the exclusive window. Waits for isolated-database migrations in
 * progress to finish; none starts until {@link ClusterRoleWindow.close}.
 * The spec that opens it must not create an isolated database while it is
 * open (it would wait for itself): create it before.
 */
export async function openClusterRoleWindow(sharedUrl: string): Promise<ClusterRoleWindow> {
  const session = await lockedSession(sharedUrl, 'exclusive');
  let closed = false;
  return {
    async close(): Promise<void> {
      if (closed) throw new Error('This cluster-role window is already closed.');
      closed = true;
      try {
        const released = await session.query<{ ok: boolean }>(
          'SELECT pg_advisory_unlock($1) AS ok',
          [CLUSTER_ROLE_LOCK],
        );
        if (released.rows[0]?.ok !== true)
          throw new Error('The cluster-role lock was not held by its window.');
      } finally {
        await session.end();
      }
    },
  };
}

/**
 * Runs `work` (an isolated database's `migrate deploy`) holding the lock
 * shared, so it never overlaps an open window. Shared holders do not exclude
 * each other.
 */
export async function withMigrationGate<T>(sharedUrl: string, work: () => Promise<T>): Promise<T> {
  const session = await lockedSession(sharedUrl, 'shared');
  try {
    return await work();
  } finally {
    // Ending the session releases its session-level advisory lock.
    await session.end();
  }
}
