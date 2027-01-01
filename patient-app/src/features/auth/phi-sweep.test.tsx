import { useQuery } from '@tanstack/react-query';
import { act, screen, waitFor } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { getDraft, setDraft } from '@/drafts/draft-store';
import { createInMemorySecureStore } from '@/storage/secure-store';
import { renderWithProviders } from '@/test/render';

import type { SessionLockPolicy } from './lock-policy';
import type { AuthService, SignInResult } from './model/types';
import { SessionProvider, useSession } from './SessionProvider';
import { createTokenStorage } from './storage';

/**
 * The background sweep over a screen that stays mounted — T-11.
 *
 * `session.test.tsx` proves the cache is emptied. With biometric unlock
 * off nothing unmounts the screens, and removing a query from under one
 * leaves it showing the old data and deaf to every later invalidation.
 * The documented cost of the sweep is "a refetch", so that is what is
 * asserted, along with the PHI leaving the screen before the answer.
 */

const SIGNED_IN: SignInResult = {
  tokens: { accessToken: 'access-1', refreshToken: 'refresh-1' },
  identity: {
    subjectId: 'subject-1',
    role: 'patient',
    displayName: 'Sara Ahmed',
    email: 'sara@example.com',
    emailVerified: true,
  },
};

const POLICY: SessionLockPolicy = {
  phiSweepAfterMs: 5 * 60_000,
  reauthenticateAfterMs: 60 * 60_000,
};

/** `AppState` whose `remove()` really removes — the provider resubscribes. */
function captureAppState() {
  const listeners: ((state: AppStateStatus) => void)[] = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.push(listener);
    return {
      remove: () => {
        const index = listeners.indexOf(listener);
        if (index >= 0) listeners.splice(index, 1);
      },
    };
  });
  return (state: AppStateStatus) => {
    for (const listener of [...listeners]) listener(state);
  };
}

function Status() {
  return <Text testID="status">{useSession().state.status}</Text>;
}

/** A screen showing one query while the app is away. */
function OpenList({
  domain,
  fetch,
  enabled = true,
}: {
  domain: string;
  fetch: () => Promise<string>;
  enabled?: boolean;
}) {
  const { data, isError } = useQuery({ queryKey: [domain, 'open'], queryFn: fetch, enabled });
  return <Text testID={`open-${domain}`}>{data ?? (isError ? 'failed' : 'loading')}</Text>;
}

const shown = (domain: string) => String(screen.getByTestId(`open-${domain}`).props.children);

/** The answers are the test's to give, so what is on screen meanwhile can be read. */
function answers() {
  const pending: { resolve: (value: string) => void; reject: (error: Error) => void }[] = [];
  const fetch = jest.fn(
    () =>
      new Promise<string>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return {
    fetch,
    resolve: (value: string) => act(async () => pending.shift()?.resolve(value)),
    reject: () => act(async () => pending.shift()?.reject(new Error('offline'))),
  };
}

async function open(domain: string, options: { biometrics?: boolean } = {}) {
  const emit = captureAppState();
  const storage = createTokenStorage(createInMemorySecureStore());
  await storage.writeRefreshToken('refresh-1');
  const list = answers();
  const tree = (enabled: boolean) => (
    <SessionProvider
      authService={
        {
          refresh: jest.fn(() => Promise.resolve(SIGNED_IN)),
          logout: jest.fn(() => Promise.resolve()),
          reportActivity: jest.fn(() => Promise.resolve()),
        } as unknown as AuthService
      }
      tokenStorage={storage}
      lockPolicy={POLICY}
      isBiometricUnlockEnabled={() => options.biometrics ?? false}
    >
      <Status />
      <OpenList domain={domain} fetch={list.fetch} enabled={enabled} />
    </SessionProvider>
  );
  const view = renderWithProviders(tree(true));
  await waitFor(() => expect(screen.getByTestId('status').props.children).toBe('authenticated'));
  await list.resolve('before');
  await waitFor(() => expect(shown(domain)).toBe('before'));

  /** Away for six minutes, and back. The clock is real again afterwards. */
  const awayAndBack = async () => {
    const start = Date.now();
    const clock = jest.spyOn(Date, 'now').mockReturnValue(start);
    await act(async () => {
      emit('background');
      clock.mockReturnValue(start + 6 * 60_000);
      emit('active');
    });
    clock.mockRestore();
  };
  return { ...view, list, awayAndBack, disable: () => view.rerender(tree(false)) };
}

afterEach(() => jest.restoreAllMocks());

describe('the background sweep, with biometric unlock off', () => {
  // `patient-link` is what a link change keeps; `doctors` is on no PHI list,
  // and is here because the sweep has never depended on that list being complete.
  it.each(['appointments', 'patient-link', 'doctors'])(
    'drops and re-reads what a mounted screen shows, and the screen keeps updating (%s)',
    async (domain) => {
      const { list, awayAndBack, queryClient } = await open(domain);

      await awayAndBack();
      // Gone from the screen while the answer is still on its way.
      await waitFor(() => expect(shown(domain)).toBe('loading'));
      expect(list.fetch).toHaveBeenCalledTimes(2);
      await list.resolve('after');
      await waitFor(() => expect(shown(domain)).toBe('after'));

      act(() => void queryClient.invalidateQueries({ queryKey: [domain] }));
      await list.resolve('later');
      await waitFor(() => expect(shown(domain)).toBe('later'));
    },
  );

  it('does not bring the old data back when the re-read fails', async () => {
    const { list, awayAndBack, queryClient } = await open('appointments');

    await awayAndBack();
    await list.reject();

    await waitFor(() => expect(shown('appointments')).toBe('failed'));
    expect(queryClient.getQueryData(['appointments', 'open'])).toBeUndefined();
  });

  it('drops the data of a mounted screen whose query is switched off', async () => {
    const { awayAndBack, disable } = await open('health-records');
    disable();
    expect(shown('health-records')).toBe('before');

    await awayAndBack();

    await waitFor(() => expect(shown('health-records')).toBe('loading'));
  });

  it('removes what no screen shows, finished writes and unsent text', async () => {
    const { awayAndBack, queryClient } = await open('appointments');
    for (const domain of ['messages', 'unlisted']) {
      queryClient.setQueryDefaults([domain], { gcTime: Infinity });
      queryClient.setQueryData([domain, 'list'], 'left behind');
    }
    await queryClient
      .getMutationCache()
      .build(queryClient, { mutationFn: async () => undefined })
      .execute(undefined);
    setDraft('thread:CV-1', 'private words');

    await awayAndBack();

    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([['appointments', 'open']]);
    expect(queryClient.getMutationCache().getAll()).toEqual([]);
    expect(getDraft('thread:CV-1')).toBeUndefined();
  });
});

it('asks for nothing when the lock is about to replace the screens', async () => {
  const { list, awayAndBack, queryClient } = await open('appointments', { biometrics: true });

  await awayAndBack();

  expect(list.fetch).toHaveBeenCalledTimes(1);
  expect(queryClient.getQueryCache().getAll()).toEqual([]);
});
