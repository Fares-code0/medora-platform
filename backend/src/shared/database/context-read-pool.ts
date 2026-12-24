import { AsyncLocalStorage } from 'node:async_hooks';

import { Pool, type PoolClient, type QueryArrayConfig, type QueryArrayResult } from 'pg';

import { TENANT_SETTINGS_SQL } from './tenant-context';

/**
 * The `pg` pool behind Prisma, which can send one read together with its
 * tenant context (#175).
 *
 * A read outside a transaction needs four statements: BEGIN, the
 * transaction-local context, the read, COMMIT. Sent one at a time they cost
 * four round trips and four socket writes, on every read of every request.
 * `readWithContext` sends the same four, in the same order, in one write.
 *
 * Nothing is less strict:
 *  - PostgreSQL runs a connection's statements in order, so the read still
 *    runs after its context. If BEGIN or the context fails, the read rejects.
 *  - The answer is handed over only after COMMIT has been answered.
 *  - A connection whose BEGIN or COMMIT failed is closed, never reused.
 *
 * One difference: COMMIT does not wait for the answer to be decoded. A
 * `SELECT` of a function that writes keeps its write even when the decoding
 * then fails; run one inside an explicit transaction, or with `$executeRaw`,
 * as the application does.
 *
 * All statements stay unnamed and the context stays transaction-local, so
 * this assumes no pooler, pooling mode or connection limit. It does need the
 * server side to accept pipelined statements, as PostgreSQL does.
 */

interface ContextRead {
  /** The parameters of `TENANT_SETTINGS_SQL`, signature included. */
  readonly settings: string[];
  sent: boolean;
}

const pending = new AsyncLocalStorage<ContextRead>();

/** Thrown when a read did not go through a `ContextReadPool`: it ran without its context. */
export class ContextReadNotSentError extends Error {
  constructor() {
    super('A tenant-context read reached the database without its context; its answer was discarded.');
    this.name = 'ContextReadNotSentError';
  }
}

/** Runs `read`, whose one statement a `ContextReadPool` sends under `settings`. */
export async function readWithContext<T>(settings: string[], read: () => Promise<T>): Promise<T> {
  const store: ContextRead = { settings, sent: false };
  const result = await pending.run(store, read);
  if (!store.sent) throw new ContextReadNotSentError();
  return result;
}

/** The connection's socket. `pg` does not declare it; without it the statements go out in separate writes. */
interface Corkable {
  readonly connection?: { readonly stream?: { cork?(): void; uncork?(): void } };
}

async function sendTogether(
  client: PoolClient,
  settings: string[],
  read: QueryArrayConfig,
): Promise<QueryArrayResult> {
  let lost: Error | undefined;
  const onError = (error: Error): void => {
    lost ??= error;
  };
  client.on('error', onError);
  const stream = (client as Corkable).connection?.stream;
  stream?.cork?.();
  const sent: Promise<unknown>[] = [];
  try {
    sent.push(client.query('BEGIN'));
    sent.push(client.query(TENANT_SETTINGS_SQL, settings));
    sent.push(client.query(read));
    sent.push(client.query('COMMIT'));
  } catch (error) {
    // Sent in part: the connection is closed, and what it still answers is moot.
    void Promise.allSettled(sent);
    client.removeListener('error', onError);
    client.release(error as Error);
    throw error;
  } finally {
    stream?.uncork?.();
  }
  const outcomes = await Promise.allSettled(sent);
  client.removeListener('error', onError);
  client.release(lost ?? (outcomes[0]?.status === 'rejected' || outcomes[3]?.status === 'rejected'));
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') throw outcome.reason;
  }
  return (outcomes[2] as PromiseFulfilledResult<QueryArrayResult>).value;
}

export class ContextReadPool extends Pool {
  override query = ((...args: Parameters<Pool['query']>) => {
    const store = pending.getStore();
    if (store === undefined) return super.query(...args);
    // One statement per context: a second one would run unseen by its caller.
    if (store.sent) throw new Error('A tenant-context read is one statement');
    store.sent = true;
    return this.connect().then((client) =>
      sendTogether(client, store.settings, args[0] as unknown as QueryArrayConfig),
    );
  }) as Pool['query'];
}
