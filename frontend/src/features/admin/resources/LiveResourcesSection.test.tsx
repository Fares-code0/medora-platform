import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import type { OperationalScope } from '../rooms/rooms';

import { LiveResourcesSection } from './LiveResourcesSection';

/**
 * Resources live (API section 18, M23.2): states, create / edit / quantity
 * nudge / delete against the server. The status is the server's, never sent.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'x1',
    name: 'Gauze',
    category: 'Consumables',
    location: 'Store A',
    quantity: 10,
    reorderLevel: 5,
    status: 'in-stock',
    ...overrides,
  };
}

/** Writes belong to the hospital tier since #260; the CRUD cases mount it there. */
function renderSection(scope: OperationalScope = 'hospital') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveResourcesSection scope={scope} />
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

describe('LiveResourcesSection', () => {
  it('lists the rows with the server-derived status', async () => {
    stubApi({
      'GET /administration/resources': () =>
        envelope([row(), row({ id: 'x2', name: 'Syringes', quantity: 0, status: 'out' })]),
    });
    renderSection();
    expect(await screen.findByText('Gauze', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Out')).toBeInTheDocument();
    expect(screen.getByText('In stock')).toBeInTheDocument();
  });

  it('sends no hospital of its own and offers no hospital filter in the hospital scope', async () => {
    const api = stubApi({
      'GET /administration/resources': () => envelope([row()]),
    });
    renderSection('hospital');
    await screen.findByText('Gauze', {}, LOAD);
    const reads = api.requests.filter((request) => request.path === '/administration/resources');
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) expect(request.query.has('hospitalId')).toBe(false);
    expect(api.requests.some((request) => request.path === '/hospitals')).toBe(false);
  });

  it('filters client-side over the fetched list', async () => {
    stubApi({
      'GET /administration/resources': () =>
        envelope([row(), row({ id: 'x2', name: 'Syringes', category: 'Sharps' })]),
    });
    renderSection();
    await screen.findByText('Gauze', {}, LOAD);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search resources' }), 'syr');
    expect(screen.queryByText('Gauze')).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search resources' }), 'zzz');
    expect(await screen.findByText('No resources match these filters.')).toBeInTheDocument();
  });

  it('says so when none exist', async () => {
    stubApi({ 'GET /administration/resources': () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No resources have been added yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/resources': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Gauze', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ 'GET /administration/resources': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText('Your account does not hold the permission this section needs.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('creates a resource sending counts and no status', async () => {
    const api = stubApi({
      'GET /administration/resources': () => envelope([]),
      'POST /administration/resources': () => envelope(row({ id: 'n1', name: 'Masks' })),
    });
    renderSection();
    await screen.findByText('No resources have been added yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Add resource' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Add resource' });
    await userEvent.type(within(drawer).getByLabelText(/Resource name/), 'Masks');
    await userEvent.type(within(drawer).getByLabelText(/Category/), 'PPE');
    await userEvent.type(within(drawer).getByLabelText(/Location/), 'Store B');
    const qty = within(drawer).getByLabelText(/Quantity in stock/);
    await userEvent.clear(qty);
    await userEvent.type(qty, '40');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add resource' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Resource added' }));
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'Masks',
      category: 'PPE',
      location: 'Store B',
      quantity: 40,
      reorderLevel: 0,
    });
  });

  it('rejects a negative or fractional count locally', async () => {
    const api = stubApi({ 'GET /administration/resources': () => envelope([]) });
    renderSection();
    await screen.findByText('No resources have been added yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Add resource' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Add resource' });
    await userEvent.type(within(drawer).getByLabelText(/Resource name/), 'Masks');
    await userEvent.type(within(drawer).getByLabelText(/Category/), 'PPE');
    await userEvent.type(within(drawer).getByLabelText(/Location/), 'Store B');
    const qty = within(drawer).getByLabelText(/Quantity in stock/);
    await userEvent.clear(qty);
    await userEvent.type(qty, '1.5');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add resource' }));
    expect(await within(drawer).findByText('Enter a whole number, zero or more.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('nudges the quantity with a PATCH of that field only', async () => {
    const api = stubApi({
      'GET /administration/resources': () => envelope([row()]),
      'PATCH /administration/resources/x1': () => envelope(row({ quantity: 11 })),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Increase Gauze' }, LOAD));
    await waitFor(() =>
      expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
        quantity: 11,
      }),
    );
  });

  it('disables Decrease at zero', async () => {
    stubApi({ 'GET /administration/resources': () => envelope([row({ quantity: 0, status: 'out' })]) });
    renderSection();
    expect(await screen.findByRole('button', { name: 'Decrease Gauze' }, LOAD)).toBeDisabled();
  });

  it('PATCHes only the changed fields on edit and reports a refusal', async () => {
    const api = stubApi({
      'GET /administration/resources': () => envelope([row()]),
      'PATCH /administration/resources/x1': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Gauze' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Edit resource' });
    const location = within(drawer).getByLabelText(/Location/);
    await userEvent.clear(location);
    await userEvent.type(location, 'Store C');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the resource',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      location: 'Store C',
    });
    expect(within(drawer).getByLabelText(/Location/)).toHaveValue('Store C');
  });

  it('confirms before deleting, then removes', async () => {
    const api = stubApi({
      'GET /administration/resources': () => envelope([row()]),
      'DELETE /administration/resources/x1': () => new Response(null, { status: 204 }),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Gauze' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete resource' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Resource deleted' }),
    );
  });
});

/**
 * Backend #260 (D-02): a Platform Admin reads every hospital's resources
 * (audited) and may filter by `?hospitalId=`, but every write answers 403.
 * The platform tier offers no write it cannot make.
 */
describe('LiveResourcesSection on the platform tier', () => {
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

  it('is read-only: no add, edit, status or delete control, and says why', async () => {
    stubApi({ 'GET /administration/resources': () => envelope([row()]) });
    renderSection('platform');
    await screen.findByText('Gauze', {}, LOAD);
    expect(screen.getByText(/Resources belong to a hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add resource' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Gauze' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Gauze' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Increase Gauze' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Decrease Gauze' })).not.toBeInTheDocument();
  });

  it('narrows the list to one hospital with ?hospitalId=', async () => {
    const api = stubApi({
      'GET /administration/resources': () => envelope([row()]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Gauze', {}, LOAD);
    const reads = () => api.requests.filter((request) => request.path === '/administration/resources');
    expect(reads()[0]?.query.get('hospitalId')).toBeNull();
    await userEvent.click(await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD));
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    await waitFor(() =>
      expect(reads().some((request) => request.query.get('hospitalId') === NILE.id)).toBe(true),
    );
  });

  it('offers no filter when the hospitals cannot be read, and still lists', async () => {
    stubApi({
      'GET /administration/resources': () => envelope([row()]),
      'GET /hospitals': () => json({ code: 'forbidden' }, 403),
    });
    renderSection('platform');
    await screen.findByText('Gauze', {}, LOAD);
    expect(screen.queryByRole('combobox', { name: 'Filter by hospital' })).not.toBeInTheDocument();
  });
});
