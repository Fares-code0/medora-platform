/**
 * A `system`-scoped read on the CALLER'S OWN transaction (issue #100, item 3).
 *
 * `runAsSystem` opens a context that only the adapter reads when it starts a
 * transaction or a lone statement, so a system read taken while another
 * transaction is open borrows a SECOND pooled connection. Under pool
 * exhaustion that is a `503`, while the first connection waits on it.
 *
 * `withSystemScopeStatement` instead switches the transaction's own scope for
 * exactly one piece of work and puts the previous scope back straight after:
 *
 *   1. read the four transaction-local settings (`app.scope`, `app.hospital_id`,
 *      `app.user_id`, `app.patient_id`);
 *   2. `set_config(…, true)` them to what `runAsSystem` would send: scope
 *      `system`, the other three cleared;
 *   3. run `work` (one statement: nothing else may run under it);
 *   4. in a `finally`, `set_config(…, true)` the values read in step 1.
 *
 * It must be given a transaction client: a read-back after the set throws when
 * the scope did not hold (a non-transactional client). The scope is the literal `'system'` in this file: no argument, request
 * field or setting chooses it, so untrusted input cannot select it. A setting
 * that was never set (`NULL`) is restored as `''`, which the policies read the
 * same way (`app_rls.scope()` is `NULL` for anything but the four names).
 *
 * Failure: if `work` throws, the transaction is normally aborted (SQLSTATE
 * 25P02) and rolls back, taking the settings with it; the restore is still
 * attempted and its own failure is swallowed so the original error surfaces.
 * If `work` succeeded and the restore fails, that failure is thrown —
 * continuing on a widened scope is never acceptable. The caller must not
 * catch the error and carry on using the transaction.
 *
 * No SECURITY DEFINER function and no migration: the policies are untouched.
 *
 * Signed context (D-01): the tenant-context adapter recognises
 * `SET_SYSTEM_SCOPE_SQL` and `RESTORE_SCOPE_SQL` exactly (like
 * `runAsSystemWithin`'s statements) and sends a signed `system` context, then
 * the transaction's opening context re-signed, in their place; the restore's
 * arguments are ignored. Any other `app.*` write is refused by the adapter.
 */

/** The transaction client surface the helper needs (a Prisma transaction client satisfies it). */
export interface ScopeSwapClient {
  $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T>;
}

interface PreviousScope {
  readonly scope: string | null;
  readonly hospital_id: string | null;
  readonly user_id: string | null;
  readonly patient_id: string | null;
}

export const READ_SCOPE_SQL =
  "SELECT current_setting('app.scope', true) AS scope, current_setting('app.hospital_id', true) AS hospital_id, " +
  "current_setting('app.user_id', true) AS user_id, current_setting('app.patient_id', true) AS patient_id";

/** `runAsSystem`'s settings, scope as a literal: nothing here is parameterised by a caller. */
export const SET_SYSTEM_SCOPE_SQL =
  "SELECT set_config('app.scope', 'system', true), set_config('app.hospital_id', '', true), " +
  "set_config('app.user_id', '', true), set_config('app.patient_id', '', true)";

/** Reads the scope the SAME transaction now carries: proof that the swap took effect. */
export const CHECK_SCOPE_SQL = "SELECT current_setting('app.scope', true) AS scope";

/** Puts back the four values read before the swap. */
export const RESTORE_SCOPE_SQL =
  "SELECT set_config('app.scope', $1, true), set_config('app.hospital_id', $2, true), " +
  "set_config('app.user_id', $3, true), set_config('app.patient_id', $4, true)";

export async function withSystemScopeStatement<T>(tx: ScopeSwapClient, work: () => Promise<T>): Promise<T> {
  const previous = (await tx.$queryRawUnsafe<PreviousScope[]>(READ_SCOPE_SQL))[0];
  const restore = (): Promise<unknown> =>
    tx.$queryRawUnsafe(
      RESTORE_SCOPE_SQL,
      previous?.scope ?? '',
      previous?.hospital_id ?? '',
      previous?.user_id ?? '',
      previous?.patient_id ?? '',
    );

  await tx.$queryRawUnsafe(SET_SYSTEM_SCOPE_SQL);
  // `set_config(…, true)` lasts to the end of the transaction. On a client that
  // is not in one (the base PrismaService), each statement autocommits and the
  // setting is gone before `work`, which would then silently see the caller's
  // own scope. The read-back fails closed instead of undercounting.
  const effective = (await tx.$queryRawUnsafe<{ scope: string | null }[]>(CHECK_SCOPE_SQL))[0]?.scope;
  if (effective !== 'system') {
    await restore().catch(() => undefined);
    throw new Error('withSystemScopeStatement needs an open transaction: the system scope did not hold');
  }
  let result: T;
  try {
    result = await work();
  } catch (error) {
    await restore().catch(() => undefined);
    throw error;
  }
  await restore();
  return result;
}
