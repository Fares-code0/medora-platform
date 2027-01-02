import { AsyncLocalStorage } from 'node:async_hooks';

import type { PrismaPg } from '@prisma/adapter-pg';

/**
 * ADR-057 — "did this request already commit a write?"
 *
 * A pool timeout or lock wait that fails a LATER statement of a request does
 * not undo an EARLIER one that committed (a password reset commits, then its
 * audit write hits pool exhaustion). Telling the client "503, retry" there
 * invites a duplicate. `DatabaseBusyInterceptor` therefore maps to the
 * retryable 503 only while `hasCommittedWrite()` is false.
 *
 * Tracked at the driver-adapter boundary, below every repository and
 * independent of tenant context: a write statement outside a transaction
 * counts when it succeeds; a write inside a transaction counts when that
 * transaction commits. Conservative by design: a statement is a write if it
 * contains INSERT/UPDATE/DELETE/MERGE/TRUNCATE/CALL/COPY (row-lock clauses
 * `FOR [NO KEY] UPDATE|SHARE` excluded). A SELECT that calls a writing
 * function is NOT detected (none is used by the application; a new one must
 * call `noteCommittedWrite()`).
 */
interface State {
  committed: boolean;
}

const storage = new AsyncLocalStorage<State>();

/** Runs `work` with a fresh per-request flag. */
export function trackCommittedWrites<T>(work: () => T): T {
  return storage.run({ committed: false }, work);
}

/**
 * Runs the request's own bookkeeping (taking and giving back an
 * `Idempotency-Key`) under a flag of its own: its commit is not work the
 * client asked for, so a retry after it repeats nothing. Only for writes
 * like that. `work` is awaited inside, because Prisma starts a query when
 * it is awaited and not when it is built.
 */
export function withoutCountingWrites<T>(work: () => Promise<T>): Promise<T> {
  return storage.run({ committed: false }, async () => await work());
}

export function noteCommittedWrite(): void {
  const state = storage.getStore();
  if (state !== undefined) state.committed = true;
}

/** True once this request committed any write; false outside a tracked request. */
export function hasCommittedWrite(): boolean {
  return storage.getStore()?.committed === true;
}

const WRITE_KEYWORD = /\b(INSERT|UPDATE|DELETE|MERGE|TRUNCATE|CALL|COPY)\b/i;
const ROW_LOCK = /\bFOR\s+(NO\s+KEY\s+)?(UPDATE|SHARE|KEY\s+SHARE)\b/gi;

export function isWriteSql(sql: string): boolean {
  return WRITE_KEYWORD.test(sql.replace(ROW_LOCK, ' '));
}

type Adapter = Awaited<ReturnType<PrismaPg['connect']>>;
type Transaction = Awaited<ReturnType<Adapter['startTransaction']>>;

function trackedTransaction(tx: Transaction): Transaction {
  let wrote = false;
  const settle = (): void => {
    if (wrote) noteCommittedWrite();
  };
  return new Proxy(tx, {
    get(target, property, receiver) {
      if (property === 'queryRaw' || property === 'executeRaw') {
        return async (query: Parameters<Transaction['queryRaw']>[0]): Promise<unknown> => {
          const result = await (property === 'queryRaw' ? target.queryRaw(query) : target.executeRaw(query));
          if (/^\s*COMMIT\b/i.test(query.sql)) settle();
          else if (isWriteSql(query.sql)) wrote = true;
          return result;
        };
      }
      if (property === 'commit') {
        return async (): Promise<unknown> => {
          const result = await target.commit();
          settle();
          return result;
        };
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** Wraps the outermost adapter so every statement and transaction is observed. */
export function withCommitTracking(adapter: Adapter): Adapter {
  return new Proxy(adapter, {
    get(target, property, receiver) {
      if (property === 'queryRaw' || property === 'executeRaw') {
        return async (query: Parameters<Adapter['queryRaw']>[0]): Promise<unknown> => {
          const result = await (property === 'queryRaw' ? target.queryRaw(query) : target.executeRaw(query));
          if (isWriteSql(query.sql)) noteCommittedWrite();
          return result;
        };
      }
      if (property === 'startTransaction') {
        return async (...args: Parameters<Adapter['startTransaction']>) =>
          trackedTransaction(await target.startTransaction(...args));
      }
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}

/** A `PrismaPg` factory whose adapters are commit-tracked. */
export function commitTrackingFactory(factory: PrismaPg): PrismaPg {
  return new Proxy(factory, {
    get(target, property, receiver) {
      if (property === 'connect') return async () => withCommitTracking(await target.connect());
      const value: unknown = Reflect.get(target, property, receiver);
      return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
    },
  });
}
