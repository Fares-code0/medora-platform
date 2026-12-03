import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';

import { DashboardGreeting } from './DashboardGreeting';

afterEach(() => {
  window.localStorage.clear();
  setFormatLocale('en');
});

/**
 * The greeting is the dashboard's heading on the page ground, not a band of
 * its own. It used to be a tinted card (`bg-primary-subtle`, a border and a
 * radius) that read as detached from the widgets below it.
 */
describe('DashboardGreeting', () => {
  const renderGreeting = () =>
    render(
      <LocaleProvider>
        <DashboardGreeting name="Dr. Amelia Chen" summary="5 appointments today" />
      </LocaleProvider>,
    );

  it('keeps the greeting, the date and the workload summary', () => {
    renderGreeting();
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(/Dr\. Amelia Chen/);
    expect(screen.getByText(/5 appointments today/)).toBeInTheDocument();
  });

  /*
   * The signed-in name travels first-strong isolated (FSI … PDI): an Arabic
   * name inside the English greeting keeps its own order, and a Latin name
   * ending in "Jr." or a digit does not pull the Arabic comma into itself.
   * Exactly once — the caller passes the raw name.
   */
  it('isolates an Arabic name inside the English greeting', () => {
    render(
      <LocaleProvider>
        <DashboardGreeting name="د. فاطمة الزهراء" />
      </LocaleProvider>,
    );
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toMatch(/^Good (morning|afternoon|evening), ⁨د\. فاطمة الزهراء⁩$/);
  });

  it('isolates a Latin name inside the Arabic greeting', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    render(
      <LocaleProvider>
        <DashboardGreeting name="Dr. Amelia Chen Jr." />
      </LocaleProvider>,
    );
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent).toMatch(
      /^(صباح الخير|نهارك سعيد|مساء الخير)، ⁨Dr\. Amelia Chen Jr\.⁩$/,
    );
    // Once, not twice: one FSI and one PDI.
    expect(heading.textContent?.match(/⁨/g)).toHaveLength(1);
    expect(heading.textContent?.match(/⁩/g)).toHaveLength(1);
  });

  it('draws no tinted band, border or card behind itself', () => {
    const { container } = renderGreeting();
    const root = container.querySelector<HTMLElement>('[data-dashboard-greeting]');
    expect(root).not.toBeNull();
    // The band was the greeting's own wrapper; check the containers it owns
    // (its root and the header inside it), not every descendant, so an action
    // button or an icon chip a caller adds cannot trip this.
    const header = root?.querySelector('header') ?? null;
    expect(header).not.toBeNull();
    for (const node of [root, header]) {
      const classes = node?.getAttribute('class') ?? '';
      expect(classes).not.toMatch(/\bbg-(primary|surface|primary-subtle)\b/);
      expect(classes).not.toMatch(/(^|\s)border(\s|$)/);
      expect(classes).not.toMatch(/\brounded-surface\b/);
    }
  });
});
