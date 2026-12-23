import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveShiftsSection } from './LiveShiftsSection';
import type { ShiftStaffDirectory } from './shifts';

/**
 * Shifts live (API section 18, M23.3): states, create and delete against the
 * server. There is no PATCH, so the planner has no editable cell.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'sh1',
    staffId: 's1',
    kind: 'morning',
    days: [true, true, false, false, false, false, false],
    ...overrides,
  };
}

/** The directory the mounting workspace supplies (#261): here, one affiliated person. */
const DIRECTORY: ShiftStaffDirectory = {
  members: [{ id: 's1', name: 'Amira Khalil', assignable: true }],
  problem: null,
  retry: () => undefined,
};

const ROUTES = {};

function renderSection(
  scope: 'platform' | 'hospital' = 'hospital',
  staff: ShiftStaffDirectory = DIRECTORY,
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveShiftsSection {...(scope === 'hospital' ? { scope, ownHospitalId: 'h1' } : { scope })} staff={staff} />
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

describe('LiveShiftsSection', () => {
  it('lists assignments with the staff name and offers no editable day cell', async () => {
    stubApi({ ...ROUTES, 'GET /administration/shifts': () => envelope([row()]) });
    renderSection();
    expect(await screen.findByText('Amira Khalil', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('button', { pressed: true })).not.toBeInTheDocument();
    expect(
      screen.getByText(
        /a removed shift cannot be assigned again to the same person/,
      ),
    ).toBeInTheDocument();
  });

  it('says an assignment whose person is gone is unknown', async () => {
    stubApi({ ...ROUTES, 'GET /administration/shifts': () => envelope([row({ staffId: 'gone' })]) });
    renderSection();
    expect((await screen.findAllByText('Unknown team member', {}, LOAD)).length).toBeGreaterThan(0);
  });

  it('filters client-side', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/shifts': () => envelope([row(), row({ id: 'sh2', kind: 'on-call' })]),
    });
    renderSection();
    await screen.findAllByText('Amira Khalil', {}, LOAD);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search shifts' }), 'zzz');
    expect(await screen.findByText('No shifts match these filters.')).toBeInTheDocument();
  });

  it('says so when none are assigned', async () => {
    stubApi({ ...ROUTES, 'GET /administration/shifts': () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No shifts have been assigned yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      ...ROUTES,
      'GET /administration/shifts': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Amira Khalil', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ ...ROUTES, 'GET /administration/shifts': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText('Your account does not hold the permission this section needs.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('assigns a shift with the seven-day contract', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/shifts': () => envelope([]),
      'POST /administration/shifts': () => envelope(row({ id: 'n1' })),
    });
    renderSection();
    await screen.findByText('No shifts have been assigned yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Assign shift' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Assign shift' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Mon' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Wed' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign shift' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Shift assigned to Amira Khalil' }),
    );
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      staffId: 's1',
      kind: 'morning',
      days: [true, false, true, false, false, false, false],
    });
  });

  it('requires at least one day before sending', async () => {
    const api = stubApi({ ...ROUTES, 'GET /administration/shifts': () => envelope([]) });
    renderSection();
    await screen.findByText('No shifts have been assigned yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Assign shift' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Assign shift' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign shift' }));
    expect(await within(drawer).findByText('Select at least one day.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('keeps the draft open and reports a refused assignment', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/shifts': () => envelope([]),
      'POST /administration/shifts': () =>
        json({ code: 'validation', fieldErrors: { staffId: ['No such staff member'] } }, 422),
    });
    renderSection();
    await screen.findByText('No shifts have been assigned yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Assign shift' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Assign shift' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Mon' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign shift' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not assign the shift',
        description: 'No such staff member.',
      }),
    );
    expect(screen.getByRole('dialog', { name: 'Assign shift' })).toBeInTheDocument();
  });

  it('confirms before removing, then removes on the server 204', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/shifts': () => envelope([row()]),
      'DELETE /administration/shifts/sh1': () => new Response(null, { status: 204 }),
    });
    renderSection();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove Morning shift for Amira Khalil' }, LOAD),
    );
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove shift' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Shift removed' }));
  });

  it('keeps the assignment and reports a refused removal', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/shifts': () => envelope([row()]),
      'DELETE /administration/shifts/sh1': () => json({ code: 'not_found' }, 404),
    });
    renderSection();
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove Morning shift for Amira Khalil' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Remove shift' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(
        expect.objectContaining({ variant: 'error', title: 'Could not remove the shift' }),
      ),
    );
  });
});

