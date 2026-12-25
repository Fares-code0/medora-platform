import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import type * as ProvidersModule from '@/app/providers';
import { withoutIsolates } from '@/i18n';
import { doctorNavigation } from '@/layouts/navigation';
import { routes } from '@/routes';
import type { Permission } from '@/types/auth';

import { MOCK_APPOINTMENTS } from '../model/mock-data';
import type {
  RescheduleRequest,
  RescheduleRequestStatus,
} from '../model/reschedule-request-service';
import type { Appointment } from '../model/types';
import { appointmentsRoutes } from '../routes';
import { appointmentService, rescheduleRequestService } from '../service';

/**
 * The reschedule-request queue (ADR-049), through the feature's real route
 * config, with the ports stubbed per case so each test states what the
 * server answered.
 */

const LOAD = { timeout: 10_000 };

/**
 * Matches an accessible name with its bidi isolates removed: the patient name
 * inside the approve/reject labels travels in FSI … PDI (QA Low 10).
 */
const named = (text: string) => (name: string) => withoutIsolates(name) === text;

const granted = { current: new Set<Permission>(['appointments.manageOwn']) };

vi.mock('@/app/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof ProvidersModule>();
  return {
    ...actual,
    useAuth: () => ({ user: { id: 'u-doctor-test' } }),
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
});

afterEach(() => {
  vi.restoreAllMocks();
});

const BASE = MOCK_APPOINTMENTS[0] as Appointment;
const APPOINTMENT: Appointment = {
  ...BASE,
  id: 'APT-9001',
  patient: { ...BASE.patient, name: 'Layla Haddad' },
  dateTime: '2099-10-05T09:00:00.000Z',
  status: 'confirmed',
};

const REQUEST: RescheduleRequest = {
  id: 'rr-1',
  appointmentId: 'APT-9001',
  status: 'pending',
  requestedSlot: { id: 'slot-9', startsAt: '2099-10-06T10:00:00.000Z', durationMin: 30 },
  note: 'Mornings are hard for me',
  decisionReason: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  decidedAt: null,
};

function pageOf(items: readonly RescheduleRequest[], page = 1, totalItems = items.length) {
  return {
    items,
    page,
    pageSize: 20,
    totalItems,
    totalPages: Math.max(1, Math.ceil(totalItems / 20)),
  };
}

function stubBook(appointments: readonly Appointment[] = [APPOINTMENT]) {
  return vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue(appointments);
}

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

async function findRow() {
  const list = await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
  return within(list).getAllByRole('listitem')[0] as HTMLElement;
}

