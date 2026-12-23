import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { ActiveSession, SettingsDocument } from '../model/types';
import { settingsService } from '../service';

import { SecuritySection } from './SecuritySection';

/** A revoke that fails is said to have failed (#37): the session may still be live. */

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/app/providers', () => ({
  useAuth: () => ({
    user: { id: 'u-1', name: 'Synthetic Doctor', email: 'd@example.test', role: 'doctor' },
    logout: vi.fn(),
  }),
  useToast: () => ({ toast }),
}));

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  toast.mockReset();
  window.localStorage.clear();
});

async function renderSection() {
  const document: SettingsDocument = await settingsService.fetchSettings('u-1');
  const other: ActiveSession | undefined = document.security.activeSessions.find((s) => !s.current);
  if (other === undefined) throw new Error('the demo document has no other session');
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SecuritySection document={document} />
    </QueryClientProvider>,
  );
  return other;
}

const refused = Object.assign(new Error('API error: server'), { kind: 'server', ref: 'E-1' });

describe('SecuritySection when the server refuses', () => {
  it('says so for one session, and sends one request while it is pending', async () => {
    const other = await renderSection();
    let refuse: (error: Error) => void = () => undefined;
    const revoke = vi
      .spyOn(settingsService, 'revokeSession')
      .mockImplementation(() => new Promise((_resolve, reject) => (refuse = reject)));

    const button = screen.getAllByRole('button', { name: 'Revoke' })[0]!;
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('aria-busy', 'true'));
    await userEvent.click(button);
    expect(revoke).toHaveBeenCalledTimes(1);
    expect(revoke).toHaveBeenCalledWith('u-1', other.id);
    expect(toast).not.toHaveBeenCalled();

    refuse(refused);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not confirm that the session was revoked',
        description: 'It may still have access. Please try again.',
      }),
    );
  });

  it('says so for all other sessions', async () => {
    vi.spyOn(settingsService, 'revokeOtherSessions').mockRejectedValue(refused);
    await renderSection();
    await userEvent.click(screen.getByRole('button', { name: 'Sign out others' }));
    const dialog = await screen.findByRole('alertdialog', { name: /all other sessions/i });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Sign out others' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({
          variant: 'error',
          title: 'Could not confirm that the other sessions were signed out',
        }),
      ),
    );
  });
});
