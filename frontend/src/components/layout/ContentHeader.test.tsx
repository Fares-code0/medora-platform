import { render, screen, within } from '@testing-library/react';
import { Bell } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { ContentHeader } from './ContentHeader';

/**
 * The breadcrumb names the page, so the large title and its icon chip below
 * it are not drawn: the title stays as the page's one h1 for assistive
 * technology only. The breadcrumb, the actions and an opted-in caption stay.
 */
describe('ContentHeader — breadcrumb only, no visible page title', () => {
  it('keeps one h1 for screen readers but draws neither the title nor the icon', () => {
    const { container } = render(
      <ContentHeader
        title="Notifications"
        caption="Clinical alerts, reminders and team updates."
        icon={Bell}
      />,
    );

    const headings = screen.getAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Notifications');
    expect(headings[0]).toHaveClass('sr-only');
    expect(container.querySelector('svg')).toBeNull();
    expect(screen.queryByTestId('content-header-icon')).toBeNull();
    expect(screen.queryByText('Clinical alerts, reminders and team updates.')).toBeNull();
  });

  it('shows the caption when the page says it is information', () => {
    render(
      <ContentHeader
        title="LAB-1042"
        caption="Lipid panel · Chemistry · Nov 2, 2026 · Amina Haddad"
        showCaption
      />,
    );

    expect(screen.getByRole('heading', { level: 1, name: 'LAB-1042' })).toHaveClass('sr-only');
    expect(
      screen.getByText('Lipid panel · Chemistry · Nov 2, 2026 · Amina Haddad'),
    ).toBeInTheDocument();
  });

  it('keeps the breadcrumb above and the actions in their row', () => {
    const { container } = render(
      <ContentHeader
        title="Appointments"
        breadcrumb={<nav aria-label="Breadcrumb">Overview / Appointments</nav>}
        actions={<button type="button">New appointment</button>}
      />,
    );

    const header = container.querySelector('header')!;
    const breadcrumb = within(header).getByRole('navigation', { name: 'Breadcrumb' });
    expect(breadcrumb).toBeVisible();
    expect(breadcrumb).toHaveTextContent('Overview / Appointments');
    const action = within(header).getByRole('button', { name: 'New appointment' });
    expect(action.parentElement!.parentElement!).toHaveClass('flex-wrap');
    expect(within(header).getByRole('heading', { level: 1, name: 'Appointments' })).toHaveClass(
      'sr-only',
    );
  });

  it('renders only the breadcrumb and the hidden h1 when there is nothing else', () => {
    const { container } = render(
      <ContentHeader
        title="Reports"
        breadcrumb={<nav aria-label="Breadcrumb">Overview / Reports</nav>}
        actions={false}
      />,
    );
    const header = container.querySelector('header')!;
    expect(header.children).toHaveLength(2);
    expect(container.querySelectorAll('button')).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toHaveClass('sr-only');
  });

  it('keeps the title visible when a band opts in (the dashboard greeting)', () => {
    render(<ContentHeader title="Good morning, Dr. Haddad" showTitle />);
    expect(screen.getByRole('heading', { level: 1, name: 'Good morning, Dr. Haddad' })).not.toHaveClass(
      'sr-only',
    );
  });
});
