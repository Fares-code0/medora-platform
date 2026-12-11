import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveQueueSection } from './LiveQueueSection';

/**
 * Queue live (API section 18, M23.4): loading, empty, filter, error with
 * Retry, the hospital-scope and permission wording, and the admin writes
 * behind a confirmation (advance, remove, assign a room from this hospital's
 * own rooms). Reception reads the board and is offered no write, and does not
 * read the room list it would be refused.
 */

const toast = vi.fn();
let role = 'admin';
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
  useAuth: () => ({ user: { id: 'u1', name: 'Marcus Reed', role } }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'q1',
    ticket: 'A-12',
    patientMrn: '••••4821',
    patientName: 'Lina Haddad',
    reason: '',
    priority: 'routine',
    enqueuedAt: '2026-12-07T09:00:00.000Z',
    waitingMinutes: 12,
    estimatedMinutes: 20,
    roomId: null,
    delayed: false,
    ...overrides,
  };
}

const ROOM_ID = '7b1f0c2e-3d4a-4b5c-8d6e-9f0a1b2c3d4e';

function room(overrides: Record<string, unknown> = {}) {
  return {
    id: ROOM_ID,
    name: 'Consult 3',
    kind: 'consultation',
    status: 'available',
    capacity: 1,
    note: null,
    departmentId: '11111111-1111-4111-8111-111111111111',
    ...overrides,
  };
}

const ROOMS = { 'GET /administration/rooms': () => envelope([room()]) };

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveQueueSection />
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
  role = 'admin';
});

