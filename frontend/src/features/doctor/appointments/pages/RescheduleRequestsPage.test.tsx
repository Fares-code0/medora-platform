import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import type * as ProvidersModule from '@/app/providers';
import { doctorNavigation, receptionNavigation } from '@/layouts/navigation';
import { routes } from '@/routes';
import type { Permission } from '@/types/auth';

import type {
  RescheduleRequest,
  RescheduleRequestPage,
  RescheduleRequestStatus,
} from '../model/reschedule-request-service';
import { appointmentsRoutes } from '../routes';
import { appointmentService, rescheduleRequestService } from '../service';

import { RescheduleRequestsPage } from './RescheduleRequestsPage';

/**
 * The reschedule-request queue (ADR-049), through the feature's real route
 * config, with the ports stubbed per case so each test states what the
 * server answered.
 */

const LOAD = { timeout: 10_000 };

const granted = { current: new Set<Permission>(['appointments.manageOwn']) };
const role = { current: 'doctor' as 'doctor' | 'reception' };

vi.mock('@/app/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof ProvidersModule>();
  return {
    ...actual,
    useAuth: () => ({ user: { id: 'u-doctor-test', role: role.current } }),
    useCan: () => (permission: Permission) => granted.current.has(permission),
  };
});

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  granted.current = new Set<Permission>(['appointments.manageOwn']);
  role.current = 'doctor';
});

afterEach(() => {
  vi.restoreAllMocks();
});

const REQUEST: RescheduleRequest = {
  id: 'rr-1',
  appointmentId: 'APT-9001',
  status: 'pending',
  requestedSlot: { id: 'slot-9', startsAt: '2099-10-06T10:00:00.000Z', durationMin: 30 },
  note: 'Mornings are hard for me',
  decisionReason: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  decidedAt: null,
  patient: { id: 'PT-1', name: 'Layla Haddad', mrn: 'MRN-0042' },
  appointment: { startsAt: '2099-10-05T09:00:00.000Z', durationMin: 30, status: 'confirmed' },
  doctor: { id: 'DR-1', name: 'Dr. Noor Aziz' },
  hospital: { id: 'H-1', name: 'Riyadh General', timezone: 'Asia/Riyadh' },
};

const pageOf = (
  items: readonly RescheduleRequest[],
  extra: Partial<RescheduleRequestPage> = {},
): RescheduleRequestPage => ({
  items,
  page: 1,
  pageSize: 20,
  totalItems: items.length,
  totalPages: 1,
  ...extra,
});

