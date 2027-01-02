import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';

import { optimisticUpdate, type OptimisticContext } from './optimistic';
import { resetPhiCache } from './query-client';

/**
 * The optimistic-update pattern — checklist R-07.
 *
 * The three steps are asserted separately because each of them is a bug
 * somebody has shipped: an update that a racing refetch undoes, an
 * update with no snapshot to undo it, and a failure that leaves the lie
 * on screen.
 */

interface Note {
  readonly id: string;
  readonly read: boolean;
}

const UNREAD: Note[] = [
  { id: 'a', read: false },
  { id: 'b', read: false },
];

function markRead(notes: Note[], id: string): Note[] {
  return notes.map((note) => (note.id === id ? { ...note, read: true } : note));
}

function harness(options: { onRollback?: () => void } = {}) {
  // `gcTime: Infinity` keeps these assertions about the cache, and keeps
  // the suite from leaving a garbage-collection timer running after the
  // last test.
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  const callbacks = optimisticUpdate<string, Note[]>({
    queryClient,
    queryKey: ['notes'],
    apply: markRead,
    ...(options.onRollback === undefined ? {} : { onRollback: options.onRollback }),
  });

  // TanStack hands every mutation callback a `MutationFunctionContext`
  // this module ignores. The tests build the smallest real one rather
  // than casting the signatures away, so a change to them fails here.
  const fnContext = { client: queryClient, meta: undefined };

  return {
    queryClient,
    async mutate(id: string): Promise<OptimisticContext | undefined> {
      return callbacks.onMutate?.(id, fnContext);
    },
    async fail(id: string, result: OptimisticContext | undefined) {
      await callbacks.onError?.(new Error('offline'), id, result, fnContext);
    },
    async settle(id: string, result: OptimisticContext | undefined) {
      await callbacks.onSettled?.(undefined, null, id, result, fnContext);
    },
  };
}

describe('applying the update', () => {
  it('writes the expected value into every matching query', async () => {
    const { queryClient, mutate } = harness();
    queryClient.setQueryData(['notes', 'list', {}], UNREAD);
    queryClient.setQueryData(['notes', 'list', { unreadOnly: true }], UNREAD);

    await mutate('a');

    expect(queryClient.getQueryData(['notes', 'list', {}])).toEqual([
      { id: 'a', read: true },
      { id: 'b', read: false },
    ]);
    expect(queryClient.getQueryData(['notes', 'list', { unreadOnly: true }])).toEqual([
      { id: 'a', read: true },
      { id: 'b', read: false },
    ]);
  });

  it('leaves a query that holds nothing alone rather than inventing a list', async () => {
    const { queryClient, mutate } = harness();

    await mutate('a');

    expect(queryClient.getQueryData(['notes', 'list', {}])).toBeUndefined();
  });

  it('cancels an in-flight refetch, which would otherwise land last and win', async () => {
    const { queryClient, mutate } = harness();
    queryClient.setQueryData(['notes', 'list', {}], UNREAD);
    const cancel = jest.spyOn(queryClient, 'cancelQueries');

    await mutate('a');

    expect(cancel).toHaveBeenCalledWith({ queryKey: ['notes'] });
  });
});

describe('rolling back', () => {
  it('restores exactly what was there before', async () => {
    const { queryClient, mutate, fail } = harness();
    queryClient.setQueryData(['notes', 'list', {}], UNREAD);

    const context = await mutate('a');
    await fail('a', context);

    expect(queryClient.getQueryData(['notes', 'list', {}])).toEqual(UNREAD);
  });

  it('tells the call site, after the cache is already back', async () => {
    const seen: (Note[] | undefined)[] = [];
    const harnessed = harness({
      onRollback: () => {
        seen.push(harnessed.queryClient.getQueryData(['notes', 'list', {}]));
      },
    });
    harnessed.queryClient.setQueryData(['notes', 'list', {}], UNREAD);

    const context = await harnessed.mutate('a');
    await harnessed.fail('a', context);

    // The message must never describe a screen that has not been put
    // back yet, so by the time it runs the old value is already there.
    expect(seen).toEqual([UNREAD]);
  });

  it('does nothing when there is no snapshot, rather than throwing over a failure', async () => {
    // `onMutate` can be skipped entirely — a mutation cancelled before
    // it started has no snapshot, and that must not turn one failure
    // into two.
    const { queryClient, fail } = harness();
    queryClient.setQueryData(['notes', 'list', {}], UNREAD);

    await fail('a', undefined);

    expect(queryClient.getQueryData(['notes', 'list', {}])).toEqual(UNREAD);
  });
});

describe('handing authority back to the server', () => {
  it('invalidates on success as well as on failure', async () => {
    const { queryClient, mutate, settle } = harness();
    queryClient.setQueryData(['notes', 'list', {}], UNREAD);
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');

    const context = await mutate('a');
    await settle('a', context);

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['notes'] });
  });
});

/**
 * A rollback that lands after the session it belonged to has ended.
 *
 * Signing out clears the query cache (`clearPhiCache`), but it cannot stop a
 * request already on the wire, and TanStack still runs the mutation's
 * `onError` after `clear()`. A rollback that wrote by key would then
 * re-create the feed the sign-out removed — holding the previous account's
 * data — or overwrite the next account's feed with it. These run through a
 * real `MutationObserver`, so the callbacks fire exactly as `useMutation`
 * fires them.
 */