describe('LiveShiftsSection in the hospital scope', () => {
  it('sends no hospital of its own and offers no hospital filter', async () => {
    const api = stubApi({ 'GET /administration/shifts': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Amira Khalil', {}, LOAD);
    const reads = api.requests.filter((request) => request.path === '/administration/shifts');
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) expect(request.query.has('hospitalId')).toBe(false);
    expect(api.requests.some((request) => request.path === '/hospitals')).toBe(false);
  });

  it('names a person whose affiliation ended but offers only active ones for a new shift', async () => {
    stubApi({ 'GET /administration/shifts': () => envelope([row({ staffId: 'old' })]) });
    renderSection('hospital', {
      ...DIRECTORY,
      members: [
        { id: 'old', name: 'Omar Haddad', assignable: false },
        { id: 's1', name: 'Amira Khalil', assignable: true },
      ],
    });
    expect(await screen.findByText('Omar Haddad', {}, LOAD)).toBeInTheDocument();
    await userEvent.click(screen.getAllByRole('button', { name: 'Assign shift' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Assign shift' });
    await userEvent.click(within(drawer).getByRole('combobox', { name: 'Team member' }));
    expect(await screen.findByRole('option', { name: 'Amira Khalil' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Omar Haddad' })).not.toBeInTheDocument();
  });

  it('offers no assign and says why when the staff list cannot be read, and still removes', async () => {
    stubApi({ 'GET /administration/shifts': () => envelope([row()]) });
    renderSection('hospital', { ...DIRECTORY, members: undefined, problem: 'forbidden' });
    expect(
      await screen.findByText(/staff list cannot be read with your access/, {}, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign shift' })).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Remove Morning shift for Unknown team member' }),
    ).toBeInTheDocument();
  });

  it('offers a reload, not an access message, when the staff list failed to load', async () => {
    stubApi({ 'GET /administration/shifts': () => envelope([row()]) });
    const retry = vi.fn();
    renderSection('hospital', { members: undefined, problem: 'failed', retry });
    expect(await screen.findByText(/could not be loaded/, {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByText(/with your access/)).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Reload staff list' }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it('tells apart two shifts of one person, on the button and in the dialog', async () => {
    stubApi({
      'GET /administration/shifts': () => envelope([row(), row({ id: 'sh2', kind: 'evening' })]),
    });
    renderSection('hospital');
    await screen.findByRole('button', { name: 'Remove Morning shift for Amira Khalil' }, LOAD);
    await userEvent.click(
      screen.getByRole('button', { name: 'Remove Evening shift for Amira Khalil' }),
    );
    expect(
      await screen.findByText('Remove the Evening shift for Amira Khalil?'),
    ).toBeInTheDocument();
  });

  it('warns before a removal that the shift type cannot be assigned again', async () => {
    stubApi({ 'GET /administration/shifts': () => envelope([row()]) });
    renderSection('hospital');
    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove Morning shift for Amira Khalil' }, LOAD),
    );
    expect(
      await screen.findByText(/cannot be assigned to them again at this hospital/),
    ).toBeInTheDocument();
  });

  it('offers no assign and says why when no one is affiliated', async () => {
    stubApi({ 'GET /administration/shifts': () => envelope([]) });
    renderSection('hospital', { ...DIRECTORY, members: [] });
    expect(
      await screen.findByText(/No staff member is currently affiliated/, {}, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign shift' })).not.toBeInTheDocument();
  });
});

/**
 * #261 (D-02): a Platform Admin reads every hospital's shifts and may filter
 * by `?hospitalId=`, but every write answers 403. No write control is offered.
 */
describe('LiveShiftsSection on the platform tier', () => {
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

  it('is read-only: no assign or remove control, and says why', async () => {
    stubApi({ 'GET /administration/shifts': () => envelope([row()]) });
    renderSection('platform');
    await screen.findByText('Amira Khalil', {}, LOAD);
    expect(screen.getByText(/Shifts belong to a hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Assign shift' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Remove Morning shift for Amira Khalil' }),
    ).not.toBeInTheDocument();
  });

  it('narrows the list to one hospital with ?hospitalId=', async () => {
    const api = stubApi({
      'GET /administration/shifts': () => envelope([row()]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Amira Khalil', {}, LOAD);
    const reads = () => api.requests.filter((request) => request.path === '/administration/shifts');
    expect(reads()[0]?.query.get('hospitalId')).toBeNull();
    await userEvent.click(await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD));
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    await waitFor(() =>
      expect(reads().some((request) => request.query.get('hospitalId') === NILE.id)).toBe(true),
    );
  });
});
