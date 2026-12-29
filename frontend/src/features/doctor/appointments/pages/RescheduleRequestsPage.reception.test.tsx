import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import type * as ProvidersModule from '@/app/providers';
import { RequirePermission } from '@/app/router/guards';
import { withoutIsolates } from '@/i18n';
import { routes } from '@/routes';
import type { Permission } from '@/types/auth';

import type { RescheduleRequest } from '../model/reschedule-request-service';
import { appointmentService, availabilityService, rescheduleRequestService } from '../service';

import { RescheduleRequestsPage } from './RescheduleRequestsPage';

/**
 * The reschedule-request queue in its desk form (#94): the same screen the
 * doctor has, served at `/reception/reschedule-requests`. The server scopes
 * the queue to the receptionist's hospital; these tests pin what the client
 * does with that — it sends no hospital, reads nothing doctor-only, links
 * nowhere doctor-only, and says plainly when the account has no hospital.
 */

const LOAD = { timeout: 10_000 };

const named = (text: string) => (name: string) => withoutIsolates(name) === text;

const granted = { current: new Set<Permission>(['appointments.manageOwn']) };

vi.mock('@/app/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof ProvidersModule>();
  return {
    ...actual,
    useAuth: () => ({ user: { id: 'u-reception-test', role: 'reception' } }),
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

const EMBEDDED: RescheduleRequest = {
  id: 'rr-desk-1',
  appointmentId: 'APT-7001',
  status: 'pending',
  requestedSlot: { id: 'slot-7', startsAt: '2099-10-06T10:00:00.000Z', durationMin: 30 },
  note: null,
  decisionReason: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  decidedAt: null,
  context: {
    patientName: 'Om••• S•••',
    appointment: { startsAt: '2099-10-05T09:00:00.000Z', durationMin: 30 },
    hospital: { name: 'Riyadh North', timezone: 'Asia/Riyadh' },
  },
};

/** A row an older server sent without its embeds. */
const BARE: RescheduleRequest = {
  id: 'rr-desk-2',
  appointmentId: 'APT-7002',
  status: 'pending',
  requestedSlot: { id: 'slot-8', startsAt: '2099-10-07T10:00:00.000Z', durationMin: 30 },
  note: null,
  decisionReason: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  decidedAt: null,
};

function pageOf(items: readonly RescheduleRequest[]) {
  return { items, page: 1, pageSize: 20, totalItems: items.length, totalPages: 1 };
}

/** The doctor-only reads the desk must never make. */
function spyDoctorReads() {
  return {
    book: vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([]),
    availability: vi.spyOn(availabilityService, 'get'),
  };
}

/** The reception route as the app router mounts it: capability guard, then the desk page. */
function renderDesk() {
  const router = createMemoryRouter(
    [
      {
        element: (
          <AppProviders>
            <Outlet />
          </AppProviders>
        ),
        children: [
          {
            element: <RequirePermission permission="appointments.manageOwn" />,
            children: [
              {
                path: routes.reception.rescheduleRequests,
                element: <RescheduleRequestsPage workspace="reception" />,
              },
            ],
          },
        ],
      },
    ],
    { initialEntries: [routes.reception.rescheduleRequests] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

describe('the desk queue', () => {
  it('lists the desk’s requests through the same endpoint, sending no hospital', async () => {
    const reads = spyDoctorReads();
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    renderDesk();

    const rows = await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
    expect(within(rows).getByText('Om••• S•••')).toBeInTheDocument();
    // Status and page only: the server derives the hospital from the session.
    expect(list).toHaveBeenCalledWith('pending', 1);
    expect(list.mock.calls.every((call) => call.length === 2)).toBe(true);
    expect(reads.book).not.toHaveBeenCalled();
    expect(reads.availability).not.toHaveBeenCalled();
  });

  it('says only that the patient left a note for the doctor, and nothing when there is none', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(
      pageOf([
        { ...EMBEDDED, hasNote: true },
        // Never rendered at the desk, even if a server were to send it.
        { ...EMBEDDED, id: 'rr-desk-3', note: 'the text of the note' },
        { ...EMBEDDED, id: 'rr-desk-4' },
      ]),
    );
    renderDesk();

    const rows = within(
      await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD),
    ).getAllByRole('listitem');
    for (const row of rows.slice(0, 2)) {
      expect(within(row).getByText('The patient left a note for the doctor.')).toBeInTheDocument();
    }
    expect(within(rows[2]!).queryByText(/left a note/)).toBeNull();
    expect(document.body.textContent).not.toContain('the text of the note');
  });

  it('shows the appointment reference without linking into the doctor area', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    renderDesk();

    const row = within(
      await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD),
    ).getAllByRole('listitem')[0] as HTMLElement;
    expect(within(row).getByText('APT-7001')).toBeInTheDocument();
    expect(within(row).queryByRole('link')).toBeNull();
    for (const link of screen.queryAllByRole('link')) {
      expect(link.getAttribute('href') ?? '').not.toMatch(/^\/doctor/);
    }
  });

  it('breadcrumbs to the reception home and offers no "Back to appointments"', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([]));
    renderDesk();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Reschedule requests' }, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute(
      'href',
      routes.reception.root,
    );
    expect(screen.queryByRole('button', { name: 'Back to appointments' })).toBeNull();
  });

  it('names a bare row by reference rather than reading the doctor’s book', async () => {
    const reads = spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([BARE]));
    renderDesk();

    const row = within(
      await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD),
    ).getAllByRole('listitem')[0] as HTMLElement;
    expect(within(row).getByText('Appointment APT-7002')).toBeInTheDocument();
    // Named once: the bare reference line is not repeated under it.
    expect(within(row).queryByText('APT-7002')).toBeNull();
    expect(within(row).getByText('Not available')).toBeInTheDocument();
    expect(reads.book).not.toHaveBeenCalled();
    expect(screen.queryByText("Couldn't load your appointment book")).toBeNull();
  });

  it('says a bare row’s times are on the device clock, and only for that row', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED, BARE]));
    renderDesk();

    const [embedded, bare] = within(
      await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD),
    ).getAllByRole('listitem');
    const note =
      "Times are in this device's time zone — this request arrived without its hospital's.";
    expect(within(bare as HTMLElement).getByText(note)).toBeInTheDocument();
    expect(within(embedded as HTMLElement).queryByText(note)).toBeNull();
  });

  it('shows the empty state', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([]));
    renderDesk();

    expect(
      await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD),
    ).toBeInTheDocument();
  });

  it('labels a lapsed request "Expired"', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(
      pageOf([{ ...EMBEDDED, status: 'superseded', decisionReason: 'expired' }]),
    );
    renderDesk();

    const list = await screen.findByRole('list', { name: 'Pending reschedule requests' }, LOAD);
    expect(within(list).getByText('Expired')).toBeInTheDocument();
  });

  it('shows an error state with a retry', async () => {
    spyDoctorReads();
    const list = vi
      .spyOn(rescheduleRequestService, 'list')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'server', ref: 'ERR-1' }));
    renderDesk();

    expect(
      await screen.findByRole('heading', { name: "Couldn't load reschedule requests" }, LOAD),
    ).toBeInTheDocument();
    list.mockResolvedValue(pageOf([]));
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(
      await screen.findByRole('heading', { name: 'No pending reschedule requests' }, LOAD),
    ).toBeInTheDocument();
  });
});

