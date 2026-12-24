import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '@/api/client';
import { AppProviders, useAuth } from '@/app/providers';
import { RequireAuth, RequireRole } from '@/app/router/guards';
import { RootRedirect } from '@/app/router/RootRedirect';
import { routes } from '@/routes';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';

import { authRoutes } from './routes';

/**
 * #128: an account whose role has no web workspace (a nurse, or a custom role
 * an administrator created) is refused the same way on every path in: named,
 * left with no session on the server, and never sent round in a loop. Real
 * adapter, provider, guards and pages; only `fetch` is faked.
 */

vi.mock('@/features/auth/service', async () => ({
  authService: (await import('@/api/endpoints/auth')).httpAuthService,
}));

const LOAD = { timeout: 5_000 };
const REFUSED = /has no workspace in the Medora web app yet/;

const session = (role: string) => ({
  user: { id: 'u-1', name: 'Rami Saad', email: 'rami@medora.test', role, permissions: [] },
  accessToken: `token-${role}`,
  expiresIn: 900,
});
const refreshRefused = () => json({ message: 'No session', code: 'unauthorized' }, 401);
const noContent = () => new Response(null, { status: 204 });

const count = (requests: readonly StubbedRequest[], path: string) =>
  requests.filter((request) => request.path === path).length;

function Workspace() {
  const { user } = useAuth();
  return <p>Workspace of {user?.name}</p>;
}

function open(path: string) {
  const router = createMemoryRouter(
    [
      { path: routes.root, element: <RootRedirect /> },
      ...authRoutes,
      {
        element: <RequireAuth />,
        children: [
          {
            element: <RequireRole role="reception" />,
            children: [{ path: `${routes.reception.root}/*`, element: <Workspace /> }],
          },
        ],
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return router;
}

async function signIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Email address', {}, LOAD), 'rami@medora.test');
  await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'Medora123!');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
}

beforeEach(() => {
  apiClient.setAccessToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe.each(['nurse', 'senior_receptionist'])('a %s account', { timeout: 15_000 }, (role) => {
  it('is refused at sign-in, by name, and its server session is closed', async () => {
    const { requests } = stubApi({
      'POST /auth/refresh': refreshRefused,
      'POST /auth/login': () => envelope(session(role)),
      'POST /auth/logout': noContent,
    });
    const router = open(routes.login);
    await signIn(userEvent.setup());

    expect(await screen.findByText(REFUSED, {}, LOAD)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(routes.login);
    expect(count(requests, '/auth/logout')).toBe(1);
  });

  it.each([
    ['the six digits', '/auth/otp/verify'],
    ['a recovery code', '/auth/otp/recovery'],
  ])('is refused by name after %s, with no code left to retype', async (step, path) => {
    const { requests } = stubApi({
      'POST /auth/refresh': refreshRefused,
      'POST /auth/login': () => envelope({ requiresOtp: true, otpToken: 'handle-1' }),
      [`POST ${path}`]: () => envelope(session(role)),
      'POST /auth/logout': noContent,
    });
    const user = userEvent.setup();
    const router = open(routes.login);
    await signIn(user);
    await screen.findByRole('heading', { name: 'Two-factor verification' }, LOAD);
    if (step === 'a recovery code') {
      await user.click(screen.getByRole('button', { name: 'Use a recovery code instead' }));
      await user.type(screen.getByLabelText('Recovery code'), '0a1b2-c3d4e');
      await user.click(screen.getByRole('button', { name: 'Verify recovery code' }));
    } else {
      await user.click(screen.getAllByRole('textbox')[0] as HTMLElement);
      await user.keyboard('123456');
    }

    expect(await screen.findByText(REFUSED, {}, LOAD)).toBeInTheDocument();
    expect(count(requests, '/auth/logout')).toBe(1);
    // The challenge is spent: a code field here could only answer "wrong code".
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Back to sign in' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(routes.login));
  });

  it('lands a direct link on sign-in once, and signs the restored session out', async () => {
    const { requests } = stubApi({
      'POST /auth/refresh': () => envelope(session(role)),
      'POST /auth/logout': noContent,
    });
    const router = open(routes.reception.patients);

    await screen.findByLabelText('Email address', {}, LOAD);
    expect(router.state.location.pathname).toBe(routes.login);
    expect(screen.queryByText(/Workspace of/)).not.toBeInTheDocument();
    expect(count(requests, '/auth/logout')).toBe(1);
    // Settled: not asking again, not moving again.
    await act(() => new Promise((resolve) => setTimeout(resolve, 200)));
    expect(count(requests, '/auth/refresh')).toBe(1);
    expect(router.state.location.pathname).toBe(routes.login);
  });

  it('is signed out of the workspace it was in when its role becomes this one', async () => {
    let current = 'reception';
    const { requests } = stubApi({
      'POST /auth/refresh': () => envelope(session(current)),
      'POST /auth/logout': noContent,
      'GET /patients': () => json({ message: 'Expired', code: 'unauthorized' }, 401),
    });
    const router = open(routes.reception.patients);
    await screen.findByText('Workspace of Rami Saad', {}, LOAD);

    current = role;
    // Not awaited: its session ends, so nobody is left to answer (`ApiClient`).
    act(() => void apiClient.get('/patients').catch(() => undefined));

    await screen.findByLabelText('Email address', {}, LOAD);
    expect(screen.queryByText(/Workspace of/)).not.toBeInTheDocument();
    expect(screen.getByText(/Your session has ended/)).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(routes.login);
    expect(count(requests, '/auth/logout')).toBe(1);
  });
});