describe('route and navigation', () => {
  it('opens by URL as its own page, not as an appointment id', async () => {
    stubBook();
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
    stubBook();
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderQueue();

    expect(await screen.findByText(/403/, undefined, LOAD)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('has a sidebar entry gated on the API capability', () => {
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
  });
});

describe('the queue', () => {
  it('lists the pending requests with the patient and both times', async () => {
    stubBook();
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderQueue();

    const row = await findRow();
    expect(list).toHaveBeenCalledWith('pending', 1);
    // A row without embeds: the name comes from the book, read once the queue shows it needs it.
    expect(await within(row).findByText('Layla Haddad', undefined, LOAD)).toBeInTheDocument();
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

  it('names the appointment by reference when the book does not hold it', async () => {
    stubBook([]);
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderQueue();

    const row = await findRow();
    expect(within(row).getByText('Appointment APT-9001')).toBeInTheDocument();
    expect(within(row).getByText('Not available')).toBeInTheDocument();
  });

  it('shows the empty state', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([]));
    renderQueue();

    expect(
      await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText(/the request appears here/)).toBeInTheDocument();
  });

  it('shows an error state with a retry', async () => {
    stubBook();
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

  it('says so, with a retry, when the book cannot be read — not only "Not available"', async () => {
    const book = vi
      .spyOn(appointmentService, 'listAppointments')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'server', ref: 'ERR-2' }));
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    renderQueue();

    expect(
      await screen.findByText("Couldn't load your appointment book", undefined, LOAD),
    ).toBeInTheDocument();
    const row = await findRow();
    expect(within(row).getByText('Not available')).toBeInTheDocument();

    book.mockResolvedValue([APPOINTMENT]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await within(row).findByText('Layla Haddad', undefined, LOAD)).toBeInTheDocument();
    expect(screen.queryByText("Couldn't load your appointment book")).not.toBeInTheDocument();
  });
});

describe('the queue — embedded rows (#94)', () => {
  const EMBEDDED: RescheduleRequest = {
    ...REQUEST,
    context: {
      patientName: 'Omar Saleh',
      appointment: { startsAt: '2099-10-05T21:30:00.000Z', durationMin: 30 },
      // Asia/Riyadh: a fixed UTC+3 with no DST, so every tzdata/ICU version
      // (CI and local Node versions can differ) agrees on the wall clock in 2099.
      hospital: { name: 'Riyadh North', timezone: 'Asia/Riyadh' },
    },
  };

  it('names the patient and the current time from the row, without reading the book', async () => {
    const book = stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    renderQueue();

    const row = await findRow();
    expect(within(row).getByText('Omar Saleh')).toBeInTheDocument();
    // 21:30Z is 00:30 the next day on the hospital's (Riyadh, UTC+3) wall clock.
    expect(within(row).getByText(/Oct 6, 2099.*00:30/)).toBeInTheDocument();
    expect(book).not.toHaveBeenCalled();
  });

  it('pages through the queue', async () => {
    stubBook();
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockImplementation((_status, page) =>
        Promise.resolve(pageOf([{ ...EMBEDDED, id: `rr-p${String(page)}` }], page, 25)),
      );
    renderQueue();

    await findRow();
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    await waitFor(() => expect(list).toHaveBeenCalledWith('pending', 2));
  });

  it('steps back a page when deciding empties the page it is on (QA M1)', async () => {
    stubBook();
    let decided = false;
    vi.spyOn(rescheduleRequestService, 'list').mockImplementation((_status, page) => {
      if (page === 1) {
        return Promise.resolve(pageOf([{ ...EMBEDDED, id: 'rr-first' }], 1, decided ? 20 : 21));
      }
      // The server does not clamp: an emptied page 2 answers `items: []`.
      return Promise.resolve(
        decided ? pageOf([], 2, 20) : pageOf([{ ...EMBEDDED, id: 'rr-last' }], 2, 21),
      );
    });
    vi.spyOn(rescheduleRequestService, 'approve').mockImplementation(() => {
      decided = true;
      return Promise.resolve({ ...EMBEDDED, id: 'rr-last', status: 'approved' });
    });
    renderQueue();

    await findRow();
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    const list = await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(1));
    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: named('Approve the reschedule request for Omar Saleh') },
        LOAD,
      ),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    // Page 1's twenty remain reachable: no "no requests", the queue is shown.
    expect(await screen.findByText('Appointment moved', undefined, LOAD)).toBeInTheDocument();
    expect(
      await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('heading', { name: 'No pending reschedule requests' }),
    ).not.toBeInTheDocument();
  });

  it.each([
    ['Arabic', 'فاطمة الزهراء'],
    ['English', 'Omar Saleh'],
    ['mixed-script', 'Omar الحسيني Jr.'],
  ])(
    'isolates a %s patient name in the approve/reject labels (first-strong, not forced LTR)',
    async (_script, patientName) => {
      stubBook();
      vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(
        pageOf([{ ...EMBEDDED, context: { ...EMBEDDED.context!, patientName } }]),
      );
      renderQueue();

      const row = await findRow();
      const approve = within(row).getByRole('button', {
        name: named(`Approve the reschedule request for ${patientName}`),
      });
      const reject = within(row).getByRole('button', {
        name: named(`Reject the reschedule request for ${patientName}`),
      });
      for (const button of [approve, reject]) {
        const label = button.getAttribute('aria-label') ?? '';
        // FSI … PDI around the name only: never the LRI that would reverse Arabic.
        expect(label).toContain(`⁨${patientName}⁩`);
        expect(label).not.toContain('⁦');
      }
      // The visible name takes its direction from its own first strong character.
      expect(within(row).getByText(patientName)).toHaveAttribute('dir', 'auto');
    },
  );

  it('labels a lapsed request (superseded + decisionReason expired) "Expired"', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(
      pageOf([
        { ...EMBEDDED, id: 'rr-lapsed', status: 'superseded', decisionReason: 'expired' },
        { ...EMBEDDED, id: 'rr-replaced', status: 'superseded', decisionReason: null },
      ]),
    );
    renderQueue();

    const list = await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
    const [lapsed, replaced] = within(list).getAllByRole('listitem');
    expect(within(lapsed as HTMLElement).getByText('Expired')).toBeInTheDocument();
    expect(within(lapsed as HTMLElement).queryByText('Superseded')).toBeNull();
    expect(within(replaced as HTMLElement).getByText('Superseded')).toBeInTheDocument();
  });

  it.each(['forbidden', 'hospital_scope_required', 'clinical_standing_required'])(
    'shows a permission-denied state, with no retry, for 403 %s',
    async (code) => {
      stubBook();
      vi.spyOn(rescheduleRequestService, 'list').mockRejectedValue(
        Object.assign(new Error('x'), { kind: 'forbidden', code }),
      );
      renderQueue();

      expect(
        await screen.findByRole(
          'heading',
          { name: "You can't view reschedule requests here" },
          LOAD,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    },
  );

  it('words 409 request_expired as an expired request', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    vi.spyOn(rescheduleRequestService, 'approve').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'conflict', code: 'request_expired', detail: 'x' }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(
      within(row).getByRole('button', {
        name: named('Approve the reschedule request for Omar Saleh'),
      }),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    expect(await screen.findByText(/This request expired/, undefined, LOAD)).toBeInTheDocument();
  });
});

