import { render, screen, within } from '@testing-library/react';
import { Bell } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import { ContentHeader } from './ContentHeader';

/**
 * From md up the breadcrumb names the page, so the h1 is there for assistive
 * technology only. A phone has no navbar breadcrumb, so the same h1 is drawn
 * below md. One heading either way; the icon chip is never drawn.
 */
describe('ContentHeader — title on phones, breadcrumb from md up', () => {
  it('keeps one h1, drawn on a phone and screen-reader-only from md up, and no icon', () => {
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
    expect(headings[0]).toHaveClass('md:sr-only');
    expect(headings[0]).not.toHaveClass('sr-only');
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

    expect(screen.getByRole('heading', { level: 1, name: 'LAB-1042' })).toHaveClass('md:sr-only');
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
      'md:sr-only',
    );
  });

  it('renders only the breadcrumb and the h1 when there is nothing else', () => {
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
    expect(screen.getByRole('heading', { level: 1, name: 'Reports' })).toHaveClass('md:sr-only');
  });

  it('keeps the title visible when a band opts in (the dashboard greeting)', () => {
    render(<ContentHeader title="Good morning, Dr. Haddad" showTitle />);
    expect(screen.getByRole('heading', { level: 1, name: 'Good morning, Dr. Haddad' })).not.toHaveClass(
      'md:sr-only',
    );
  });
});
