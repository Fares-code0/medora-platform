import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveDepartmentsSection } from './LiveDepartmentsSection';

/**
 * Departments live (API section 18, M23.2): loading, empty, error with retry,
 * the 403 wording, create / edit / delete against the server, and the
 * server's own refusals (the 409 for a department that still has staff)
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
    id: 'd1',
    name: 'Cardiology',
    description: 'Heart care',
    status: 'active',
    headStaffId: 's1',
    staffCount: 3,
    ...overrides,
  };
}

const STAFF = {
  id: 's1',
  name: 'Dana Head',
  role: 'doctor',
  title: 'Consultant',
  departmentId: 'd1',
  department: 'Cardiology',
  status: 'on-duty',
  phone: '+1 555 0100',
  email: 'dana@example.org',
  workingHours: '09:00 – 17:00',
  permissions: [],
};

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveDepartmentsSection />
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

const ROUTES = {
  'GET /administration/staff': () => pageOf([STAFF]),
};

describe('LiveDepartmentsSection', () => {
  it('lists the server departments with the head resolved from staff', async () => {
    stubApi({ ...ROUTES, 'GET /administration/departments': () => envelope([row()]) });
    renderSection();
    expect(await screen.findByText('Cardiology', {}, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('Dana Head', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
  });

  it('filters client-side over the fetched list', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/departments': () =>
        envelope([row(), row({ id: 'd2', name: 'Radiology', status: 'inactive', headStaffId: null })]),
    });
    renderSection();
    await screen.findByText('Cardiology', {}, LOAD);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search departments' }), 'radio');
    expect(screen.queryByText('Cardiology')).not.toBeInTheDocument();
    expect(screen.getByText('Radiology')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search departments' }), 'zzz');
    expect(await screen.findByText('No departments match these filters.')).toBeInTheDocument();
    expect(
      api.requests.filter((request) => request.path === '/administration/departments'),
    ).toHaveLength(1);
  });

  it('says so when none exist', async () => {
    stubApi({ ...ROUTES, 'GET /administration/departments': () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No departments have been added yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      ...ROUTES,
      'GET /administration/departments': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Cardiology', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ ...ROUTES, 'GET /administration/departments': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('creates a department with the server contract and closes on success', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/departments': () => envelope([]),
      'POST /administration/departments': () => envelope(row({ id: 'n1', name: 'Oncology' })),
    });
    renderSection();
    await screen.findByText('No departments have been added yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Add department' }));
    const drawer = await screen.findByRole('dialog', { name: 'Add department' });
    await userEvent.type(within(drawer).getByLabelText(/Department name/), 'Oncology');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add department' }));

    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Department added' }));
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'Oncology',
      description: '',
      status: 'active',
      headStaffId: null,
    });
  });

  it('validates locally before sending', async () => {
    const api = stubApi({ ...ROUTES, 'GET /administration/departments': () => envelope([]) });
    renderSection();
    await screen.findByText('No departments have been added yet.', {}, LOAD);
    await userEvent.click(screen.getByRole('button', { name: 'Add department' }));
    const drawer = await screen.findByRole('dialog', { name: 'Add department' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add department' }));
    expect(await within(drawer).findByText('Enter a department name.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('PATCHes only the changed fields on edit', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/departments': () => envelope([row()]),
      'PATCH /administration/departments/d1': () => envelope(row({ name: 'Cardiology & Vascular' })),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Cardiology' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Edit department' });
    await userEvent.type(within(drawer).getByLabelText(/Department name/), ' & Vascular');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Department updated' }));
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      name: 'Cardiology & Vascular',
    });
  });

  it('keeps the draft open and reports a 422 from the server', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/departments': () => envelope([]),
      'POST /administration/departments': () =>
        json({ code: 'validation', fieldErrors: { name: ['Name is taken'] } }, 422),
    });
    renderSection();
    await screen.findByText('No departments have been added yet.', {}, LOAD);
    await userEvent.click(screen.getByRole('button', { name: 'Add department' }));
    const drawer = await screen.findByRole('dialog', { name: 'Add department' });
    await userEvent.type(within(drawer).getByLabelText(/Department name/), 'X');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Add department' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ variant: 'error', title: 'Could not save the department' }),
      ),
    );
    expect(screen.getByRole('dialog', { name: 'Add department' })).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/Department name/)).toHaveValue('X');
  });

  it('confirms before deleting, then removes on the server 204', async () => {
    const api = stubApi({
      ...ROUTES,
      'GET /administration/departments': () => envelope([row({ staffCount: 0 })]),
      'DELETE /administration/departments/d1': () => new Response(null, { status: 204 }),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Cardiology' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete department' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Department deleted' }));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(true);
  });

  it('reports the 409 for a department that still has staff, in the server words', async () => {
    stubApi({
      ...ROUTES,
      'GET /administration/departments': () => envelope([row()]),
      'DELETE /administration/departments/d1': () =>
        json({ code: 'conflict', detail: 'This department still has 3 staff members. Reassign them first.' }, 409),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Delete Cardiology' }, LOAD));
    await userEvent.click(await screen.findByRole('button', { name: 'Delete department' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not delete the department',
        description: 'This department still has 3 staff members. Reassign them first.',
      }),
    );
    expect(await screen.findByText('Cardiology')).toBeInTheDocument();
  });
});