describe('the desk queue refused', () => {
  it('says the account has no hospital desk on 403 hospital_scope_required, with no retry', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'forbidden', code: 'hospital_scope_required' }),
    );
    renderDesk();

    expect(
      await screen.findByRole('heading', { name: "You can't view reschedule requests here" }, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText(/not assigned to a hospital desk/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    // No hospital picker to work around it: the server decides the hospital.
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it.each(['forbidden', 'clinical_standing_required'])(
    'keeps the general permission-denied copy for 403 %s',
    async (code) => {
      spyDoctorReads();
      vi.spyOn(rescheduleRequestService, 'list').mockRejectedValue(
        Object.assign(new Error('x'), { kind: 'forbidden', code }),
      );
      renderDesk();

      expect(
        await screen.findByText(
          /does not have access to this queue at this hospital/,
          undefined,
          LOAD,
        ),
      ).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
    },
  );

  it('is refused without appointments.manageOwn, and never asks the server', async () => {
    granted.current = new Set(['appointments.reassign', 'patients.view']);
    spyDoctorReads();
    const list = vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    renderDesk();

    expect(await screen.findByText(/403/, undefined, LOAD)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('words a request gone from the desk as this hospital’s queue, not "your book"', async () => {
    spyDoctorReads();
    vi.spyOn(rescheduleRequestService, 'list').mockResolvedValue(pageOf([EMBEDDED]));
    vi.spyOn(rescheduleRequestService, 'approve').mockRejectedValue(
      Object.assign(new Error('x'), { kind: 'not_found' }),
    );
    renderDesk();

    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: named('Approve the reschedule request for Om••• S•••') },
        LOAD,
      ),
    );
    const dialog = await screen.findByRole('alertdialog', { name: 'Move this appointment?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Approve and move' }));

    expect(
      await screen.findByText(/no longer in this hospital’s queue/, undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByText(/your book/)).toBeNull();
  });
});
