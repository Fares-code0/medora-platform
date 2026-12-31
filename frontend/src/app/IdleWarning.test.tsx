import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { LocaleProvider } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
import { setPreference } from '@/services/preferences';

import { IdleWarning } from './IdleWarning';

const auth = { lockingSoon: false };
vi.mock('@/app/providers', () => ({ useAuth: () => auth }));

afterEach(() => {
  auth.lockingSoon = false;
  setPreference('locale', 'en');
});

const show = () =>
  render(
    <LocaleProvider>
      <IdleWarning />
    </LocaleProvider>,
  );

describe('IdleWarning', () => {
  it('shows nothing while the session is in use', () => {
    show();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('says that the session is about to lock, and how to keep it', () => {
    auth.lockingSoon = true;
    show();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /This session is about to lock.*Press a key or click to keep working/,
    );
  });

  it('says it in Arabic', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    auth.lockingSoon = true;
    show();
    expect(await screen.findByText('ستُقفل هذه الجلسة بعد قليل')).toBeInTheDocument();
  });
});
