import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveRoomsSection } from './LiveRoomsSection';
import type { OperationalScope } from './rooms';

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
    departmentId: 'cat1',
    hospitalDepartmentId: 'd1',
    ...overrides,
  };
}

const HOSPITAL_ID = 'hosp-1';
const DEPARTMENTS = `/hospitals/${HOSPITAL_ID}/departments`;

/** A department of this hospital, linked to the catalogue unless said otherwise. */
function department(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    hospitalId: HOSPITAL_ID,
    name,
    description: '',
    status: 'ACTIVE',
    catalogueDepartmentId: 'cat1',
    ...overrides,
  };
}

/** The catalogue, which only the platform tier may read. */
const CATALOGUE = {
  'GET /administration/departments': () =>
    envelope([
      {
        id: 'cat1',
        name: 'Cardiology',
        description: null,
        status: 'active',
        headStaffId: null,
        staffCount: 0,
      },
    ]),
};

const ROUTES = { [`GET ${DEPARTMENTS}`]: () => pageOf([department('d1', 'Cardiology')]) };

/** Writes belong to the hospital tier since #260; the CRUD cases mount it there. */
function renderSection(scope: OperationalScope = 'hospital') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        {scope === 'hospital' ? (
          <LiveRoomsSection scope="hospital" ownHospitalId={HOSPITAL_ID} />
        ) : (
          <LiveRoomsSection scope="platform" />
        )}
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

  it('sends no hospital of its own and offers no hospital filter in the hospital scope', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row()]),
    });
    renderSection('hospital');
    await screen.findByText('Room 101', {}, LOAD);
    const reads = api.requests.filter((request) => request.path === '/administration/rooms');
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) expect(request.query.has('hospitalId')).toBe(false);
    expect(api.requests.some((request) => request.path === '/hospitals')).toBe(false);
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

  it('says to activate a department when the hospital has only inactive ones', async () => {
    stubApi({
      'GET /administration/rooms': () => envelope([]),
      [`GET ${DEPARTMENTS}`]: () => pageOf([department('d1', 'Cardiology', { status: 'INACTIVE' })]),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Add room' }, LOAD));
    expect(
      await screen.findByText(/no active departments yet\. Activate one on the Departments page/),
    ).toBeInTheDocument();
  });

  it('offers no Retry for departments the server refuses to list', async () => {
    stubApi({
      'GET /administration/rooms': () => envelope([row()]),
      [`GET ${DEPARTMENTS}`]: () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    expect(
      await screen.findByText('The hospital’s departments could not be loaded', {}, LOAD),
    ).toBeInTheDocument();
    expect(await screen.findByText('Room 101', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/until they load/)).not.toBeInTheDocument();
  });

  it('creates a room with the server contract', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([]),
      'POST /administration/rooms': () => envelope(row({ id: 'n1', name: 'Room 7', capacity: 4 })),
    });
    renderSection();
    await screen.findByText('No rooms have been added yet.', {}, LOAD);
    await userEvent.click(await screen.findByRole('button', { name: 'Add room' }));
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
      hospitalDepartmentId: 'd1',
    });
    // The catalogue list would answer a Hospital Admin 403.
    expect(api.requests.some((r) => r.path === '/administration/departments')).toBe(false);
  });

  it('rejects a capacity of zero locally', async () => {
    const api = stubApi({ ...ROUTES, 'GET /administration/rooms': () => envelope([]) });
    renderSection();
    await screen.findByText('No rooms have been added yet.', {}, LOAD);
    await userEvent.click(await screen.findByRole('button', { name: 'Add room' }));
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
        json({ code: 'validation', fieldErrors: { hospitalDepartmentId: ['The department is not linked to a catalogue department'] } }, 422),
    });
    renderSection();
    await screen.findByText('No rooms have been added yet.', {}, LOAD);
    await userEvent.click(await screen.findByRole('button', { name: 'Add room' }));
    const drawer = await screen.findByRole('dialog', { name: 'Add room' });
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 7');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the room',
        description: 'The department is not linked to a catalogue department.',
      }),
    );
    // Beside the field it is about.
    expect(within(drawer).getByRole('combobox', { name: /Department/ })).toHaveAccessibleDescription(
      'The department is not linked to a catalogue department',
    );
    expect(within(drawer).getByLabelText(/Room name/)).toHaveValue('Room 7');
  });

  const DUPLICATE = {
    code: 'conflict',
    detail: 'A room with that name already exists at this hospital',
  };

  it('keeps the drawer open and says so when a rename duplicates another room (409)', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row(), row({ id: 'r2', name: 'Room 102' })]),
      'PATCH /administration/rooms/r1': () => json(DUPLICATE, 409),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Room 101' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Edit room' });
    const name = within(drawer).getByLabelText(/Room name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Room 102');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the room',
        description: 'A room with that name already exists at this hospital.',
      }),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      name: 'Room 102',
    });
    expect(within(drawer).getByLabelText(/Room name/)).toHaveValue('Room 102');
  });

  it('keeps the drawer open and says so when a new room duplicates a name (409)', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row()]),
      'POST /administration/rooms': () => json(DUPLICATE, 409),
    });
    renderSection();
    await screen.findByText('Room 101', {}, LOAD);
    await userEvent.click((await screen.findAllByRole('button', { name: 'Add room' }, LOAD))[0]!);
    const drawer = await screen.findByRole('dialog', { name: 'Add room' });
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 101');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the room',
        description: 'A room with that name already exists at this hospital.',
      }),
    );
    expect(within(drawer).getByLabelText(/Room name/)).toHaveValue('Room 101');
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

