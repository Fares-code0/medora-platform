import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveRoomsSection } from './LiveRoomsSection';

/**
 * Rooms live (API section 18, M23.2): states, create / edit / inline status /
 * delete against the server, and its refusals reported without a fake success.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'r1',
    name: 'Room 101',
    kind: 'consultation',
    status: 'available',
    capacity: 2,
    note: null,
    departmentId: 'd1',
    ...overrides,
  };
}

const DEPARTMENT = {
  id: 'd1',
  name: 'Cardiology',
  description: null,
  status: 'active',
  headStaffId: null,
  staffCount: 0,
};

const ROUTES = { 'GET /administration/departments': () => envelope([DEPARTMENT]) };

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveRoomsSection />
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

describe('LiveRoomsSection', () => {
  it('lists rooms with the department name and the status tally', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () =>
        envelope([row(), row({ id: 'r2', name: 'Lab A', kind: 'lab', status: 'cleaning' })]),
    });
    renderSection();
    expect(await screen.findByText('Room 101', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Lab A')).toBeInTheDocument();
    expect((await screen.findAllByText('Cardiology', {}, LOAD)).length).toBeGreaterThan(0);
  });

  it('filters client-side', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row(), row({ id: 'r2', name: 'Lab A', kind: 'lab' })]),
    });
    renderSection();
    await screen.findByText('Room 101', {}, LOAD);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search rooms' }), 'lab');
    expect(screen.queryByText('Room 101')).not.toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search rooms' }), 'zzz');
    expect(await screen.findByText('No rooms match these filters.')).toBeInTheDocument();
  });

  it('says so when none exist', async () => {
    stubApi({ ...ROUTES, 'GET /administration/rooms': () => envelope([]) });
    renderSection();
    expect(await screen.findByText('No rooms have been added yet.', {}, LOAD)).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Room 101', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ ...ROUTES, 'GET /administration/rooms': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText('Your account does not hold the permission this section needs.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('creates a room with the server contract', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([]),
      'POST /administration/rooms': () => envelope(row({ id: 'n1', name: 'Room 7', capacity: 4 })),
    });
    renderSection();
    await screen.findByText('No rooms have been added yet.', {}, LOAD);
    await screen.findAllByRole('button', { name: 'Add room' });
    await waitFor(() => expect(api.requests.some((r) => r.path === '/administration/departments')).toBe(true));
    await userEvent.click(screen.getAllByRole('button', { name: 'Add room' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Add room' });
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 7');
    const capacity = within(drawer).getByLabelText(/Capacity/);
    await userEvent.clear(capacity);
    await userEvent.type(capacity, '4');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Room added' }));
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'Room 7',
      kind: 'consultation',
      status: 'available',
      capacity: 4,
      note: '',
      departmentId: 'd1',
    });
  });

  it('rejects a capacity of zero locally', async () => {
    const api = stubApi({ ...ROUTES, 'GET /administration/rooms': () => envelope([]) });
    renderSection();
    await screen.findByText('No rooms have been added yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Add room' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Add room' });
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 7');
    const capacity = within(drawer).getByLabelText(/Capacity/);
    await userEvent.clear(capacity);
    await userEvent.type(capacity, '0');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    expect(
      await within(drawer).findByText('Capacity must be a whole number from 1 to 500.'),
    ).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('changes status inline with a PATCH of that field only', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row()]),
      'PATCH /administration/rooms/r1': () => envelope(row({ status: 'occupied' })),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('combobox', { name: 'Set status for Room 101' }, LOAD));
    await userEvent.click(await screen.findByRole('option', { name: 'Occupied' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Room 101 set to Occupied' }),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      status: 'occupied',
    });
  });

  it('keeps the draft open and reports a refused save', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([]),
      'POST /administration/rooms': () =>
        json({ code: 'validation', fieldErrors: { departmentId: ['No such department'] } }, 422),
    });
    renderSection();
    await screen.findByText('No rooms have been added yet.', {}, LOAD);
    await userEvent.click(screen.getAllByRole('button', { name: 'Add room' })[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Add room' });
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 7');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the room',
        description: 'No such department.',
      }),
    );
    expect(within(drawer).getByLabelText(/Room name/)).toHaveValue('Room 7');
  });

  it('confirms before deleting, then removes', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row()]),
      'DELETE /administration/rooms/r1': () => new Response(null, { status: 204 }),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Room 101' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete room' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Room deleted' }));
  });

  it('keeps the room and reports a refused delete', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row()]),
      'DELETE /administration/rooms/r1': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Room 101' }, LOAD));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete room' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not delete the room',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );
    expect(await screen.findByText('Room 101')).toBeInTheDocument();
  });
});
