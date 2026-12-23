import pg from 'pg';

/**
 * One writer of the `platform_settings` slices at a time, across Vitest's
 * parallel workers (#257).
 *
 * `platform_settings` is a singleton: one row per slice, shared by every
 * file in the run. Two spec files write those rows through the API, and
 * each asserts on what it wrote:
 *
 * · `platform-settings.e2e-spec.ts` writes every slice, asserts across
 *   cases on what it wrote (the stale-revision 409 names its own
 *   "First writer"; the 422 refusal checks the `loginAttemptLimit` an
 *   earlier case set), deliberately stores a malformed and an empty
 *   `security` slice to prove the policy fallback, and restores every
 *   slice in `afterAll` from a snapshot taken in `beforeAll`.
 * · `audit-coverage.e2e-spec.ts` has one case that PATCHes `branding`
 *   and then `security` at the revision it has just read, and expects
 *   200 for both.
 *
 * Interleaved, each broke the other: a write between the other file's
 * read and write turns its 200 into a 409, or its 409's `theirs` into the
 * other file's value; and `audit-coverage` reading `security` while it
 * held the malformed value wrote that value back and got 422.
 *
 * `schema-platform.e2e-spec.ts` reads the stored slices once, to prove
 * they keep every seeded field name, and the malformed and empty
 * `security` slices are exactly what that check refuses — so that one
 * read takes the lock too.
 *
 * Deleting an account is a slice write too: `platform_settings.updated_by`
 * is `ON DELETE SET NULL`, and the table's `set_updated_at` trigger stamps
 * a new `updated_at` — the revision — on that cascaded update. So a
 * file's `harness.reset()`, which deletes the administrator that last
 * wrote a slice, moves that slice's revision under the other file's
 * read-then-PATCH. Holding the lock only around the PATCHes still failed
 * `audit-coverage` with a 409 in 10 of 12 runs, for exactly this reason.
 *
 * The windows are as narrow as correctness allows: `platform-settings`
 * holds it from its snapshot to the end of its `afterAll` (its state is
 * asserted across cases, and its own reset deletes its administrator);
 * `audit-coverage` holds it for its one case and, before releasing,
 * detaches its administrator from the slices so its later reset touches
 * none of them; `schema-platform` holds it for its one read. Every other
 * file, and every other case in those files, keeps running in parallel.
 * This is the mechanism of `delivery-worker-lock.ts`, with its own key.
 *
 * A worker that dies holding the lock drops its connection, and
 * PostgreSQL releases a session lock with it, so a crashed file cannot
 * wedge the next one.
 */

/** Arbitrary, fixed, and used for nothing else in this repository. */
const PLATFORM_SETTINGS_LOCK = 4_120_421;

/**
 * How long a holder waits for the current one to finish. The longest
 * holder is `platform-settings.e2e-spec.ts`, which takes seconds; the hook
 * or case that calls this must allow at least this long.
 */
export const PLATFORM_SETTINGS_LOCK_TIMEOUT_MS = 180_000;

export interface PlatformSettingsLock {
  release(): Promise<void>;
}

export async function acquirePlatformSettingsLock(
  connectionString: string = process.env['DATABASE_URL'] ?? '',
): Promise<PlatformSettingsLock> {
  const client = new pg.Client({ connectionString });
  await client.connect();

  try {
    // Server-side bound, so a wait that outlives the hook fails with a
    // named error rather than as an anonymous timeout.
    await client.query(`SET lock_timeout = ${String(PLATFORM_SETTINGS_LOCK_TIMEOUT_MS)}`);
    await client.query('SELECT pg_advisory_lock($1)', [PLATFORM_SETTINGS_LOCK]);
  } catch (error) {
    await client.end();
    throw error;
  }

  return {
    async release(): Promise<void> {
      try {
        await client.query('SELECT pg_advisory_unlock($1)', [PLATFORM_SETTINGS_LOCK]);
      } finally {
        await client.end();
      }
    },
  };
}
