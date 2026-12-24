import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { apiClient } from '@/api/client';
import { AppProviders, useAuth } from '@/app/providers';
import { RequireAuth } from '@/app/router/guards';
import { RootRedirect } from '@/app/router/RootRedirect';
import { routes } from '@/routes';
import { envelope, json, stubApi } from '@/test/api-stub';

import { authRoutes } from './routes';

/**
 * Opening the app while its session is locked (§6.4): the real adapter,
 * providers, guards and pages, on each address a reload can start from.
 */

// Before the imports: which adapters run is decided as the modules load.
vi.hoisted(() => {
  vi.stubEnv('VITE_ENABLE_MOCKS', 'false');
});

const LOAD = { timeout: 5_000 };
const session = {
  user: {
    id: 'dr-a',
    name: 'Dr. Synthetic',
    email: 'dr-a@medora.test',
    role: 'doctor',
    permissions: [],
  },
  accessToken: 'token-a',
  expiresIn: 900,
};

function Workspace() {
  const { lock } = useAuth();
  return (
    <button type="button" onClick={lock}>
      Lock now
    </button>
  );
}

function open(path: string) {
  const router = createMemoryRouter(
    [
      { path: routes.root, element: <RootRedirect /> },
      ...authRoutes,
      {
        element: <RequireAuth />,
        children: [{ path: `${routes.doctor.root}/*`, element: <Workspace /> }],
      },
    ],
    { initialEntries: [path] },
  );
  const view = render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  return { router, ...view };
}

beforeEach(() => {
  apiClient.setAccessToken(null);
});

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe('a page opened while its session is locked', { timeout: 15_000 }, () => {
  it.each([routes.lockScreen, `${routes.doctor.root}/patients/PT-1`])(
    'shows the lock screen on %s, and asks for nothing else until it is unlocked',
    async (address) => {
      const { requests } = stubApi({
        'POST /auth/refresh': () => envelope(session),
        'GET /me/profile': () => json({ message: 'none', code: 'not_found' }, 404),
        'POST /me/password/verify': () => new Response(null, { status: 204 }),
      });
      const user = userEvent.setup();
      const first = open(`${routes.doctor.root}/overview`);
      await user.click(await screen.findByRole('button', { name: 'Lock now' }, LOAD));
      await screen.findByRole('heading', { name: 'Session locked' }, LOAD);
      await waitFor(() => expect(requests.length).toBeGreaterThan(1));
      const atLock = requests.length;
      first.unmount();

      const { router } = open(address);

      await screen.findByRole('heading', { name: 'Session locked' }, LOAD);
      expect(router.state.location.pathname).toBe(routes.lockScreen);
      expect(screen.getByText('Dr. Synthetic')).toBeInTheDocument();
      expect(requests.slice(atLock).map(({ path }) => path)).toEqual(['/auth/refresh']);

      await user.type(screen.getByLabelText('Password', { selector: 'input' }), 'Medora123!');
      await user.click(screen.getByRole('button', { name: 'Unlock' }));
      expect(await screen.findByRole('button', { name: 'Lock now' }, LOAD)).toBeInTheDocument();
    },
  );
});