/**
 * `GET /hospitals/:id/departments` needs `settings.manageSystem`, and can fail.
 * Rooms stay manageable, but none can be added (a new room must name a
 * department) and none is named as "unknown".
 */
describe('LiveRoomsSection in the hospital scope without the department list', () => {
  const REFUSED = {
    [`GET ${DEPARTMENTS}`]: () => json({ code: 'forbidden' }, 403),
  };

  it('offers no add, says why, and names no department', async () => {
    stubApi({ ...REFUSED, 'GET /administration/rooms': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Room 101', {}, LOAD);
    expect(await screen.findByText('The hospital’s departments could not be loaded', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add room' })).not.toBeInTheDocument();
    expect(screen.queryByText('Unknown department')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit Room 101' })).toBeInTheDocument();
  });

  it('edits a room without a department field, leaving its department as it is', async () => {
    const api = stubApi({
      ...REFUSED,
      'GET /administration/rooms': () => envelope([row()]),
      'PATCH /administration/rooms/r1': () => envelope(row({ name: 'Room 102' })),
    });
    renderSection('hospital');
    await screen.findByText('The hospital’s departments could not be loaded', {}, LOAD);
    await userEvent.click(screen.getByRole('button', { name: 'Edit Room 101' }));
    const drawer = await screen.findByRole('dialog', { name: 'Edit room' });
    expect(within(drawer).queryByRole('combobox', { name: /Department/ })).not.toBeInTheDocument();
    const name = within(drawer).getByLabelText(/Room name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Room 102');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
        name: 'Room 102',
      }),
    );
  });

  // A room name is unique within its hospital: the server answers a duplicate
  // with 409 (`roomNameConflict`, directory.service.ts), never a 500 (#268).
  it('reports a duplicate name with the server’s 409, keeps the draft and re-reads the list', async () => {
    const api = stubApi({
      ...REFUSED,
      'GET /administration/rooms': () => envelope([row(), row({ id: 'r2', name: 'Room 102' })]),
      'PATCH /administration/rooms/r1': () =>
        json(
          { code: 'conflict', detail: 'A room with that name already exists at this hospital' },
          409,
        ),
    });
    renderSection('hospital');
    await screen.findByText('The hospital’s departments could not be loaded', {}, LOAD);
    await userEvent.click(screen.getByRole('button', { name: 'Edit Room 101' }));
    const drawer = await screen.findByRole('dialog', { name: 'Edit room' });
    const name = within(drawer).getByLabelText(/Room name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Room 102');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the room',
        description: 'A room with that name already exists at this hospital.',
      }),
    );
    // No success was claimed, and nothing typed was lost.
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'success' }));
    expect(within(drawer).getByLabelText(/Room name/)).toHaveValue('Room 102');
    // A failure does not prove nothing was stored: the list is read again.
    await waitFor(() =>
      expect(
        api.requests.filter(
          (request) => request.method === 'GET' && request.path === '/administration/rooms',
        ).length,
      ).toBeGreaterThanOrEqual(2),
    );
  });
});

