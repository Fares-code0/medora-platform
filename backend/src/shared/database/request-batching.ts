import { AsyncLocalStorage } from 'node:async_hooks';

import { statementOrigin } from './tenant-context';

/**
 * Keeps the statements of one request in that request's tenant context.
 *
 * Prisma does not send every operation where it was called. It queues each
 * `findUnique` and `findUniqueOrThrow`, the parts of a `$transaction([...])`
 * and everything inside an interactive transaction, and sends the whole queue
 * on the next tick, in the async context of whoever queued first. The tenant
 * context is read when a statement is sent (`tenant-context.adapter.ts`), so
 * two requests in the same tick would both run in the context of the first:
 * the second reads with another hospital's rights, or misses its own rows.
 *
 * Two changes to that queue, for every caller at once:
 *
 *  - operations are only combined when they come from the same context;
 *  - a batch is sent in the async context of the request that queued it.
 *
 * The queue is internal to Prisma, like `_runtimeDataModel` in
 * `soft-delete.ts`. If an upgrade moves it this throws, and the application
 * does not start: running without it would mix contexts without a sign.
 * `test/tenant-context-concurrency.e2e-spec.ts` proves it on the database.
 */
interface QueueOptions {
  batchBy: (request: object) => string | undefined;
  singleLoader: (request: object) => Promise<unknown>;
  batchLoader: (requests: readonly object[]) => Promise<unknown>;
}

type Run = ReturnType<typeof AsyncLocalStorage.snapshot>;

export function keepRequestsApart(client: object): void {
  const options = queueOptions(client);
  const { batchBy, singleLoader, batchLoader } = options;

  const origins = new WeakMap<object, string>();
  const callers = new WeakMap<object, Run>();
  let count = 0;

  const originOf = (): string => {
    const origin = statementOrigin();
    if (origin === undefined) return 'none';
    let id = origins.get(origin);
    if (id === undefined) {
      count += 1;
      id = String(count);
      origins.set(origin, id);
    }
    return id;
  };
  const asCaller = <T>(request: object | undefined, work: () => T): T => {
    const run = request === undefined ? undefined : callers.get(request);
    return run === undefined ? work() : run(work);
  };

  // Called while the operation is queued, so still in its caller's context.
  options.batchBy = (request) => {
    const key = batchBy.call(options, request);
    if (key === undefined) return undefined; // Sent at once, where it was called.
    callers.set(request, AsyncLocalStorage.snapshot());
    return `${key}@${originOf()}`;
  };
  options.singleLoader = (request) => asCaller(request, () => singleLoader.call(options, request));
  options.batchLoader = (requests) => asCaller(requests[0], () => batchLoader.call(options, requests));
}

function queueOptions(client: object): QueueOptions {
  const handler = (client as { _requestHandler?: { dataloader?: { options?: Partial<QueueOptions> } } })._requestHandler;
  const options = handler?.dataloader?.options;
  if (
    typeof options?.batchBy !== 'function' ||
    typeof options.singleLoader !== 'function' ||
    typeof options.batchLoader !== 'function'
  ) {
    throw new Error(
      'Prisma no longer has the request queue that keepRequestsApart() changes. ' +
        'Without it, requests of different hospitals can share a tenant context; see request-batching.ts.',
    );
  }
  return options as QueueOptions;
}
