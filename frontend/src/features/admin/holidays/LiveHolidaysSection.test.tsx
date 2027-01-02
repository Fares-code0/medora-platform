import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveHolidaysSection } from './LiveHolidaysSection';

/**
 * Holidays live (API section 18, M23.3): loading, empty, error with retry, the
 * 403 wording, create and delete against the server, and the server's own
 * refusals reported without a fake success. There is no Edit: no PATCH exists.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'h1',
    name: 'Founders Day',
    date: '2026-12-25',
    kind: 'public',
    recurring: false,
    ...overrides,
  };
}

function renderSection(scope: 'platform' | 'hospital' = 'hospital') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveHolidaysSection
          {...(scope === 'hospital' ? { scope, ownHospitalId: 'h1' } : { scope })}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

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
  vi.unstubAllGlobals();
  toast.mockReset();
});

async function fillAndAdd(name: string, date: string) {
  await userEvent.click(screen.getByRole('button', { name: 'Add holiday' }));
  const drawer = await screen.findByRole('dialog', { name: 'Add holiday' });
  await userEvent.type(within(drawer).getByLabelText(/Name/), name);
  if (date !== '') await userEvent.type(within(drawer).getByLabelText(/Date/), date);
  await userEvent.click(within(drawer).getByRole('button', { name: 'Add holiday' }));
  return drawer;
}

describe('LiveHolidaysSection', () => {
  it('lists the server rows and offers no Edit', async () => {
    stubApi({ 'GET /administration/holidays': () => envelope([row()]) });
    renderSection();
    expect(await screen.findByText('Founders Day', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Edit/ })).not.toBeInTheDocument();
  });

  it('filters client-side over the fetched list', async () => {
    const api = stubApi({
      'GET /administration/holidays': () =>
        envelope([row(), row({ id: 'h2', name: 'Deep clean', kind: 'clinic' })]),
    });
    renderSection();
    await screen.findByText('Founders Day', {}, LOAD);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search holidays' }), 'deep');
    expect(screen.queryByText('Founders Day')).not.toBeInTheDocument();
    expect(screen.getByText('Deep clean')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search holidays' }), 'zzz');
    expect(await screen.findByText('No holidays match these filters.')).toBeInTheDocument();
    expect(api.requests.filter((request) => request.method === 'GET')).toHaveLength(1);
  });

  it('says so when nothing has been added', async () => {
    stubApi({ 'GET /administration/holidays': () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No holidays have been added yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/holidays': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Founders Day', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ 'GET /administration/holidays': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('creates a holiday with the server contract and closes on success', async () => {
    const api = stubApi({
      'GET /administration/holidays': () => envelope([]),
      'POST /administration/holidays': () =>
        envelope(row({ id: 'n1', name: 'Deep clean', date: '2026-03-04', kind: 'clinic' })),
    });
    renderSection();
    await screen.findByText('No holidays have been added yet.', {}, LOAD);

    await fillAndAdd('Deep clean', '2026-03-04');

    expect(await screen.findByText('Deep clean', {}, LOAD)).toBeInTheDocument();
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'Deep clean',
      date: '2026-03-04',
      kind: 'clinic',
      recurring: false,
    });
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Holiday added' });
  });

  it('reads the list again when a holiday is added after the list failed to load', async () => {
    let stored = false;
    stubApi({
      'GET /administration/holidays': () =>
        stored
          ? envelope([row(), row({ id: 'n1', name: 'Deep clean', date: '2026-03-04' })])
          : json({ code: 'server_error' }, 500),
      'POST /administration/holidays': () => {
        stored = true;
        return envelope(row({ id: 'n1', name: 'Deep clean', date: '2026-03-04' }));
      },
    });
    renderSection();
    await screen.findByRole('button', { name: /retry/i }, LOAD);

    await fillAndAdd('Deep clean', '2026-03-04');

    // The rows nobody could read are there too, not only the new one.
    expect(await screen.findByText('Deep clean', {}, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('Founders Day', {}, LOAD)).toBeInTheDocument();
  });

  it('validates locally before sending', async () => {
    const api = stubApi({ 'GET /administration/holidays': () => envelope([]) });
    renderSection();
    await screen.findByText('No holidays have been added yet.', {}, LOAD);

    const drawer = await fillAndAdd('   ', '');

    expect(await within(drawer).findByText('Name the closure.')).toBeInTheDocument();
    expect(within(drawer).getByText('Pick a valid date.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('keeps the draft open and reports the server detail on a 409, then refetches', async () => {
    const api = stubApi({
      'GET /administration/holidays': () => envelope([]),
      'POST /administration/holidays': () =>
        json({ code: 'conflict', detail: 'A holiday named "X" already exists on that date' }, 409),
    });
    renderSection();
    await screen.findByText('No holidays have been added yet.', {}, LOAD);

    const drawer = await fillAndAdd('X', '2026-03-04');

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the holiday',
        description: 'A holiday named "X" already exists on that date.',
      }),
    );
    expect(screen.getByRole('dialog', { name: 'Add holiday' })).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/Name/)).toHaveValue('X');
    await waitFor(() =>
      expect(api.requests.filter((request) => request.method === 'GET').length).toBeGreaterThan(1),
    );
  });

  it('reports a 403 on a write in the permission wording', async () => {
    stubApi({
      'GET /administration/holidays': () => envelope([]),
      'POST /administration/holidays': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    await screen.findByText('No holidays have been added yet.', {}, LOAD);
    await fillAndAdd('X', '2026-03-04');
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not save the holiday',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );
  });

  it('confirms before deleting, then removes the row on the server 204', async () => {
    const api = stubApi({
      'GET /administration/holidays': () => envelope([row()]),
      'DELETE /administration/holidays/h1': () => new Response(null, { status: 204 }),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Delete Founders Day' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete holiday' }));

    await waitFor(() => expect(screen.queryByText('Founders Day')).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Holiday removed' });
  });

  it('keeps the row and reports a refused delete', async () => {
    stubApi({
      'GET /administration/holidays': () => envelope([row()]),
      'DELETE /administration/holidays/h1': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Founders Day' }, LOAD));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete holiday' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not remove the holiday',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );
    expect(await screen.findByText('Founders Day')).toBeInTheDocument();
  });
});

describe('LiveHolidaysSection in the hospital scope', () => {
  // The same labels the platform tier must not show, so that test cannot pass on a typo.
  it('offers every write control', async () => {
    stubApi({ 'GET /administration/holidays': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Founders Day', {}, LOAD);
    expect(screen.getByRole('button', { name: 'Add holiday' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Founders Day' })).toBeInTheDocument();
  });

  it('sends no hospital of its own and offers no hospital filter', async () => {
    const api = stubApi({ 'GET /administration/holidays': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Founders Day', {}, LOAD);
    const reads = api.requests.filter((request) => request.path === '/administration/holidays');
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) {
      expect(request.query.has('hospitalId')).toBe(false);
    }
    expect(api.requests.some((request) => request.path === '/hospitals')).toBe(false);
  });
});

/**
 * #382 (D-02): a Platform Admin reads every hospital's rows and may filter by
 * `?hospitalId=`, but every write answers 403. No write control is offered.
 */
describe('LiveHolidaysSection on the platform tier', () => {
  const NILE = {
    id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0001',
    publicId: 'hsp_nile',
    name: 'Nile General',
    legalName: null,
    status: 'ACTIVE',
    timezone: 'Africa/Cairo',
    phone: null,
    email: null,
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
  };

  it('is read-only: no write control, and says why', async () => {
    stubApi({ 'GET /administration/holidays': () => envelope([row()]) });
    renderSection('platform');
    await screen.findByText('Founders Day', {}, LOAD);
    expect(screen.getByText(/Holidays belong to a hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add holiday' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Founders Day' })).not.toBeInTheDocument();
  });

  it('narrows the list to one hospital with ?hospitalId=', async () => {
    const api = stubApi({
      'GET /administration/holidays': () => envelope([row()]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Founders Day', {}, LOAD);
    const reads = () =>
      api.requests.filter((request) => request.path === '/administration/holidays');
    expect(reads()[0]?.query.get('hospitalId')).toBeNull();
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    await waitFor(() =>
      expect(reads().some((request) => request.query.get('hospitalId') === NILE.id)).toBe(true),
    );
  });
});
