import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';

import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { ForbiddenPage } from './ErrorPages';

/** The 403 every staff role meets on another role's URL, in the user's language. */

afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
});

function renderForbidden() {
  return render(
    <LocaleProvider>
      <MemoryRouter>
        <ForbiddenPage />
      </MemoryRouter>
    </LocaleProvider>,
  );
}

describe('ForbiddenPage', () => {
  it('says what happened and what to do, in English', () => {
    renderForbidden();

    expect(
      screen.getByRole('heading', { level: 1, name: "You don't have access to this page" }),
    ).toBeInTheDocument();
    expect(screen.getByText(/contact your administrator/)).toBeInTheDocument();
  });

  it('is translated for an Arabic reader', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    renderForbidden();

    expect(
      screen.getByRole('heading', { level: 1, name: 'لا يمكنك الوصول إلى هذه الصفحة' }),
    ).toBeInTheDocument();
    expect(screen.queryByText("You don't have access to this page")).not.toBeInTheDocument();
  });
});