function renderQueue() {
  const router = createMemoryRouter(
    [
      {
        element: (
          <AppProviders>
            <Outlet />
          </AppProviders>
        ),
        children: [...appointmentsRoutes],
      },
    ],
    { initialEntries: [routes.doctor.rescheduleRequests] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

/** The page as the reception workspace mounts it (its route lives in the app router). */
function renderReceptionQueue() {
  role.current = 'reception';
  const router = createMemoryRouter(
    [
      {
        element: (
          <AppProviders>
            <Outlet />
          </AppProviders>
        ),
        children: [
          { path: routes.reception.rescheduleRequests, element: <RescheduleRequestsPage /> },
        ],
      },
    ],
    { initialEntries: [routes.reception.rescheduleRequests] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

async function findRow(name = 'Pending reschedule requests') {
  const list = await screen.findByRole('list', { name }, LOAD);
  return within(list).getAllByRole('listitem')[0] as HTMLElement;
}

describe('route and navigation', () => {
  it('opens by URL as its own page, not as an appointment id', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([]));
    const router = renderQueue();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Reschedule requests' }, LOAD),
    ).toBeInTheDocument();
    expect(router.state.matches.at(-1)?.route.path).toBe(
      '/doctor/appointments/reschedule-requests',
    );
  });

  it('is refused without appointments.manageOwn, and never asks the server', async () => {
    granted.current = new Set();
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderQueue();

    expect(await screen.findByText(/403/, undefined, LOAD)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('has a sidebar entry gated on the API capability, for the doctor and for reception', () => {
    const appointments = doctorNavigation.sections
      .flatMap((section) => section.items)
      .find((item) => item.id === 'appointments');
    const entry = appointments?.children?.find(
      (child) => child.id === 'appointments-reschedule-requests',
    );
    expect(entry).toMatchObject({
      path: routes.doctor.rescheduleRequests,
      requiredPermission: 'appointments.manageOwn',
    });
    expect(
      receptionNavigation.sections
        .flatMap((section) => section.items)
        .find((item) => item.id === 'reschedule-requests'),
    ).toMatchObject({
      path: routes.reception.rescheduleRequests,
      requiredPermission: 'appointments.manageOwn',
    });
  });
});

describe('the queue', () => {
  it('renders the embedded patient, appointment, doctor and hospital without a book lookup', async () => {
    const book = vi.spyOn(appointmentService, 'listAppointments');
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderQueue();

    const row = await findRow();
    expect(list).toHaveBeenCalledWith('pending', 1);
    expect(book).not.toHaveBeenCalled();
    expect(within(row).getByText('Layla Haddad')).toBeInTheDocument();
    expect(within(row).getByText('MRN-0042')).toBeInTheDocument();
    expect(within(row).getByText('Riyadh General')).toBeInTheDocument();
    expect(within(row).getByText('Dr. Noor Aziz')).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Open appointment APT-9001' })).toHaveAttribute(
      'href',
      routes.doctor.appointment('APT-9001'),
    );
    expect(within(row).getByText('Current time')).toBeInTheDocument();
    expect(within(row).getByText('Requested time')).toBeInTheDocument();
    expect(within(row).getByText(/30 min/)).toBeInTheDocument();
    expect(within(row).getByText('Mornings are hard for me')).toBeInTheDocument();
    expect(within(row).getByText('Pending')).toBeInTheDocument();
  });

  it("shows each item's times in its own hospital's zone", async () => {
    // 2099-10-05T09:00Z is 12:00 in Riyadh (UTC+3) and 05:00 in New York (EDT, UTC-4).
    const newYork: RescheduleRequest = {
      ...REQUEST,
      id: 'rr-2',
      hospital: { id: 'H-2', name: 'Manhattan Clinic', timezone: 'America/New_York' },
    };
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST, newYork]));
    renderQueue();

    const list = await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
    const [riyadh, manhattan] = within(list).getAllByRole('listitem') as [HTMLElement, HTMLElement];
    const current = (row: HTMLElement) =>
      within(row).getByText('Current time').nextElementSibling?.textContent ?? '';
    expect(current(riyadh)).toContain('12:00');
    expect(current(manhattan)).toContain('05:00');
  });

  it('says "Not available" for a current time the answer did not carry', async () => {
    const bare: RescheduleRequest = { ...REQUEST, appointment: undefined };
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([bare]));
    renderQueue();

    const row = await findRow();
    expect(within(row).getByText('Not available')).toBeInTheDocument();
  });

  it('shows an expired request as "Expired", with no decision buttons', async () => {
    const expired: RescheduleRequest = {
      ...REQUEST,
      status: 'superseded',
      decisionReason: 'expired',
      decidedAt: '2099-10-03T08:00:00.000Z',
    };
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([expired]));
    renderQueue();

    await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Superseded' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('superseded', 1));

    const row = await findRow();
    expect(within(row).getByText('Expired')).toBeInTheDocument();
    expect(within(row).queryByText('Superseded')).toBeNull();
    expect(within(row).getByText(/expired 48 hours after it was filed/)).toBeInTheDocument();
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('still reads a plainly superseded request as "Superseded"', async () => {
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockImplementation((status: RescheduleRequestStatus) =>
        Promise.resolve(
          pageOf(
            status === 'superseded'
              ? [{ ...REQUEST, status: 'superseded', decisionReason: 'The appointment moved' }]
              : [],
          ),
        ),
      );
    renderQueue();

    await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD);
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Superseded' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('superseded', 1));
    const row = await findRow();
    expect(within(row).getByText('Superseded')).toBeInTheDocument();
  });

  it('pages: asks for the next page and resets to page 1 when the status changes', async () => {
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockImplementation((_status, page = 1) =>
        Promise.resolve(
          pageOf([{ ...REQUEST, id: `rr-p${String(page)}` }], {
            page,
            totalItems: 25,
            totalPages: 2,
          }),
        ),
      );
    renderQueue();

    await findRow();
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('pending', 2));

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Approved' }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('approved', 1));
  });

  it('shows the empty state for the chosen status', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([]));
    renderQueue();

    expect(
      await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Rejected' }));
    expect(
      await screen.findByRole('heading', { name: 'No rejected reschedule requests' }, LOAD),
    ).toBeInTheDocument();
  });

  it('shows an error state with a retry', async () => {
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'server', ref: 'ERR-1' }));
    renderQueue();

    expect(
      await screen.findByRole('heading', { name: "Couldn't load reschedule requests" }, LOAD),
    ).toBeInTheDocument();
    list.mockResolvedValue(pageOf([]));
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(
      await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD),
    ).toBeInTheDocument();
  });

  it.each([
    ['hospital_scope_required', /no active affiliation with a hospital desk/],
    ['clinical_standing_required', /does not currently have the clinical standing/],
    ['forbidden', /Only the appointment's doctor and hospital reception/],
  ])('explains a 403 %s when reading the queue', async (code, message) => {
    vi.spyOn(rescheduleRequestService, 'list').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'forbidden', code }),
    );
    renderQueue();

    expect(await screen.findByText(message, undefined, LOAD)).toBeInTheDocument();
  });

  it('explains a 404 (a doctor account with no profile) when reading the queue', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'not_found' }),
    );
    renderQueue();

    expect(await screen.findByText(/no doctor profile/, undefined, LOAD)).toBeInTheDocument();
  });
});

