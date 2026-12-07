import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { routes } from '@/routes';

import { RequireAdminScope, type AdminTier } from './RequireAdminScope';

/**
 * The administrator scope guard (#120). Each tier renders only for its own
 * scope; the other tier's scope is sent to its home; no scope, a failed read
 * and a pending read render neither workspace and never redirect in a loop.
 */

const { state, logout } = vi.hoisted(() => {
  const state: { current: AdminScopeState } = { current: { status: 'loading' } };
  return { state, logout: vi.fn() };
});

vi.mock('@/hooks/useAdminScope', () => ({ useAdminScope: () => state.current }));
vi.mock('@/app/providers', () => ({ useAuth: () => ({ logout }) }));

afterEach(() => {
  state.current = { status: 'loading' };
  logout.mockReset();
});

const HOSPITAL: AdminScopeState = {
  status: 'ready',
  scope: { type: 'hospital', hospital: { id: 'h1', name: 'Al Noor' } },
};
const PLATFORM: AdminScopeState = { status: 'ready', scope: { type: 'platform' } };

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<RequireAdminScope tier="platform" />}>
          <Route path="/admin/*" element={<h1>Platform workspace</h1>} />
        </Route>
        <Route element={<RequireAdminScope tier="hospital" />}>
          <Route path="/hospital-admin/*" element={<h1>Hospital workspace</h1>} />
        </Route>
      </Routes>
      <Where />
    </MemoryRouter>,
  );
}

describe('RequireAdminScope', () => {
  it.each<[AdminTier, string, AdminScopeState, string]>([
    ['platform', '/admin/users', PLATFORM, 'Platform workspace'],
    ['hospital', '/hospital-admin/clinics', HOSPITAL, 'Hospital workspace'],
  ])('lets the %s tier into its own workspace', (_tier, path, scope, heading) => {
    state.current = scope;
    renderAt(path);
    expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(path);
  });

  it('sends a Hospital Admin who opens a platform URL to the hospital workspace', () => {
    state.current = HOSPITAL;
    renderAt('/admin/roles');
    expect(screen.getByRole('heading', { name: 'Hospital workspace' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(routes.hospitalAdmin.root);
    expect(screen.queryByText('Platform workspace')).not.toBeInTheDocument();
  });

  it('sends a Platform Admin who opens a hospital URL to the platform workspace', () => {
    state.current = PLATFORM;
    renderAt('/hospital-admin/departments');
    expect(screen.getByRole('heading', { name: 'Platform workspace' })).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent(routes.admin.root);
  });

  it.each(['/admin', '/hospital-admin'])(
    'renders neither workspace for an administrator with no scope (%s), without redirecting',
    async (path) => {
      state.current = { status: 'ready', scope: null };
      renderAt(path);
      expect(
        screen.getByRole('heading', { name: 'No administrator access is assigned' }),
      ).toBeInTheDocument();
      expect(screen.queryByText(/workspace$/)).not.toBeInTheDocument();
      expect(screen.getByTestId('where')).toHaveTextContent(path);
      await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));
      expect(logout).toHaveBeenCalledOnce();
    },
  );

  it('renders neither workspace while the scope is read', () => {
    renderAt('/admin');
    expect(screen.queryByRole('heading')).not.toBeInTheDocument();
  });

  it('explains a failed read and offers a retry, never a guessed tier', async () => {
    const retry = vi.fn();
    state.current = { status: 'error', retry };
    renderAt('/admin');
    expect(
      screen.getByRole('heading', { name: 'Your administrator access could not be checked' }),
    ).toBeInTheDocument();
    expect(screen.queryByText('Platform workspace')).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(retry).toHaveBeenCalledOnce();
  });
});
