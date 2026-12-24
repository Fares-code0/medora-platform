import { MutationObserver, QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { act, render, waitFor } from '@testing-library/react-native';
import { Text } from 'react-native';

import { apiClient } from '@/api/client';
import { optimisticUpdate, type OptimisticContext } from '@/api/optimistic';
import { createQueryClient } from '@/api/query-client';
import { notificationKeys } from '@/features/notifications/keys';
import type { SecureStore } from '@/storage/ports';
import { createInMemorySecureStore } from '@/storage/secure-store';

import type { AuthService, SignInResult } from './model/types';
import { SESSION_GUARD_KEY } from './session-guard';
import { SessionProvider, useSession } from './SessionProvider';
import { createTokenStorage } from './storage';

/**
 * Two accounts on one phone, part two (issue #48): what the keychain holds,
 * and what an optimistic write still on the wire may do after sign-out.
 * `account-switch.test.tsx` covers the cache, recent doctors and held link.
 */

const A_MARK = 'account-a-only';
const REFRESH_KEY = 'medora.refresh-token';

const result = (n: string, name: string): SignInResult => ({
  tokens: { accessToken: `access-${n}`, refreshToken: `refresh-${n}` },
  identity: {
    subjectId: `subject-${n}`,
    role: 'patient',
    displayName: name,
    email: `${n}@example.com`,
    emailVerified: true,
  },
});
const ACCOUNT_A = result('a', `Sara ${A_MARK}`);
const ACCOUNT_B = result('b', 'Omar');

type Feed = { id: string; title: string; read: boolean }[];
const A_FEED: Feed = [{ id: 'n-1', title: A_MARK, read: false }];

let session: ReturnType<typeof useSession> | null = null;
let mounted: QueryClient | null = null;

function Probe() {
  const s = useSession();
  session = s;
  return <Text testID="status">{s.state.status}</Text>;
}

async function mount() {
  const queryClient = createQueryClient();
  mounted = queryClient;
  const store: SecureStore = createInMemorySecureStore();
  const auth = {
    refresh: jest.fn(() => Promise.resolve(ACCOUNT_A)),
    logout: jest.fn(() => Promise.resolve()),
    reportActivity: jest.fn(() => Promise.resolve()),
  } as unknown as AuthService;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <SessionProvider authService={auth} tokenStorage={createTokenStorage(store)}>
        <Probe />
      </SessionProvider>
    </QueryClientProvider>,
  );
  const status = () => view.getByTestId('status').props.children as string;
  await waitFor(() => expect(status()).toBe('unauthenticated'));
  const signIn = async (r: SignInResult) => {
    await act(async () => {
      await session?.adoptSession(r);
    });
    await waitFor(() => expect(status()).toBe('authenticated'));
  };
  const signOut = async () => {
    await act(async () => {
      await session?.logout();
    });
    await waitFor(() => expect(status()).toBe('unauthenticated'));
  };
  return { queryClient, store, signIn, signOut };
}

/** A's mark-read, built as `NotificationsScreen` builds it, with a request we settle by hand. */
function startMarkRead(queryClient: QueryClient) {
  let succeed: () => void = () => undefined;
  let fail: (error: Error) => void = () => undefined;
  const request = new Promise<void>((resolve, reject) => {
    succeed = resolve;
    fail = reject;
  });
  const onRollback = jest.fn();
  const observer = new MutationObserver<void, Error, string, OptimisticContext>(queryClient, {
    mutationFn: () => request,
    ...optimisticUpdate<string, Feed, void, Error>({
      queryClient,
      queryKey: notificationKeys.lists(),
      apply: (current, id) => current.map((n) => (n.id === id ? { ...n, read: true } : n)),
      onRollback,
    }),
  });
  const settled = observer.mutate('n-1').catch(() => undefined);
  return { settled, succeed, fail, onRollback };
}

async function inFlightMarkRead(t: Awaited<ReturnType<typeof mount>>) {
  await t.signIn(ACCOUNT_A);
  t.queryClient.setQueryData(notificationKeys.lists(), A_FEED);
  const write = startMarkRead(t.queryClient);
  await waitFor(() =>
    expect(t.queryClient.getQueryData<Feed>(notificationKeys.lists())?.[0]?.read).toBe(true),
  );
  return write;
}

const cachedData = (queryClient: QueryClient) =>
  JSON.stringify(
    queryClient
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  );

afterEach(() => {
  mounted?.clear();
  mounted = null;
  apiClient.setAccessToken(null);
  session = null;
});

describe('secure storage across an account switch', () => {
  it("holds A's refresh token while signed in and none of A's once B is in", async () => {
    const t = await mount();
    await t.signIn(ACCOUNT_A);
    expect(await t.store.getItem(REFRESH_KEY)).toBe('refresh-a');

    await t.signOut();
    expect(await t.store.getItem(REFRESH_KEY)).toBeNull();
    expect(await t.store.getItem(SESSION_GUARD_KEY)).toBeNull();

    await t.signIn(ACCOUNT_B);
    expect(await t.store.getItem(REFRESH_KEY)).toBe('refresh-b');
  });
});

describe('an optimistic write still on the wire at sign-out', () => {
  it("leaves the cache empty and says nothing when A's write fails with nobody signed in", async () => {
    const t = await mount();
    const write = await inFlightMarkRead(t);

    await t.signOut();
    await act(async () => {
      write.fail(new Error('offline'));
      await write.settled;
    });

    expect(t.queryClient.getQueryCache().getAll()).toHaveLength(0);
    expect(t.queryClient.getQueryData(notificationKeys.lists())).toBeUndefined();
    expect(write.onRollback).not.toHaveBeenCalled();
  });

  it("does not put A's feed back when A's write SUCCEEDS after B signed in", async () => {
    const t = await mount();
    const write = await inFlightMarkRead(t);

    await t.signOut();
    await t.signIn(ACCOUNT_B);
    await act(async () => {
      write.succeed();
      await write.settled;
    });

    expect(cachedData(t.queryClient)).not.toContain(A_MARK);
  });

  it("does not announce A's rollback in B's session, and leaves B's feed alone", async () => {
    const t = await mount();
    const write = await inFlightMarkRead(t);

    await t.signOut();
    await t.signIn(ACCOUNT_B);
    const B_FEED: Feed = [{ id: 'n-9', title: 'for B', read: false }];
    t.queryClient.setQueryData(notificationKeys.lists(), B_FEED);
    await act(async () => {
      write.fail(new Error('offline'));
      await write.settled;
    });

    // The toast provider outlives the session: a message about A's screen
    // must not appear over B's.
    expect(write.onRollback).not.toHaveBeenCalled();
    expect(t.queryClient.getQueryData(notificationKeys.lists())).toEqual(B_FEED);
  });

  it('still rolls back, and reports, for the session that sent it', async () => {
    const t = await mount();
    const write = await inFlightMarkRead(t);

    await act(async () => {
      write.fail(new Error('offline'));
      await write.settled;
    });

    expect(t.queryClient.getQueryData<Feed>(notificationKeys.lists())?.[0]?.read).toBe(false);
    expect(write.onRollback).toHaveBeenCalledTimes(1);
  });
});