describe('LiveQueueSection', () => {
  it('lists the server queue with the masked MRN and flags the next and late tickets', async () => {
    stubApi({
      'GET /administration/queue': () =>
        envelope([entry(), entry({ id: 'q2', ticket: 'A-13', patientName: 'Omar Said', delayed: true, priority: 'urgent' })]),
    });
    renderSection();

    expect(await screen.findByText('Lina Haddad', {}, LOAD)).toBeInTheDocument();
    expect(screen.getAllByText('MRN ••••4821')).toHaveLength(2);
    expect(screen.getByText('Next')).toBeInTheDocument();
    expect(screen.getByText('Late')).toBeInTheDocument();
    expect(screen.getByText('Urgent')).toBeInTheDocument();
  });

  it('says so when nobody is queued', async () => {
    stubApi({ 'GET /administration/queue': () => envelope([]) });
    renderSection();
    expect(await screen.findByText('Nobody is in the queue.', {}, LOAD)).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/queue': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([entry()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Lina Haddad', {}, LOAD)).toBeInTheDocument();
  });

  it('explains a platform-scope refusal instead of a generic failure', async () => {
    stubApi({
      'GET /administration/queue': () => json({ code: 'hospital_scope_required' }, 403),
    });
    renderSection();
    expect(
      await screen.findByText(/This is a hospital function\./, {}, LOAD),
    ).toBeInTheDocument();
  });

  it('words a plain 403 as a missing permission', async () => {
    stubApi({ 'GET /administration/queue': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('filters by priority over the fetched list without another request', async () => {
    const api = stubApi({
      'GET /administration/queue': () =>
        envelope([entry(), entry({ id: 'q2', ticket: 'A-13', patientName: 'Omar Said', priority: 'urgent' })]),
    });
    renderSection();
    await screen.findByText('Lina Haddad', {}, LOAD);
    // The mount's own reads: the queue, and the room list an admin may assign from.
    await waitFor(() =>
      expect(api.requests.some((request) => request.path === '/administration/rooms')).toBe(true),
    );
    const before = api.requests.length;

    await userEvent.click(screen.getByRole('combobox', { name: 'Filter by priority' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Urgent' }));
    await waitFor(() => expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument());
    expect(screen.getByText('Omar Said')).toBeInTheDocument();
    expect(api.requests).toHaveLength(before);
    expect(
      api.requests.filter((request) => request.path === '/administration/queue'),
    ).toHaveLength(1);
  });

  it('confirms before marking a ticket as seen, then drops the row on the 204', async () => {
    const api = stubApi({
      'GET /administration/queue': () => envelope([entry()]),
      'POST /administration/queue/q1/advance': () => new Response(null, { status: 204 }),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Mark ticket A-12 as seen' }, LOAD));
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as seen' }));

    await waitFor(() => expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith({
      variant: 'success',
      title: 'Ticket A-12 marked as seen',
    });
  });

  it('confirms before removing a ticket and posts to the remove route', async () => {
    const api = stubApi({
      'GET /administration/queue': () => envelope([entry()]),
      'POST /administration/queue/q1/remove': () => new Response(null, { status: 204 }),
    });
    renderSection();

    await userEvent.click(
      await screen.findByRole('button', { name: 'Remove ticket A-12 from the queue' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Remove from queue' }));

    await waitFor(() => expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument());
    expect(api.requests.filter((request) => request.path.endsWith('/remove'))).toHaveLength(1);
  });

  it('keeps the row, reports the refusal and re-reads the queue when a write is refused', async () => {
    const api = stubApi({
      'GET /administration/queue': () => envelope([entry()]),
      'POST /administration/queue/q1/advance': () => json({ code: 'not_found' }, 404),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Mark ticket A-12 as seen' }, LOAD));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as seen' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Couldn’t update ticket A-12',
        description: 'That record is no longer on the platform. Refresh and try again.',
      }),
    );
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'GET' && request.path === '/administration/queue',
        ).length,
      ).toBeGreaterThan(1),
    );
  });

  it('offers reception no write control, and does not read the room list', async () => {
    role = 'reception';
    const api = stubApi({ 'GET /administration/queue': () => envelope([entry({ roomId: ROOM_ID })]) });
    renderSection();
    await screen.findByText('Lina Haddad', {}, LOAD);
    expect(screen.queryByRole('button', { name: /Mark ticket/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Remove ticket/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Assign room/ })).not.toBeInTheDocument();
    expect(api.requests.some((request) => request.path === '/administration/rooms')).toBe(false);
  });
});

describe('LiveQueueSection: assigning a room (admin)', () => {
  it('names the room a ticket is in, from this hospital’s rooms', async () => {
    stubApi({ 'GET /administration/queue': () => envelope([entry({ roomId: ROOM_ID })]), ...ROOMS });
    renderSection();
    expect(await screen.findByText('Room Consult 3', {}, LOAD)).toBeInTheDocument();
  });

  it('asks for a room first, then assigns the one chosen and shows the server’s answer', async () => {
    const api = stubApi({
      'GET /administration/queue': () => envelope([entry()]),
      ...ROOMS,
      [`POST /administration/queue/q1/assign-room`]: () => envelope(entry({ roomId: ROOM_ID })),
    });
    renderSection();

    await userEvent.click(
      await screen.findByRole('button', { name: 'Assign room to ticket A-12' }, LOAD),
    );
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign room' }));
    expect(await within(dialog).findByText('Choose a room.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);

    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Room' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Consult 3 · Available' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign room' }));

    expect(await screen.findByText('Room Consult 3')).toBeInTheDocument();
    const posts = api.requests.filter((request) => request.method === 'POST');
    expect(posts.map((request) => request.path)).toEqual(['/administration/queue/q1/assign-room']);
    expect(posts[0]?.body).toEqual({ roomId: ROOM_ID });
    expect(toast).toHaveBeenCalledWith({
      variant: 'success',
      title: 'Ticket A-12 assigned to Consult 3',
    });
  });

  it('reports a refused room (422), names no room, and re-reads the queue and the rooms', async () => {
    const api = stubApi({
      'GET /administration/queue': () => envelope([entry()]),
      ...ROOMS,
      [`POST /administration/queue/q1/assign-room`]: () =>
        json({ code: 'validation_failed', message: 'No such room' }, 422),
    });
    renderSection();

    await userEvent.click(
      await screen.findByRole('button', { name: 'Assign room to ticket A-12' }, LOAD),
    );
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Room' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Consult 3 · Available' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign room' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'error', title: 'Couldn’t update ticket A-12' }),
      ),
    );
    expect(screen.queryByText('Room Consult 3')).not.toBeInTheDocument();
    const reads = (path: string) =>
      api.requests.filter((request) => request.method === 'GET' && request.path === path).length;
    await waitFor(() => expect(reads('/administration/queue')).toBeGreaterThan(1));
    await waitFor(() => expect(reads('/administration/rooms')).toBeGreaterThan(1));
  });

  it('offers no room while the room list cannot be read, and the board still works', async () => {
    stubApi({
      'GET /administration/queue': () => envelope([entry({ roomId: ROOM_ID })]),
      'GET /administration/rooms': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    expect(
      await screen.findByRole('button', { name: 'Mark ticket A-12 as seen' }, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Assign room/ })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Room /)).not.toBeInTheDocument();
  });
});
