import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { PhiAccessProvider } from '../phi';

import { PatientProfilePage } from './PatientProfilePage';

/**
 * The Platform Admin patient profile offers no account linking (#125).
 *
 * The link API is hospital-tier (`@HospitalScope`) and answers a Platform
 * Admin 404 (ADR-048, OD-07): a panel here could never succeed against the
 * server, so it is not offered even to an account holding
 * `patients.manageAccounts`. Linking lives in the Hospital Admin workspace.
 */

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Marcus Reed', email: 'admin@medora.health' } }),
  useCan: () => () => true,
  useToast: () => ({ toast: () => undefined }),
}));

beforeEach(() => {
  window.localStorage.clear();
});

function renderProfile() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/admin/patients/PT-1001']}>
        <PhiAccessProvider>
          <Routes>
            <Route path="/admin/patients/:patientId" element={<PatientProfilePage />} />
          </Routes>
        </PhiAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('Platform Admin patient profile', () => {
  it('offers no account linking, even with patients.manageAccounts', async () => {
    renderProfile();

    // The profile itself rendered (a real record from the demo store, not an
    // empty or not-connected state), with its profile tab selected.
    expect(await screen.findByRole('tablist', { name: 'Patient account' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { selected: true })).toBeInTheDocument();
    expect(screen.queryByText(/not connected/i)).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Patient app account' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Link app account' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Unlink app account' })).toBeNull();
  });
});