describe('a rollback that outlives its session', () => {
  const KEY = ['notes', 'list', {}] as const;
  const NEXT_ACCOUNT: Note[] = [{ id: 'z', read: false }];

  function inFlight(onRollback?: () => void) {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: Infinity },
        mutations: { retry: false, gcTime: Infinity },
      },
    });
    let fail: (error: Error) => void = () => undefined;
    const request = new Promise<void>((_, reject) => {
      fail = reject;
    });
    const observer = new MutationObserver<void, Error, string, OptimisticContext>(queryClient, {
      mutationFn: () => request,
      ...optimisticUpdate<string, Note[], void, Error>({
        queryClient,
        queryKey: ['notes'],
        apply: markRead,
        ...(onRollback === undefined ? {} : { onRollback }),
      }),
    });
    return {
      queryClient,
      start: async () => {
        const settled = observer.mutate('a').catch(() => undefined);
        // `onMutate` awaits a cancellation first; wait for the optimistic
        // write itself rather than counting microtasks.
        for (let i = 0; i < 50; i += 1) {
          if (queryClient.getQueryData<Note[]>(KEY)?.[0]?.read === true) break;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(queryClient.getQueryData<Note[]>(KEY)?.[0]?.read).toBe(true);
        // Wrapped: an async function returning the bare promise would wait
        // for the mutation to settle, and it settles only when failed.
        return { settled };
      },
      /** For a key that holds nothing: wait for `onMutate` to have finished. */
      startUncached: async () => {
        const settled = observer.mutate('a').catch(() => undefined);
        for (let i = 0; i < 50; i += 1) {
          if (observer.getCurrentResult().context !== undefined) break;
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        expect(observer.getCurrentResult().context).toBeDefined();
        return { settled };
      },
      fail: (inflight: { readonly settled: Promise<unknown> }) => {
        fail(new Error('offline'));
        return inflight.settled;
      },
    };
  }

  it('still rolls back, then tells the call site, when the session is intact', async () => {
    const seen: (Note[] | undefined)[] = [];
    const t = inFlight(() => seen.push(t.queryClient.getQueryData<Note[]>(KEY)));
    t.queryClient.setQueryData(KEY, UNREAD);

    await t.fail(await t.start());

    expect(t.queryClient.getQueryData(KEY)).toEqual(UNREAD);
    expect(seen).toEqual([UNREAD]);
  });

  it('does not resurrect a query the sign-out cleared', async () => {
    const t = inFlight();
    t.queryClient.setQueryData(KEY, UNREAD);
    const inflight = await t.start();

    t.queryClient.clear();
    await t.fail(inflight);

    expect(t.queryClient.getQueryCache().find({ queryKey: KEY, exact: true })).toBeUndefined();
    expect(t.queryClient.getQueryData(KEY)).toBeUndefined();
  });

  it('does not bring back what the background sweep dropped from a mounted screen', async () => {
    // The sweep that keeps the session resets the query in place, so it is
    // still the live instance; the re-read fails here, as it would offline.
    const t = inFlight();
    t.queryClient.setQueryData(KEY, UNREAD);
    const unsubscribe = new QueryObserver(t.queryClient, {
      queryKey: KEY,
      queryFn: () => Promise.reject(new Error('offline')),
      staleTime: Infinity,
    }).subscribe(() => undefined);
    const inflight = await t.start();

    resetPhiCache(t.queryClient);
    await t.fail(inflight);

    expect(t.queryClient.getQueryData(KEY)).toBeUndefined();
    unsubscribe();
  });

  it("leaves the next account's query under the same key untouched", async () => {
    const t = inFlight();
    t.queryClient.setQueryData(KEY, UNREAD);
    const inflight = await t.start();

    t.queryClient.clear();
    t.queryClient.setQueryData(KEY, NEXT_ACCOUNT);
    await t.fail(inflight);

    expect(t.queryClient.getQueryData(KEY)).toEqual(NEXT_ACCOUNT);
  });

  /**
   * The message is the call site's, and it describes a screen. After a
   * sign-out that screen is gone, and the toast provider is not
   * session-scoped: the "couldn't save" would land on the sign-in screen or
   * in the next account's session.
   */
  it('does not tell the call site after the sign-out cleared the cache', async () => {
    const onRollback = jest.fn();
    const t = inFlight(onRollback);
    t.queryClient.setQueryData(KEY, UNREAD);
    const inflight = await t.start();

    t.queryClient.clear();
    await t.fail(inflight);

    expect(onRollback).not.toHaveBeenCalled();
  });

  it('does not tell the call site when the next account has re-created the key', async () => {
    const onRollback = jest.fn();
    const t = inFlight(onRollback);
    t.queryClient.setQueryData(KEY, UNREAD);
    const inflight = await t.start();

    t.queryClient.clear();
    t.queryClient.setQueryData(KEY, NEXT_ACCOUNT);
    await t.fail(inflight);

    expect(onRollback).not.toHaveBeenCalled();
    expect(t.queryClient.getQueryData(KEY)).toEqual(NEXT_ACCOUNT);
  });

  // Nothing cached is not the same as signed out: a failure in the session
  // that sent the request is still that session's to report.
  it('still tells the call site when nothing was cached and the session is intact', async () => {
    const onRollback = jest.fn();
    const t = inFlight(onRollback);

    await t.fail(await t.startUncached());

    expect(onRollback).toHaveBeenCalledTimes(1);
  });

  it('does not tell the call site when nothing was cached and the session has ended', async () => {
    const onRollback = jest.fn();
    const t = inFlight(onRollback);
    const inflight = await t.startUncached();

    t.queryClient.clear();
    await t.fail(inflight);

    expect(onRollback).not.toHaveBeenCalled();
  });
});
