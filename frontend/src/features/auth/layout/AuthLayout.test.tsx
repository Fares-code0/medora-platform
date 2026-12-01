import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { ThemeProvider } from '@/app/providers/ThemeProvider';
import { LocaleProvider } from '@/i18n';

import { AuthCard } from '../components/AuthCard';

import { AuthLayout } from './AuthLayout';

/**
 * The sign-in shell is one centered column on the medical gradient ground
 * (`auth-ground` + the decorative `AuthBackdrop`) at every width. It replaced a two-column split whose fixed-dark brand panel
 * (an `<aside>` with a line illustration) ignored the theme and competed with
 * the form.
 */
function renderShell() {
  // A data router: the layout names the tab from the matched route's handle
  // (`useMatches`), which only a data router provides.
  const router = createMemoryRouter(
    [
      {
        element: <AuthLayout />,
        children: [
          {
            path: '/login',
            element: (
              <AuthCard surface="card" title="Sign in to Medora">
                <p>form</p>
              </AuthCard>
            ),
          },
        ],
      },
    ],
    { initialEntries: ['/login'] },
  );
  return render(
    <ThemeProvider>
      <LocaleProvider>
        <RouterProvider router={router} />
      </LocaleProvider>
    </ThemeProvider>,
  );
}

describe('AuthLayout', () => {
  it('has no brand panel or illustration beside the form', () => {
    const { container } = renderShell();
    expect(container.querySelector('aside')).toBeNull();
    expect(container.querySelector('.auth-brand')).toBeNull();
    expect(screen.queryByRole('complementary')).not.toBeInTheDocument();
  });

  it('lays the page on the medical gradient ground, not a flat colour, and centers the content', () => {
    const { container } = renderShell();
    const shell = container.querySelector('[data-auth-shell]');
    expect(shell).toHaveClass('auth-ground');
    expect(shell).not.toHaveClass('bg-background');
    expect(shell?.className).not.toMatch(/grid-cols-2/);
    expect(screen.getByRole('main')).toHaveClass('items-center', 'justify-center');
  });

  it('shows the wordmark above the card at every width, not only below lg', () => {
    renderShell();
    const heading = screen.getByRole('heading', { level: 1, name: 'Sign in to Medora' });
    const column = heading.closest('.max-w-md');
    const logoRow = column?.firstElementChild;
    expect(logoRow?.querySelector('svg, img')).not.toBeNull();
    expect(logoRow?.className).not.toMatch(/\blg:hidden\b/);
  });

  it('draws the backdrop pattern as decoration only, beneath the content', () => {
    const { container } = renderShell();
    const backdrop = container.querySelector('[data-auth-backdrop]');
    expect(backdrop).not.toBeNull();
    expect(backdrop).toHaveAttribute('aria-hidden', 'true');
    expect(backdrop).toHaveAttribute('focusable', 'false');
    expect(backdrop?.querySelector('a, button, input, [tabindex]')).toBeNull();
    // Header and main stack above it.
    expect(screen.getByRole('banner')).toHaveClass('relative', 'z-[1]');
    expect(screen.getByRole('main')).toHaveClass('relative', 'z-[1]');
  });

  it('keeps the theme and language controls in its header', () => {
    renderShell();
    expect(screen.getByRole('radiogroup', { name: 'Theme' })).toBeInTheDocument();
    expect(screen.getByRole('banner')).toContainElement(
      screen.getByRole('radiogroup', { name: 'Theme' }),
    );
  });
});