describe('the reception view (D6)', () => {
  it('serves the same queue with the desk wording and no doctor-only appointment link', async () => {
    granted.current = new Set<Permission>(['appointments.manageOwn', 'appointments.reassign']);
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderReceptionQueue();

    const row = await findRow();
    expect(list).toHaveBeenCalledWith('pending', 1);
    expect(within(row).getByText('Layla Haddad')).toBeInTheDocument();
    expect(within(row).queryByRole('link', { name: /Open appointment/ })).toBeNull();
    expect(within(row).getByText('APT-9001')).toBeInTheDocument();
    // The breadcrumb stays inside the reception workspace.
    expect(screen.getByRole('link', { name: 'Appointments' })).toHaveAttribute(
      'href',
      routes.reception.appointments,
    );
  });

  it('sends reception without appointments.reassign to its home, not to a 403', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderReceptionQueue();

    await findRow();
    expect(screen.getByRole('link', { name: 'Appointments' })).toHaveAttribute(
      'href',
      routes.reception.root,
    );
  });

  it('words the empty queue for the desk', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([]));
    renderReceptionQueue();

    expect(
      await screen.findByText(
        /to move an appointment at your hospital from the app/,
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('lets reception approve', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    const approve = vi
      .spyOn(rescheduleRequestService, 'approve')
      .mockResolvedValue({ ...REQUEST, status: 'approved' });
    renderReceptionQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Approve the/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));
    await waitFor(() => expect(approve).toHaveBeenCalledWith('rr-1'));
  });
});