describe('the queue — status filter, row context and refusals (#94)', () => {
  const EMBEDDED: RescheduleRequest = {
    ...REQUEST,
    context: {
      patientName: 'Omar Saleh',
      appointment: { startsAt: '2099-10-05T21:30:00.000Z', durationMin: 30 },
      hospital: { name: 'Riyadh North', timezone: 'Asia/Riyadh' },
      doctor: { name: 'Dr. Sara Nasser' },
    },
  };

  async function chooseStatus(label: string) {
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: label }));
  }

  it('names the hospital and the doctor from the row', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    renderQueue();

    const row = await findRow();
    expect(within(row).getByText('Riyadh North')).toBeInTheDocument();
    expect(within(row).getByText('Dr. Sara Nasser')).toBeInTheDocument();
  });

  it("reads the chosen status, back on page 1, with that status's empty state", async () => {
    stubBook();
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockImplementation((status: RescheduleRequestStatus, page: number) =>
        Promise.resolve(
          status === 'pending'
            ? pageOf([{ ...EMBEDDED, id: `rr-p${String(page)}` }], page, 25)
            : pageOf([]),
        ),
      );
    renderQueue();

    await findRow();
    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('pending', 2));

    await chooseStatus('Rejected');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith('rejected', 1));
    expect(
      await screen.findByRole('heading', { name: 'No rejected reschedule requests' }, LOAD),
    ).toBeInTheDocument();
    // The "a request appears here" hint belongs to the pending queue only.
    expect(screen.queryByText(/the request appears here/)).toBeNull();
  });

  it('omits the hospital row when the server has no hospital name', async () => {
    stubBook();
    const noHospital: RescheduleRequest = {
      ...EMBEDDED,
      context: { ...EMBEDDED.context!, hospital: { name: '', timezone: 'Asia/Riyadh' } },
    };
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([noHospital]));
    renderQueue();

    const row = await findRow();
    expect(within(row).queryByText('Hospital')).toBeNull();
    expect(within(row).getByText('Dr. Sara Nasser')).toBeInTheDocument();
  });

  it('lists a decided status without decision buttons', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockImplementation(
      (status: RescheduleRequestStatus) =>
        Promise.resolve(
          pageOf(
            status === 'approved'
              ? [{ ...EMBEDDED, status: 'approved', decidedAt: '2099-10-02T08:00:00.000Z' }]
              : [],
          ),
        ),
    );
    renderQueue();

    await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD);
    await chooseStatus('Approved');
    const list = await screen.findByRole('list', { name: 'Reschedule requests' }, LOAD);
    const row = within(list).getAllByRole('listitem')[0] as HTMLElement;
    expect(within(row).getByText('Approved')).toBeInTheDocument();
    expect(within(row).queryByRole('button')).toBeNull();
  });

  it('says a 404 queue is an account with no doctor profile', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'not_found' }),
    );
    renderQueue();

    expect(
      await screen.findByText(/no doctor profile, so there is no queue to show/, undefined, LOAD),
    ).toBeInTheDocument();
    // A retry cannot create a doctor profile.
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
  });

  it.each([
    ['hospital_scope_required', /not assigned to a hospital desk/],
    ['clinical_standing_required', /does not have access to this queue/],
    ['forbidden', /does not have access to this queue/],
  ])('words a 403 %s on a decision by its code', async (code, message) => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    vi.spyOn(rescheduleRequestService, 'approve').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'forbidden', code }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Approve the/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    expect(await screen.findByText(message, undefined, LOAD)).toBeInTheDocument();
  });

  it('closes the reject dialog on 409 request_expired: nothing is left to reject', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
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
});

