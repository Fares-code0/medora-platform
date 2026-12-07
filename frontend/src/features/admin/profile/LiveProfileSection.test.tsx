import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveProfileSection } from './LiveProfileSection';

/** My Profile live: the caller's own account from `GET /me/profile`, read-only. */

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function document(accountOverrides: Record<string, unknown> = {}) {
  return {
    account: {
      id: 'usr_1',
      firstName: 'Marcus',
      lastName: 'Reed',
      displayName: 'Marcus Reed',
      email: 'admin@medora.health',
      phone: '+962790000000',
      emailVerified: true,
      twoFactorEnabled: false,
      avatarUrl: null,
      ...accountOverrides,
    },
    patient: null,
    doctor: null,
  };
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveProfileSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe('LiveProfileSection', () => {
  it('shows the account from the server and links to My Preferences', async () => {
    stubApi({ 'GET /me/profile': () => envelope(document()) });
    renderSection();

    expect(await screen.findByText('Marcus Reed', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('admin@medora.health')).toBeInTheDocument();
    expect(screen.getByText('+962790000000')).toBeInTheDocument();
    expect(screen.getByText('Verified')).toBeInTheDocument();
    expect(screen.getByText('Off')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /My Preferences/ })).toHaveAttribute(
      'href',
      '/admin/preferences/account',
    );
    expect(screen.getByText(/not stored by the server yet/)).toBeInTheDocument();
    // Read-only: nothing to edit or save here.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /save/i })).not.toBeInTheDocument();
  });

  it('marks an unverified email, a missing phone and an enabled second factor', async () => {
    stubApi({
      'GET /me/profile': () =>
        envelope(document({ emailVerified: false, phone: '', twoFactorEnabled: true })),
    });
    renderSection();
    expect(await screen.findByText('Not verified', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Not set')).toBeInTheDocument();
    expect(screen.getByText('On')).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /me/profile': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope(document());
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Marcus Reed', {}, LOAD)).toBeInTheDocument();
  });

  it('treats a document without an account as a malformed response, not an empty profile', async () => {
    stubApi({ 'GET /me/profile': () => envelope({ patient: null, doctor: null }) });
    renderSection();
    expect(await screen.findByRole('button', { name: /retry/i }, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('Your account')).not.toBeInTheDocument();
  });
});
