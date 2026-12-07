import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveShiftsSection } from './LiveShiftsSection';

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

const STAFF = {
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
  permissions: [],
};

const ROUTES = { 'GET /administration/staff': () => pageOf([STAFF]) };

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveShiftsSection />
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
        'An assignment cannot be edited in place. To change its days, remove it and assign it again.',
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
    await waitFor(() => expect(api.requests.some((r) => r.path === '/administration/staff')).toBe(true));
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
      await screen.findByRole('button', { name: 'Remove shift for Amira Khalil' }, LOAD),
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
      await screen.findByRole('button', { name: 'Remove shift for Amira Khalil' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Remove shift' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(
        expect.objectContaining({ variant: 'error', title: 'Could not remove the shift' }),
      ),
    );
  });
});