describe('deciding', () => {
  it('approves after confirmation and re-reads the queue and the book', async () => {
    const book = stubBook();
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockResolvedValueOnce(pageOf([REQUEST]))
      // A second request the server still sends without embeds keeps the book in use.
      .mockResolvedValue(pageOf([{ ...REQUEST, id: 'rr-2' }]));
    const approve = vi
      .spyOn(rescheduleRequestService, 'approve')
      .mockResolvedValue({ ...REQUEST, status: 'approved' });
    renderQueue();

    const row = await findRow();
    await userEvent.click(
      await within(row).findByRole(
        'button',
        { name: named('Approve the reschedule request for Layla Haddad') },
        LOAD,
      ),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    await waitFor(() => expect(approve).toHaveBeenCalledWith('rr-1'));
    expect(await screen.findByText('Appointment moved', undefined, LOAD)).toBeInTheDocument();
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(book.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('explains 409 slot_taken and keeps the request pending, offering Reject', async () => {
    stubBook();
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

  it('rejects with a required reason of at least three characters', async () => {
    stubBook();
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

  it('keeps a refused rejection in the dialog with its reason', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    vi.spyOn(rescheduleRequestService, 'reject').mockRejectedValue(
      Object.assign(new Error('conflict'), {
        kind: 'conflict',
        detail: 'The reschedule request is withdrawn, not pending',
      }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Reject the/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this reschedule request?' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Fully booked');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject request' }));

    expect(
      await within(dialog).findByText(/no longer pending/, undefined, LOAD),
    ).toBeInTheDocument();
  });

  it('asks for a moment while the schedule is being changed (503 service_unavailable)', async () => {
    stubBook();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([REQUEST]));
    vi.spyOn(rescheduleRequestService, 'reject').mockRejectedValue(
      Object.assign(new Error('busy'), {
        kind: 'server',
        ref: 'HTTP-503',
        code: 'service_unavailable',
      }),
    );
    renderQueue();

    const row = await findRow();
    await userEvent.click(within(row).getByRole('button', { name: /^Reject the/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Reject this reschedule request?' });
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Fully booked');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject request' }));

    expect(
      await within(dialog).findByText(/Try again in a moment/, undefined, LOAD),
    ).toBeInTheDocument();
  });
});
