import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render } from '@testing-library/react-native';
import { fetch as streamingFetch } from 'expo/fetch';
import { AppState, Text, type AppStateStatus } from 'react-native';

import { apiClient } from '@/api/client';
import { normalizeNetworkError } from '@/api/errors';
import { createInMemorySecureStore } from '@/storage/secure-store';

import { sessionLockPolicy } from './lock-policy';
import type { AuthService, SignInResult } from './model/types';
import { SessionProvider, useSession } from './SessionProvider';
import { createTokenStorage } from './storage';
import { UserActivityCapture } from './user-activity';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

/**
 * The 60-minute idle limit in the app itself, open or in the background
 * (owner decision 2026-12-24). The server's own check is tested there.
 */
const MINUTE = 60_000;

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

async function pass(ms: number) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

async function open({ offline = false } = {}) {
  const listeners = new Set<(state: AppStateStatus) => void>();
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_event, listener) => {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  });
  const refresh = jest.fn(() => Promise.resolve(SIGNED_IN));
  if (offline) refresh.mockRejectedValueOnce(normalizeNetworkError());
  const reportActivity = jest.fn<Promise<void>, [number]>(() => Promise.resolve());
  const logout = jest.fn(() => Promise.resolve());
  const storage = createTokenStorage(createInMemorySecureStore());
  await storage.writeRefreshToken('refresh-1');

  let session!: ReturnType<typeof useSession>;
  function Probe() {
    session = useSession();
    return <Text>{session.state.status}</Text>;
  }
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <SessionProvider
        authService={{ refresh, reportActivity, logout } as unknown as AuthService}
        tokenStorage={storage}
      >
        <UserActivityCapture>
          <Probe />
        </UserActivityCapture>
      </SessionProvider>
    </QueryClientProvider>,
  );
  await pass(0);
  expect(session.state.status).toBe(offline ? 'unconfirmed' : 'authenticated');

  return {
    refresh,
    reportActivity,
    storage,
    state: () => session.state,
    restore: () =>
      act(async () => {
        await session.retryRestore();
        await jest.advanceTimersByTimeAsync(0);
      }),
    /** A touch anywhere: seen on its way down, and never taken. */
    touch: () => {
      const capture = view.getByTestId('user-activity-capture').props as {
        onStartShouldSetResponderCapture: () => boolean;
      };
      expect(capture.onStartShouldSetResponderCapture()).toBe(false);
    },
    /** A TalkBack double tap: a click, with no touch before it. */
    screenReaderPress: () => {
      const capture = view.getByTestId('user-activity-capture').props as {
        onClickCapture?: () => void;
      };
      capture.onClickCapture?.();
    },
    move: (state: AppStateStatus) =>
      act(async () => {
        listeners.forEach((listener) => {
          listener(state);
        });
        await jest.advanceTimersByTimeAsync(0);
      }),
  };
}

const LOCKED = { status: 'unauthenticated', reason: 'locked' };

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  apiClient.setAccessToken(null);
});

it('is 60 minutes', () => {
  expect(sessionLockPolicy.reauthenticateAfterMs).toBe(60 * MINUTE);
});

it('ends a session left open and untouched for 60 minutes, and not before', async () => {
  const app = await open();

  await pass(59 * MINUTE);
  expect(app.state().status).toBe('authenticated');
  // Opening the app was the only use of it there was to tell of.
  expect(app.reportActivity).toHaveBeenCalledTimes(1);

  await pass(MINUTE);
  expect(app.state()).toMatchObject(LOCKED);
  expect(apiClient.hasAccessToken()).toBe(false);
  expect(await app.storage.readRefreshToken()).toBeNull();
});

it('keeps a session in use, and tells the server about once a minute', async () => {
  const app = await open();

  for (let spent = 0; spent < 120 * MINUTE; spent += 20_000) {
    app.touch();
    await pass(20_000);
  }

  expect(app.state().status).toBe('authenticated');
  expect(app.reportActivity.mock.calls.length).toBeGreaterThan(100);
  expect(app.reportActivity.mock.calls.length).toBeLessThanOrEqual(121);
  expect(Math.max(...app.reportActivity.mock.calls.map(([ago]) => ago))).toBeLessThanOrEqual(60);
});

