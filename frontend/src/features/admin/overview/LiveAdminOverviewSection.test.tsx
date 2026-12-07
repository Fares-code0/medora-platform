import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { LiveAdminOverviewSection } from './LiveAdminOverviewSection';

/**
 * The live Overview counts the work waiting on the administrator from three
 * live documents, and says what it leaves out. The documents are stubbed at
 * their query hooks; their own HTTP adapters are tested with their sections.
 */

type Query = {
  data: unknown;
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};
const refetch = vi.fn(() => Promise.resolve());
const base = (data: unknown): Query => ({ data, isLoading: false, isError: false, error: null, refetch });
let doctors: Query;
let oversight: Query;
let communications: Query;

vi.mock('../doctors/api/useDoctorsQueries', () => ({ useDoctorsDocument: () => doctors }));
vi.mock('../appointments/api/useOversightQueries', () => ({
  useOversightDocument: () => oversight,
}));
vi.mock('@tanstack/react-query', () => ({ useQuery: () => communications }));

beforeEach(() => {
  refetch.mockClear();
  doctors = base({ doctors: [] });
  oversight = base({ appointments: [], doctors: [] });
  communications = base({ items: [], totalItems: 1 });
});

function renderSection() {
  return render(
    <MemoryRouter>
      <LiveAdminOverviewSection />
    </MemoryRouter>,
  );
}

describe('LiveAdminOverviewSection', () => {
  it('lists the countable rows as links and omits the patient-roster row', () => {
    renderSection();
    expect(screen.getByRole('heading', { level: 1, name: 'Overview' })).toBeInTheDocument();
    const flags = screen.getByRole('link', { name: /Open safety flags in conversations/ });
    expect(flags).toHaveTextContent('1');
    expect(flags).toHaveAttribute('href', '/admin/communications?tab=flags&status=open');
    expect(screen.getByRole('link', { name: /Doctor verifications pending/ })).toBeInTheDocument();
    expect(screen.queryByText(/Accounts with open issues/)).not.toBeInTheDocument();
  });

  it('says hospital figures and patient issues are not shown, rather than drawing zeros', () => {
    renderSection();
    expect(screen.getByText('Not shown at platform level')).toBeInTheDocument();
    expect(screen.getByText(/the database hides them from platform scope/)).toBeInTheDocument();
    expect(screen.getByText(/the platform has no patient roster/)).toBeInTheDocument();
  });

  it('shows a skeleton, not zero counts, while a document loads', () => {
    oversight = { ...base(undefined), isLoading: true };
    renderSection();
    expect(screen.queryByRole('link', { name: /Doctor verifications pending/ })).not.toBeInTheDocument();
  });

  it('shows the error with Retry that re-reads every document', async () => {
    doctors = { ...base(undefined), isError: true, error: new Error('boom') };
    renderSection();
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(refetch).toHaveBeenCalledTimes(3);
  });
});
