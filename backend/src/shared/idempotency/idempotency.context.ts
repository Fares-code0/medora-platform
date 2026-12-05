import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The `Idempotency-Key` claim the current request holds (D-06).
 *
 * The interceptor claims the key in its own short transaction — that
 * committed `in_progress` row is what makes a concurrent duplicate answer
 * 409 instead of executing — and then runs the handler inside this store.
 * A service whose write runs in a transaction reads the claim from here
 * and calls `IdempotencyStore.commitWithin(tx, body)`, so the stored
 * result commits **with** the operation it describes: a rollback takes
 * the completion with it, and a crash or an error after the commit can
 * no longer release the key or strand it `in_progress`.
 *
 * Held in an `AsyncLocalStorage` rather than threaded through every
 * service signature, the same way the tenant context is: the key is a
 * property of the HTTP request, not of the domain call.
 */
interface ClaimContext {
  readonly claimId: string;
}

const storage = new AsyncLocalStorage<ClaimContext>();

/** Runs `work` with `claimId` as the current request's claim. */
export function runWithIdempotencyClaim<T>(claimId: string, work: () => T): T {
  return storage.run({ claimId }, work);
}

/** The claim the current request holds, or `undefined` when it sent no key. */
export function currentIdempotencyClaim(): string | undefined {
  return storage.getStore()?.claimId;
}
