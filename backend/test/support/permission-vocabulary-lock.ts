import pg from 'pg';

/**
 * One holder at a time of the shared `permissions` vocabulary (#257).
 *
 * `seedReferenceData` refuses a `permissions` table that holds any code
 * outside the Permission union (`prisma/seed/reference-data.ts`,
 * `assertVocabularyIntact`), table-wide, as it must in production.
 * `seed-reference-data.e2e-spec.ts` runs that seed on the shared database
 * inside rolled-back transactions, while `permission-version.e2e-spec.ts`
 * commits a temporary `pv.spec.*` permission for each of its cases (its
 * triggers fire on committed rows). When a seed ran while such a row
 * existed, it refused, and both rolled-back seeding cases failed.
 *
 * So the two windows exclude each other: a `permission-version` case from
 * the creation of its permission to its deletion, and each rolled-back seed.
 * Each window lasts milliseconds to seconds; every other case and file runs
 * in parallel. A session-level advisory lock on a dedicated connection, like
 * `delivery-worker-lock.ts`: a holder that dies releases it with its
 * connection.
 */

/** Arbitrary, fixed, and used for nothing else in this repository. */
const PERMISSION_VOCABULARY_LOCK = 4_120_422;

/**
 * Server-side bound on a wait: the longest window is one rolled-back seed
 * (its transaction allows 30 s). The hook or case that waits must allow at
 * least this long.
 */
export const PERMISSION_VOCABULARY_LOCK_TIMEOUT_MS = 30_000;

export interface PermissionVocabularyLock {
  release(): Promise<void>;
}

export async function acquirePermissionVocabularyLock(
  connectionString: string = process.env['DATABASE_URL'] ?? '',
): Promise<PermissionVocabularyLock> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    await client.query(`SET lock_timeout = ${String(PERMISSION_VOCABULARY_LOCK_TIMEOUT_MS)}`);
    await client.query('SELECT pg_advisory_lock($1)', [PERMISSION_VOCABULARY_LOCK]);
  } catch (error) {
    await client.end();
    throw error;
  }
  return {
    async release(): Promise<void> {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [PERMISSION_VOCABULARY_LOCK]);
      } finally {
        await client.end();
      }
    },
  };
}