describe('deciding', () => {
  it('approves after confirmation and re-reads the queue', async () => {
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockResolvedValueOnce(pageOf([REQUEST]))
      .mockResolvedValue(pageOf([]));
    const approve = vi
      .spyOn(rescheduleRequestService, 'approve')
      .mockResolvedValue({ ...REQUEST, status: 'approved' });
    renderQueue();

    const row = await findRow();
    await userEvent.click(
      within(row).getByRole('button', {
        name: 'Approve the reschedule request for Layla Haddad',
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    await waitFor(() => expect(approve).toHaveBeenCalledWith('rr-1'));
    expect(await screen.findByText('Appointment moved', undefined, LOAD)).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  });

  it('sends one approval only while it is pending (no duplicate submission)', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    let release: (value: RescheduleRequest) => void = () => undefined;
    const approve = vi.spyOn(rescheduleRequestService, 'approve').mockImplementation(
      () =>
        new Promise<RescheduleRequest>((resolve) => {
          release = resolve;
        }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Approve the/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    const confirm = within(dialog).getByRole('button', { name: 'Approve and move' });
    await userEvent.click(confirm);
    await userEvent.click(confirm);

    expect(approve).toHaveBeenCalledTimes(1);
    expect(within(row).getByRole('button', { name: /^Approve the/ })).toBeDisabled();
    release({ ...REQUEST, status: 'approved' });
  });

  it('explains 409 slot_taken and keeps the request pending, offering Reject', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    vi.spyOn(rescheduleRequestService, 'approve').mockRejectedValue(
      Object.assign(new Error('conflict'), {
        kind: 'conflict',
        code: 'slot_taken',
        detail: 'The requested slot is no longer available; reject the request instead',
      }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Approve the/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    const current = await findRow();
    expect(
      await within(current).findByText('The requested time is no longer free', undefined, LOAD),
    ).toBeInTheDocument();
    expect(within(current).getByText('Pending')).toBeInTheDocument();
    expect(within(current).queryByRole('button', { name: /^Approve the/ })).toBeNull();
    expect(within(current).getByRole('button', { name: /^Reject the/ })).toBeInTheDocument();
  });

  it('says "This request expired" on 409 request_expired, and refreshes the row', async () => {
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    vi.spyOn(rescheduleRequestService, 'approve').mockRejectedValue(
      Object.assign(new Error('conflict'), {
        kind: 'conflict',
        code: 'request_expired',
        detail: 'The reschedule request expired 48 hours after it was filed',
      }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Approve the/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    expect(await screen.findByText(/This request expired/, undefined, LOAD)).toBeInTheDocument();
    // Not the generic "no longer pending" wording.
    expect(screen.queryByText(/no longer pending/)).toBeNull();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('rejects with a required reason of at least three characters', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    const reject = vi
      .spyOn(rescheduleRequestService, 'reject')
      .mockResolvedValue({ ...REQUEST, status: 'rejected' });
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Reject the/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this reschedule request?' });

    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'no');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject request' }));
    expect(within(dialog).getByText('Enter at least 3 characters.')).toBeInTheDocument();
    expect(reject).not.toHaveBeenCalled();

    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), ' slots left');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject request' }));

    await waitFor(() => expect(reject).toHaveBeenCalledWith('rr-1', 'no slots left'));
    expect(await screen.findByText('Request rejected', undefined, LOAD)).toBeInTheDocument();
  });

  it.each([
    [
      { kind: 'forbidden', code: 'hospital_scope_required' },
      /no active affiliation with a hospital desk/,
    ],
    [
      { kind: 'forbidden', code: 'clinical_standing_required' },
      /does not currently have the clinical standing/,
    ],
    [{ kind: 'forbidden', code: 'forbidden' }, /Only the appointment's doctor and hospital/],
    [
      { kind: 'conflict', detail: 'The reschedule request is withdrawn, not pending' },
      /no longer pending/,
    ],
    [{ kind: 'server', ref: 'HTTP-503', code: 'service_unavailable' }, /Try again in a moment/],
  ])('keeps a refused rejection in the dialog with its reason (%o)', async (error, message) => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    vi.spyOn(rescheduleRequestService, 'reject').mockRejectedValue(
      Object.assign(new Error('refused'), error),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Reject the/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this reschedule request?' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Fully booked');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject request' }));

    expect(await within(dialog).findByText(message, undefined, LOAD)).toBeInTheDocument();
  });
});

describe('stale states', () => {
  it('closes the reject dialog on 409 request_expired and says so', async () => {
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    vi.spyOn(rescheduleRequestService, 'reject').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'conflict', code: 'request_expired', detail: 'x' }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Reject the/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this reschedule request?' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Fully booked');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject request' }));

    expect(await screen.findByText(/This request expired/, undefined, LOAD)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Reject this reschedule request?' })).toBeNull(),
    );
  });

  it('steps back to the last page that exists when the current one empties', async () => {
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockImplementation((_status, page = 1) =>
        Promise.resolve(
          page === 1
            ? pageOf([REQUEST], { page: 1, totalItems: 21, totalPages: 2 })
            : pageOf([], { page, totalItems: 20, totalPages: 1 }),
        ),
      );
    renderQueue();

    await findRow();
    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    // Page 2 came back empty (its last row was decided elsewhere): back to page 1.
    await waitFor(() => expect(list).toHaveBeenCalledWith('pending', 2));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled(),
    );
    expect(await findRow()).toBeInTheDocument();
  });
});