it('keeps a session a screen-reader user is working in, though nothing is touched', async () => {
  const app = await open();

  for (let spent = 0; spent < 90 * MINUTE; spent += 10 * MINUTE) {
    app.screenReaderPress();
    await pass(10 * MINUTE);
  }

  expect(app.state().status).toBe('authenticated');
  expect(app.reportActivity.mock.calls.length).toBeGreaterThan(5);
});

it('says again what the server did not hear', async () => {
  const app = await open();
  await pass(1_000);
  app.touch();
  app.reportActivity.mockRejectedValueOnce(new Error('offline'));
  await pass(MINUTE);
  const heard = app.reportActivity.mock.calls.length;
  await pass(MINUTE);
  expect(app.reportActivity).toHaveBeenCalledTimes(heard + 1);
  await pass(MINUTE);
  expect(app.reportActivity).toHaveBeenCalledTimes(heard + 1);
});

it('counts the time unused before the app was left', async () => {
  const app = await open();
  await pass(40 * MINUTE);
  await app.move('background');
  await pass(21 * MINUTE);
  await app.move('active');
  expect(app.state()).toMatchObject(LOCKED);
});

it('tells the server at once of a touch after a quiet spell', async () => {
  const app = await open();
  await pass(59.5 * MINUTE);
  const before = app.reportActivity.mock.calls.length;
  app.touch();
  expect(app.reportActivity.mock.calls.slice(before)).toEqual([[0]]);
  await pass(MINUTE);
  expect(app.state().status).toBe('authenticated');
});

it('does not take a touch for use once 60 minutes have passed without a timer', async () => {
  const app = await open();
  const before = app.reportActivity.mock.calls.length;
  // The phone slept: the time of day moved on, the timers did not.
  jest.setSystemTime(Date.now() + 61 * MINUTE);
  app.touch();
  await pass(0);
  expect(app.state()).toMatchObject(LOCKED);
  expect(app.reportActivity).toHaveBeenCalledTimes(before);
});

it('does not count an interruption nobody answered', async () => {
  const app = await open();
  await pass(40 * MINUTE);
  await app.move('inactive');
  await app.move('active');
  await pass(20 * MINUTE);
  expect(app.state()).toMatchObject(LOCKED);
});

it('counts coming back as use', async () => {
  const app = await open();
  await pass(40 * MINUTE);
  await app.move('background');
  await pass(10 * MINUTE);
  await app.move('active');
  await pass(59 * MINUTE);
  expect(app.state().status).toBe('authenticated');
});

it('does not count a session that restored itself, and says how long it was unused', async () => {
  const app = await open({ offline: true });
  await pass(59.5 * MINUTE);
  await app.restore();
  expect(app.reportActivity.mock.calls).toEqual([[59.5 * 60]]);

  // Use right after it is told at once, not a minute later.
  await pass(10_000);
  app.touch();
  expect(app.reportActivity.mock.calls.slice(1)).toEqual([[0]]);
  await pass(MINUTE);
  expect(app.state().status).toBe('authenticated');
});

const refusedAsLocked = () =>
  new Response(JSON.stringify({ message: 'Session locked', code: 'session_locked' }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });

it('ends the session when a stream is refused for it', async () => {
  const app = await open();
  (streamingFetch as unknown as jest.Mock).mockResolvedValue(refusedAsLocked());
  await act(async () => {
    await expect(apiClient.openStream('ai/chat', {}, {})).rejects.toMatchObject({
      code: 'session_locked',
    });
    await jest.advanceTimersByTimeAsync(0);
  });
  expect(app.state()).toMatchObject(LOCKED);
});

it('ends the session when the server says it went unused, without a refresh', async () => {
  const app = await open();
  const refreshes = app.refresh.mock.calls.length;
  jest.spyOn(global, 'fetch').mockResolvedValue(refusedAsLocked());

  await act(async () => {
    await expect(apiClient.get('me/sessions')).rejects.toMatchObject({ code: 'session_locked' });
    await jest.advanceTimersByTimeAsync(0);
  });

  expect(app.state()).toMatchObject(LOCKED);
  expect(app.refresh).toHaveBeenCalledTimes(refreshes);
});
