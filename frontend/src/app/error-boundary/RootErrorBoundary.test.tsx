import { render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCatalogue, setFormatLocale } from '@/i18n';

import { RootErrorBoundary } from './RootErrorBoundary';

/**
 * The last screen there is: it sits above every provider, so it must speak the
 * active language without `LocaleProvider`, and must never itself throw.
 */

function Crash(): never {
  throw new Error('boom');
}

const renderCrash = () =>
  render(
    <RootErrorBoundary>
      <Crash />
    </RootErrorBoundary>,
  );

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  setFormatLocale('en');
});

describe('RootErrorBoundary', () => {
  it('says what happened in English, with no provider above it', () => {
    renderCrash();

    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
    expect(
      screen.getByText(
        'An unexpected error occurred. Your data is safe. Reload the page to continue.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload Medora' })).toBeInTheDocument();
  });

  it('answers in English when Arabic is active but its catalogue never loaded', () => {
    setFormatLocale('ar');
    renderCrash();

    expect(screen.getByRole('heading', { name: 'Something went wrong' })).toBeInTheDocument();
  });

  it('is in Arabic for an Arabic reader', async () => {
    await loadCatalogue('ar');
    setFormatLocale('ar');
    renderCrash();

    expect(screen.getByRole('heading', { name: 'حدث خطأ ما' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'إعادة تحميل Medora' })).toBeInTheDocument();
    expect(screen.queryByText('Something went wrong')).not.toBeInTheDocument();
  });
});
