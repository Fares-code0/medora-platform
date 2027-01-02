import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as Seam from '@/api/seam';
import { LocaleProvider } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
import { setPreference } from '@/services/preferences';
import { envelope, json, stubApi } from '@/test/api-stub';

import { TwoFactorDeadlineNotice } from './TwoFactorDeadlineNotice';

/** #404: the days a staff account has left, from `GET /me/2fa`. */

vi.mock('@/api/seam', async (importOriginal) => ({
  ...(await importOriginal<typeof Seam>()),
  selectService: <T,>({ http }: { http: T }) => http,
}));
vi.mock('@/app/providers', () => ({ useAuth: () => ({ user: { id: 'usr_1' } }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  setPreference('locale', 'en');
});

function renderWith(answer: () => unknown) {
  const api = stubApi({ 'GET /me/2fa': answer });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <LocaleProvider>
        <MemoryRouter>
          <TwoFactorDeadlineNotice href="/reception/settings/security" />
        </MemoryRouter>
      </LocaleProvider>
    </QueryClientProvider>,
  );
  return api;
}

const status = (enrolment?: unknown) => () =>
  envelope({ enabled: false, recoveryCodesRemaining: 0, ...(enrolment ? { enrolment } : {}) });

describe('TwoFactorDeadlineNotice', () => {
  it.each([
    [5, '5 days left to set up two-factor authentication'],
    [1, '1 day left to set up two-factor authentication'],
    [0, 'The time to set up two-factor authentication is over'],
  ])('says %i days, the date, and where to do it', async (daysRemaining, title) => {
    renderWith(status({ deadline: '2027-02-14T08:00:00.000Z', daysRemaining }));
    expect(await screen.findByText(title)).toBeInTheDocument();
    expect(screen.getByText(/2027.* you cannot sign in until it is set up/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Set it up now' })).toHaveAttribute(
      'href',
      '/reception/settings/security',
    );
  });

  it('says the same in Arabic once the time is over', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    renderWith(status({ deadline: '2027-02-14T08:00:00.000Z', daysRemaining: 0 }));
    expect(await screen.findByText('انتهت مهلة إعداد المصادقة الثنائية')).toBeInTheDocument();
  });

  it('can be put away', async () => {
    renderWith(status({ deadline: '2027-02-14T08:00:00.000Z', daysRemaining: 3 }));
    await screen.findByText(/3 days left/);
    await userEvent.click(screen.getByRole('button', { name: /dismiss|close/i }));
    expect(screen.queryByText(/3 days left/)).toBeNull();
  });

  it.each([
    ['no deadline', status()],
    ['an unreadable one', status({ deadline: 'soon', daysRemaining: '3' })],
    ['a failed read', () => json({ code: 'not_found' }, 404)],
  ])('shows nothing for %s', async (_what, answer) => {
    const api = renderWith(answer);
    await waitFor(() => expect(api.requests).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
