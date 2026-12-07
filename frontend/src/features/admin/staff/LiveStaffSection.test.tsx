import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveStaffSection } from './LiveStaffSection';

/**
 * Staff live (API section 18, M23.2): the paged roster, states, create /
 * edit / inline presence / delete against the server, and its refusals
 * reported without a fake success.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 's1',
    name: 'Amira Khalil',
    role: 'nurse',
    title: 'Charge nurse',
    departmentId: 'd1',
    department: 'Cardiology',
    status: 'on-duty',
    phone: '+1 555 0101',
    email: 'amira@example.org',
    workingHours: '08:00 – 16:00',
    permissions: ['patients.read'],
    ...overrides,
  };
}

const DEPARTMENT = {
  id: 'd1',
  name: 'Cardiology',
  description: null,
  status: 'active',
  headStaffId: null,
  staffCount: 1,
};

function page(items: readonly unknown[], current = 1, totalItems = items.length) {
  return envelope({
    items,
    page: current,
    pageSize: 20,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / 20)),
  });
}

const ROUTES = { 'GET /administration/departments': () => envelope([DEPARTMENT]) };

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveStaffSection />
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

async function openAddDrawer() {
  await userEvent.click(screen.getAllByRole('button', { name: 'Add staff member' })[0]!);
  return screen.findByRole('dialog', { name: 'Add staff member' });
}

async function fillRequired(drawer: HTMLElement) {
  await userEvent.type(within(drawer).getByLabelText(/Full name/), 'New Person');
  await userEvent.type(within(drawer).getByLabelText(/Job title/), 'Nurse');
  await userEvent.type(within(drawer).getByLabelText(/^Email/), 'New@Example.org');
  await userEvent.type(within(drawer).getByLabelText(/^Phone/), '+1 555 0102');
  await userEvent.type(within(drawer).getByLabelText(/Working hours/), '09:00 – 17:00');
}

describe('LiveStaffSection', () => {
  it('requests the first page from the server and lists it', async () => {
    const api = stubApi({ ...ROUTES, 'GET /administration/staff': () => page([row()]) });
    renderSection();
    expect(await screen.findByText('Amira Khalil', {}, LOAD)).toBeInTheDocument();
    const request = api.requests.find((r) => r.path === '/administration/staff');
    expect(request?.query.get('page')).toBe('1');
    expect(request?.query.get('pageSize')).toBe('20');
  });

  it('asks the server for the next page', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/staff': (request) =>
        request.query.get('page') === '2'
          ? page([row({ id: 's21', name: 'Page Two' })], 2, 25)
          : page([row()], 1, 25),
    });
    renderSection();
    await screen.findByText('Amira Khalil', {}, LOAD);
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    expect(await screen.findByText('Page Two', {}, LOAD)).toBeInTheDocument();
    expect(
      api.requests.some((r) => r.path === '/administration/staff' && r.query.get('page') === '2'),
    ).toBe(true);
  });

  it('filters the rows on the page client-side and says so', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/staff': () =>
        page([row(), row({ id: 's2', name: 'Omar Said', role: 'doctor', email: 'omar@example.org' })]),
    });
    renderSection();
    await screen.findByText('Amira Khalil', {}, LOAD);
    expect(
      screen.getByText('Search and filters apply to the staff shown on this page.'),
    ).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search staff' }), 'omar');
    expect(screen.queryByText('Amira Khalil')).not.toBeInTheDocument();
    expect(screen.getByText('Omar Said')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search staff' }), 'zzz');
    expect(await screen.findByText('No staff on this page match these filters.')).toBeInTheDocument();
  });

  it('says so when the roster is empty', async () => {
    stubApi({ ...ROUTES, 'GET /administration/staff': () => page([]) });
    renderSection();
    expect(
      await screen.findByText('No staff members have been added yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      ...ROUTES,
      'GET /administration/staff': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : page([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Amira Khalil', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ ...ROUTES, 'GET /administration/staff': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText('Your account does not hold the permission this section needs.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('opens a read-only detail panel with permissions', async () => {
    stubApi({ ...ROUTES, 'GET /administration/staff': () => page([row()]) });
    renderSection();
    await userEvent.click(await screen.findByText('Amira Khalil', {}, LOAD));
    const panel = await screen.findByRole('dialog', { name: 'Amira Khalil' });
    expect(within(panel).getByText('patients.read')).toBeInTheDocument();
    expect(within(panel).getByText('amira@example.org')).toBeInTheDocument();
  });

  it('creates a member with the server contract, lower-casing the email and sending no permissions', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/staff': () => page([]),
      'POST /administration/staff': () => envelope(row({ id: 'n1', name: 'New Person' })),
    });
    renderSection();
    await screen.findByText('No staff members have been added yet.', {}, LOAD);
    await waitFor(() => expect(api.requests.some((r) => r.path === '/administration/departments')).toBe(true));
    const drawer = await openAddDrawer();
    await fillRequired(drawer);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add member' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Staff member added' }));
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'New Person',
      title: 'Nurse',
      role: 'nurse',
      departmentId: 'd1',
      status: 'off-duty',
      phone: '+1 555 0102',
      email: 'new@example.org',
      workingHours: '09:00 – 17:00',
    });
  });

  it('validates locally before sending', async () => {
    const api = stubApi({ ...ROUTES, 'GET /administration/staff': () => page([]) });
    renderSection();
    await screen.findByText('No staff members have been added yet.', {}, LOAD);
    const drawer = await openAddDrawer();
    await userEvent.type(within(drawer).getByLabelText(/^Email/), 'not-an-email');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add member' }));
    expect(await within(drawer).findByText('Enter a name.')).toBeInTheDocument();
    expect(within(drawer).getByText('Enter a valid email address.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('keeps the draft open and reports the server detail on a 409', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/staff': () => page([]),
      'POST /administration/staff': () =>
        json({ code: 'conflict', detail: 'A staff member with this email already exists' }, 409),
    });
    renderSection();
    await screen.findByText('No staff members have been added yet.', {}, LOAD);
    const drawer = await openAddDrawer();
    await fillRequired(drawer);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add member' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the staff member',
        description: 'A staff member with this email already exists.',
      }),
    );
    expect(within(drawer).getByLabelText(/Full name/)).toHaveValue('New Person');
  });

  it('PATCHes only the changed fields on edit', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/staff': () => page([row()]),
      'PATCH /administration/staff/s1': () => envelope(row({ title: 'Head nurse' })),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Amira Khalil' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Edit staff member' });
    const title = within(drawer).getByLabelText(/Job title/);
    await userEvent.clear(title);
    await userEvent.type(title, 'Head nurse');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Staff member updated' }));
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      title: 'Head nurse',
    });
  });

  it('changes presence inline with a PATCH of that field only', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/staff': () => page([row()]),
      'PATCH /administration/staff/s1': () => envelope(row({ status: 'on-break' })),
    });
    renderSection();
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Change presence for Amira Khalil' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'On break' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'success',
        title: 'Amira Khalil is now On break',
      }),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      status: 'on-break',
    });
  });

  it('confirms before removing, then removes on the server 204', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/staff': () => page([row()]),
      'DELETE /administration/staff/s1': () => new Response(null, { status: 204 }),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Amira Khalil' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Remove member' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Staff member removed' }));
  });

  it('keeps the row and reports a refused removal', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/staff': () => page([row()]),
      'DELETE /administration/staff/s1': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Remove Amira Khalil' }, LOAD));
    await userEvent.click(await screen.findByRole('button', { name: 'Remove member' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not remove the staff member',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );
    expect(await screen.findByText('Amira Khalil')).toBeInTheDocument();
  });
});