/** #287: a room names one of its own hospital's departments. */
describe('the department of a room', () => {
  const drawerFor = async (name: string) => {
    await userEvent.click(await screen.findByRole('button', { name }, LOAD));
    return screen.findByRole('dialog', { name: name === 'Add room' ? name : 'Edit room' });
  };
  const pick = (drawer: HTMLElement) =>
    userEvent.click(within(drawer).getByRole('combobox', { name: /Department/ }));

  it('lists an unlinked department but does not let it be chosen, and says how to fix it', async () => {
    const api = stubApi({
      [`GET ${DEPARTMENTS}`]: () =>
        pageOf([
          department('d1', 'Cardiology'),
          department('d2', 'Radiology'),
          department('d3', 'Day surgery', { catalogueDepartmentId: null }),
          department('d4', 'Old wing', { status: 'INACTIVE' }),
        ]),
      'GET /administration/rooms': () => envelope([]),
    });
    renderSection();
    const drawer = await drawerFor('Add room');
    // More than one could be meant, so none is chosen for the administrator.
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 7');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    expect(await within(drawer).findByText('Choose a department.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);

    await pick(drawer);
    expect(
      (await screen.findAllByRole('option')).map((option) => option.textContent),
    ).toEqual(['Cardiology', 'Radiology', 'Day surgery (not linked to the catalogue)']);
    expect(
      screen.getByRole('option', { name: /Day surgery/ }),
    ).toHaveAttribute('aria-disabled', 'true');
  });

  it('explains the unlinked departments under the field', async () => {
    stubApi({
      [`GET ${DEPARTMENTS}`]: () =>
        pageOf([department('d3', 'Day surgery', { catalogueDepartmentId: null })]),
      'GET /administration/rooms': () => envelope([]),
    });
    renderSection();
    const drawer = await drawerFor('Add room');
    expect(within(drawer).getByText(/must be linked to a catalogue department/)).toBeInTheDocument();
  });

  it('sends the hospital department, and only it, when an edit changes it', async () => {
    const api = stubApi({
      [`GET ${DEPARTMENTS}`]: () =>
        pageOf([department('d1', 'Cardiology'), department('d2', 'Radiology')]),
      'GET /administration/rooms': () => envelope([row()]),
      'PATCH /administration/rooms/r1': () => envelope(row({ hospitalDepartmentId: 'd2' })),
    });
    renderSection();
    await screen.findByText('Cardiology', {}, LOAD);
    const drawer = await drawerFor('Edit Room 101');
    await pick(drawer);
    await userEvent.click(await screen.findByRole('option', { name: 'Radiology' }));
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
        hospitalDepartmentId: 'd2',
      }),
    );
  });

  it('edits a room saved without a hospital department, and says it has none', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([row({ hospitalDepartmentId: null })]),
      'PATCH /administration/rooms/r1': () => envelope(row({ note: 'x' })),
    });
    renderSection();
    expect(await screen.findByText('No hospital department recorded', {}, LOAD)).toBeInTheDocument();
    const drawer = await drawerFor('Edit Room 101');
    await userEvent.type(within(drawer).getByLabelText(/Note/), 'x');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() =>
      expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({ note: 'x' }),
    );
  });

  it('does not say the room was not saved when the answer was lost', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/rooms': () => envelope([]),
      'POST /administration/rooms': () => new Response('Bad gateway', { status: 502 }),
    });
    renderSection();
    const drawer = await drawerFor('Add room');
    await userEvent.type(within(drawer).getByLabelText(/Room name/), 'Room 7');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add room' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: 'The outcome is not known' }),
      ),
    );
  });
});

/**
 * Backend #260 (D-02): a Platform Admin reads every hospital's rooms
 * (audited) and may filter by `?hospitalId=`, but every write answers 403.
 * The platform tier offers no write it cannot make.
 */
describe('LiveRoomsSection on the platform tier', () => {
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
    stubApi({ ...CATALOGUE, 'GET /administration/rooms': () => envelope([row()]) });
    renderSection('platform');
    await screen.findByText('Room 101', {}, LOAD);
    expect(screen.getByText(/Rooms belong to a hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add room' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit Room 101' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Delete Room 101' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('combobox', { name: 'Set status for Room 101' }),
    ).not.toBeInTheDocument();
  });

  it('narrows the list to one hospital with ?hospitalId=', async () => {
    const api = stubApi({
      ...CATALOGUE, 'GET /administration/rooms': () => envelope([row()]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Room 101', {}, LOAD);
    const reads = () => api.requests.filter((request) => request.path === '/administration/rooms');
    expect(reads()[0]?.query.get('hospitalId')).toBeNull();
    await userEvent.click(await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD));
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    await waitFor(() =>
      expect(reads().some((request) => request.query.get('hospitalId') === NILE.id)).toBe(true),
    );
  });

  it('offers no filter when the hospitals cannot be read, and still lists', async () => {
    stubApi({
      ...CATALOGUE, 'GET /administration/rooms': () => envelope([row()]),
      'GET /hospitals': () => json({ code: 'forbidden' }, 403),
    });
    renderSection('platform');
    await screen.findByText('Room 101', {}, LOAD);
    expect(screen.queryByRole('combobox', { name: 'Filter by hospital' })).not.toBeInTheDocument();
  });
});
