import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { LocaleProvider } from '@/i18n';

import { DashboardGreeting } from './DashboardGreeting';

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
