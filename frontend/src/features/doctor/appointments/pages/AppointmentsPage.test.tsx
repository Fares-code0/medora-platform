import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import { isolateLtr, loadCatalogue, setFormatLocale, wallClockIn } from '@/i18n';
import { setPreference } from '@/services/preferences';
import { runExport } from '@/utils/export';
import type * as ExportModule from '@/utils/export';

import { WEEKDAYS, type WeeklyAvailability } from '../model/availability';
import { clinicToday, instantForWallClock } from '../model/booking';
import { addDays } from '../model/calendar';
import type { Appointment } from '../model/types';
import { appointmentService, availabilityService } from '../service';

import { AppointmentsPage } from './AppointmentsPage';

/**
 * The appointment book in the DOM (FE-10.3) — the module had no tests.
 *
 * The data source is the appointments port, stubbed per case, so each test
 * states exactly what the service answered and asserts what the doctor sees
 * and what the page asked the service to do. The properties that matter:
 * an empty book reads as empty, a failed load reads as a failure (never as
 * empty), a transition reaches the service as a command, a refusal is
 * reported by its code in the catalogue's words, the row menu offers only what
 * the server allows, and times are read and picked on the clinic's clock.
 */

const LOAD = { timeout: 10_000 };

// The export's file writer, captured rather than run (jsdom has no downloads).
vi.mock('@/utils/export', async (importOriginal) => ({
  ...(await importOriginal<typeof ExportModule>()),
  runExport: vi.fn(),
}));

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
  vi.restoreAllMocks();
  window.localStorage.clear();
});

function appointment(overrides: Partial<Appointment> = {}): Appointment {
  return {
    id: 'APT-3001',
    patient: {
      id: 'PT-1004',
      name: 'Omar Farouk',
      mrn: '4472-90',
      phone: '+20 101 662 7408',
      age: 60,
      gender: 'male',
    },
    dateTime: '2099-10-09T08:00:00.000Z',
    durationMin: 30,
    visitType: 'Medication review',
    department: 'Cardiology',
    doctor: 'Dr. Amelia Chen',
    status: 'pending',
    priority: 'normal',
    isNewPatient: false,
    isFollowUp: false,
    reason: 'Routine review',
    notes: null,
    allowedActions: ['approve', 'reject'],
    ...overrides,
  };
}

function renderBook(entry = '/doctor/appointments') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <AppProviders>
        <Routes>
          <Route path="/doctor/appointments" element={<AppointmentsPage />} />
          <Route path="/doctor/appointments/:appointmentId" element={<AppointmentsPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

async function openRowMenu(id: string) {
  await userEvent.click(
    // The ID travels LTR-isolated inside the label (bidi-safe in Arabic).
    await screen.findByRole('button', { name: `More actions for ${isolateLtr(id)}` }, LOAD),
  );
  return screen.findByRole('menu');
}

describe('AppointmentsPage — loading, data, empty, error', () => {
  it('shows the book the service returned', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    renderBook();

    expect(await screen.findByText('Omar Farouk', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText('APT-3001')).toBeInTheDocument();
  });

  it('reads an empty book as empty', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([]);
    renderBook();

    expect(await screen.findByText('No appointments yet', undefined, LOAD)).toBeInTheDocument();
  });

  it('reads a failed load as a failure — never as an empty book — and retries on request', async () => {
    const list = vi
      .spyOn(appointmentService, 'listAppointments')
      .mockRejectedValue(Object.assign(new Error('API error: server'), { kind: 'server' }));
    renderBook();

    expect(
      await screen.findByText("Couldn't load appointments", undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByText('No appointments yet')).not.toBeInTheDocument();

    const callsBefore = list.mock.calls.length;
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(list.mock.calls.length).toBeGreaterThan(callsBefore);
    });
  });
});

/**
 * The time-off buttons are links to their own pages now (they opened a drawer
 * and a dialog); the rest of the toolbar and the book are untouched.
 */
describe('AppointmentsPage — time-off pages', () => {
  function renderWithTimeOffRoutes() {
    return render(
      <MemoryRouter initialEntries={['/doctor/appointments']}>
        <AppProviders>
          <Routes>
            <Route path="/doctor/appointments" element={<AppointmentsPage />} />
            <Route path="/doctor/appointments/time-off" element={<p>Upcoming time off page</p>} />
            <Route path="/doctor/appointments/time-off/new" element={<p>Block time off page</p>} />
          </Routes>
        </AppProviders>
      </MemoryRouter>,
    );
  }

  it('keeps the view switch and the four summary cards', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    renderWithTimeOffRoutes();

    expect(await screen.findByText('Omar Farouk', undefined, LOAD)).toBeInTheDocument();
    const views = screen.getByRole('tablist', { name: 'Appointments view' });
    expect(
      within(views)
        .getAllByRole('tab')
        .map((tab) => tab.textContent),
    ).toEqual(['List', 'Day', 'Week', 'Month']);
    for (const label of ['Today', 'Upcoming', 'Completed', 'Cancelled']) {
      expect(screen.getAllByText(label).length).toBeGreaterThan(0);
    }
    expect(screen.getByRole('button', { name: 'New appointment' })).toBeInTheDocument();
  });

  it('"Upcoming time off" navigates to its page, opening no drawer', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([]);
    renderWithTimeOffRoutes();

    await userEvent.click(await screen.findByRole('button', { name: 'Upcoming time off' }, LOAD));
    expect(await screen.findByText('Upcoming time off page')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('"Block time off" navigates to its page, opening no dialog', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([]);
    renderWithTimeOffRoutes();

    await userEvent.click(await screen.findByRole('button', { name: 'Block time off' }, LOAD));
    expect(await screen.findByText('Block time off page')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('AppointmentsPage — transitions', () => {
  it('offers only the transitions the server allows on that appointment', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ status: 'scheduled', allowedActions: ['cancel'] }),
    ]);
    renderBook();

    const menu = await openRowMenu('APT-3001');

    expect(within(menu).getByRole('menuitem', { name: /Cancel appointment/ })).toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /Approve/ })).not.toBeInTheDocument();
    expect(
      within(menu).queryByRole('menuitem', { name: /Mark completed/ }),
    ).not.toBeInTheDocument();
    expect(within(menu).queryByRole('menuitem', { name: /Reschedule/ })).not.toBeInTheDocument();
  });

  it('approves through the service and confirms only once it answers', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    const run = vi
      .spyOn(appointmentService, 'runAction')
      .mockResolvedValue(appointment({ status: 'confirmed', allowedActions: ['cancel'] }));
    renderBook();

    const menu = await openRowMenu('APT-3001');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Approve/ }));

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('APT-3001', { kind: 'approve' });
    });
    expect(await screen.findByText('APT-3001 confirmed', undefined, LOAD)).toBeInTheDocument();
  });

  it.each([
    [
      'invalid_transition',
      'This request was already declined by another session',
      'This appointment can no longer be changed that way. Refresh to see where it stands.',
    ],
    [
      'slot_conflict',
      'The slot falls outside the doctor’s working hours',
      'That time is not free: it is outside your working hours, in your time off, or overlaps another appointment. Nothing was changed.',
    ],
    [
      'stale_write',
      'The appointment was modified concurrently',
      'This appointment was changed in another session. Refresh to see it, then try again.',
    ],
    [
      'appointment_limit_reached',
      'The patient already has 5 open future appointments',
      'This patient already has the maximum number of upcoming appointments allowed. Nothing was changed.',
    ],
  ])(
    'reports a refused transition (%s) by its code, in the catalogue’s words, and claims no success',
    async (code, detail, sentence) => {
      vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
      vi.spyOn(appointmentService, 'runAction').mockRejectedValue(
        Object.assign(new Error('API error: conflict'), { kind: 'conflict', code, detail }),
      );
      renderBook();

      const menu = await openRowMenu('APT-3001');
      await userEvent.click(within(menu).getByRole('menuitem', { name: /Approve/ }));

      expect(await screen.findByText(sentence, undefined, LOAD)).toBeInTheDocument();
      expect(screen.getByText("Couldn't update the appointment")).toBeInTheDocument();
      // The server's English prose never reaches the toast.
      expect(screen.queryByText(detail)).not.toBeInTheDocument();
      expect(screen.queryByText('APT-3001 confirmed')).not.toBeInTheDocument();
    },
  );

  it('confirms in the reader’s language (PR #99 residual: toasts were English)', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    try {
      vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
      vi.spyOn(appointmentService, 'runAction').mockResolvedValue(
        appointment({ status: 'confirmed', allowedActions: ['cancel'] }),
      );
      renderBook();

      // The row menu is Arabic too now, trigger and transitions alike.
      await userEvent.click(
        await screen.findByRole(
          'button',
          { name: `مزيد من الإجراءات لـ ${isolateLtr('APT-3001')}` },
          LOAD,
        ),
      );
      const menu = await screen.findByRole('menu');
      await userEvent.click(within(menu).getByRole('menuitem', { name: 'قبول' }));

      expect(await screen.findByText(/أُكِّد/, undefined, LOAD)).toHaveTextContent('APT-3001');
      expect(screen.queryByText('APT-3001 confirmed')).not.toBeInTheDocument();
    } finally {
      window.localStorage.clear();
      setFormatLocale('en');
    }
  }, 20_000);

  it('asks for a moment while the schedule is being changed (503 service_unavailable)', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    vi.spyOn(appointmentService, 'runAction').mockRejectedValue(
      Object.assign(new Error('API error: server'), {
        kind: 'server',
        ref: 'HTTP-503',
        code: 'service_unavailable',
      }),
    );
    renderBook();

    const menu = await openRowMenu('APT-3001');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Approve/ }));

    expect(
      await screen.findByText(
        'Your schedule is being changed right now. Try again in a moment.',
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('marks a slot completed through the confirmation dialog', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ status: 'scheduled', allowedActions: ['complete', 'cancel'] }),
    ]);
    const run = vi
      .spyOn(appointmentService, 'runAction')
      .mockResolvedValue(appointment({ status: 'completed', allowedActions: [] }));
    renderBook();

    const menu = await openRowMenu('APT-3001');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Mark completed/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Mark completed' }, LOAD));

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('APT-3001', { kind: 'complete' });
    });
  });
});

async function reviewProposal(dialog: HTMLElement) {
  // Enabled once the clinic's zone has loaded: a time is only sent as an
  // instant read in that zone.
  const review = within(dialog).getByRole('button', { name: 'Review proposal' });
  await waitFor(() => {
    expect(review).toBeEnabled();
  }, LOAD);
  await userEvent.click(review);
}

describe('AppointmentsPage — proposing other times', () => {
  const slotButtons = (dialog: HTMLElement) =>
    within(dialog)
      .getAllByRole('button', { name: /^\d{2}:\d{2}$/ })
      .filter((button) => !(button as HTMLButtonElement).disabled);

  it('sends the chosen alternatives as one proposal, and confirms only once it answers', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ allowedActions: ['approve', 'reject', 'propose-slots'] }),
    ]);
    const run = vi
      .spyOn(appointmentService, 'runAction')
      .mockResolvedValue(appointment({ status: 'awaiting-patient', allowedActions: ['cancel'] }));
    renderBook();

    const menu = await openRowMenu('APT-3001');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Propose other times/ }));

    const dialog = await screen.findByRole('dialog', { name: /Propose other times/ }, LOAD);
    const review = within(dialog).getByRole('button', { name: 'Review proposal' });
    expect(review).toBeDisabled();

    const [first, second] = slotButtons(dialog);
    if (first === undefined || second === undefined) throw new Error('no free slots to pick');
    await userEvent.click(first);
    await userEvent.click(second);
    expect(within(dialog).getByText('Proposed times (2 of 3)')).toBeInTheDocument();

    await reviewProposal(dialog);
    await userEvent.click(await screen.findByRole('button', { name: 'Send proposal' }, LOAD));

    await waitFor(() => {
      expect(run).toHaveBeenCalledWith('APT-3001', {
        kind: 'propose-slots',
        slots: [expect.any(String), expect.any(String)],
        reason: '',
      });
    });
    expect(
      // The patient's name travels first-strong isolated (FSI … PDI).
      await screen.findByText('Proposed 2 times to ⁨Omar Farouk⁩', undefined, LOAD),
    ).toBeInTheDocument();
  });

  it('stops at three alternatives, the most one proposal may carry', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ allowedActions: ['propose-slots'] }),
    ]);
    renderBook();

    const menu = await openRowMenu('APT-3001');
    await userEvent.click(within(menu).getByRole('menuitem', { name: /Propose other times/ }));
    const dialog = await screen.findByRole('dialog', { name: /Propose other times/ }, LOAD);

    for (const button of slotButtons(dialog).slice(0, 3)) await userEvent.click(button);

    expect(within(dialog).getByText('Proposed times (3 of 3)')).toBeInTheDocument();
    // Every slot not already chosen is now unavailable.
    expect(slotButtons(dialog)).toHaveLength(3);
  });

  it('opens empty for the next request after a proposal is sent', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ allowedActions: ['propose-slots'] }),
      appointment({
        id: 'APT-3002',
        patient: { ...appointment().patient, id: 'PT-1005', name: 'Mona Adel' },
        allowedActions: ['propose-slots'],
      }),
    ]);
    vi.spyOn(appointmentService, 'runAction').mockResolvedValue(
      appointment({ status: 'awaiting-patient', allowedActions: [] }),
    );
    renderBook();

    await userEvent.click(
      within(await openRowMenu('APT-3001')).getByRole('menuitem', { name: /Propose other times/ }),
    );
    const first = await screen.findByRole('dialog', { name: /APT-3001/ }, LOAD);
    const [slot] = slotButtons(first);
    if (slot === undefined) throw new Error('no free slot to pick');
    await userEvent.click(slot);
    await reviewProposal(first);
    await userEvent.click(await screen.findByRole('button', { name: 'Send proposal' }, LOAD));
    await screen.findByText('Proposed 1 time to ⁨Omar Farouk⁩', undefined, LOAD);

    await userEvent.click(
      within(await openRowMenu('APT-3002')).getByRole('menuitem', { name: /Propose other times/ }),
    );
    const second = await screen.findByRole('dialog', { name: /APT-3002/ }, LOAD);
    expect(within(second).getByText('Proposed times (0 of 3)')).toBeInTheDocument();
  });

  it('is not offered where the server does not allow it', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ allowedActions: ['approve', 'reject'] }),
    ]);
    renderBook();

    const menu = await openRowMenu('APT-3001');
    expect(
      within(menu).queryByRole('menuitem', { name: /Propose other times/ }),
    ).not.toBeInTheDocument();
  });
});

describe('AppointmentsPage — a link to one appointment', () => {
  const NOT_IN_BOOK = 'This appointment is not in your book';

  it('opens the drawer for an appointment the book holds, with no notice', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    renderBook('/doctor/appointments/APT-3001');

    expect(await screen.findByRole('dialog', undefined, LOAD)).toBeInTheDocument();
    expect(screen.queryByText(NOT_IN_BOOK)).not.toBeInTheDocument();
  });

  it('says so when the link names an appointment the book does not hold', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    renderBook('/doctor/appointments/APT-9999');

    expect(await screen.findByText(NOT_IN_BOOK, undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText(/No appointment APT-9999 is visible to you/)).toBeInTheDocument();
    // The book itself is still there to work from.
    expect(screen.getByText('APT-3001')).toBeInTheDocument();
  });

  it('clears the notice and the stale id when dismissed', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    const user = userEvent.setup();
    renderBook('/doctor/appointments/APT-9999');

    const notice =
      (await screen.findByText(NOT_IN_BOOK, undefined, LOAD)).closest('[role]') ?? document.body;
    await user.click(within(notice as HTMLElement).getByRole('button', { name: /dismiss/i }));

    await waitFor(() => {
      expect(screen.queryByText(NOT_IN_BOOK)).not.toBeInTheDocument();
    });
  });

  it('does not call a failed load a missing appointment', async () => {
    vi.spyOn(appointmentService, 'listAppointments').mockRejectedValue(
      Object.assign(new Error('API error: server'), { kind: 'server' }),
    );
    renderBook('/doctor/appointments/APT-9999');

    expect(
      await screen.findByText("Couldn't load appointments", undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByText(NOT_IN_BOOK)).not.toBeInTheDocument();
  });
});

/**
 * The clinic's clock (`clinicTimezone`, BR-DEC-005). Kiritimati is UTC+14 with
 * no daylight saving, so no CI machine's zone can make these pass by accident:
 * a time picked or shown in the browser's zone would be off by at least a day
 * of hours.
 */
describe('AppointmentsPage — the clinic’s time zone', () => {
  const ZONE = 'Pacific/Kiritimati';
  const CLINIC: WeeklyAvailability = {
    week: WEEKDAYS.map((weekday) => ({ weekday, open: false, windows: [], breaks: [] })),
    defaultDurationMin: 30,
    bufferMin: 0,
    clinicTimezone: ZONE,
  };

  it('shows an appointment at the clinic’s time', async () => {
    vi.spyOn(availabilityService, 'get').mockResolvedValue(CLINIC);
    // 08:00 UTC is 22:00 the same day in Kiritimati.
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([appointment()]);
    renderBook();

    expect(await screen.findByText(/22:00/, undefined, LOAD)).toBeInTheDocument();
  });

  it('exports each row on its own hospital clock, with the zone as its own column (#101)', async () => {
    vi.spyOn(availabilityService, 'get').mockResolvedValue(CLINIC);
    // 08:00 UTC: 12:00 in Dubai (UTC+4), 22:00 on the clinic's (Kiritimati) clock.
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ id: 'APT-4001', timeZone: 'Asia/Dubai' }),
      appointment({ id: 'APT-4002', dateTime: '2099-10-09T08:30:00.000Z' }),
    ]);
    vi.mocked(runExport).mockClear();
    renderBook();

    await screen.findByText(/12:00/, undefined, LOAD);
    await userEvent.click(screen.getByRole('button', { name: 'Export' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Export as CSV' }));

    expect(runExport).toHaveBeenCalledTimes(1);
    const dataset = vi.mocked(runExport).mock.calls[0]?.[1];
    expect(dataset?.columns.slice(3, 5)).toEqual(['Date & time', 'Time zone']);
    const byId = new Map(dataset?.rows.map((row) => [row[0], row]));
    expect(byId.get('APT-4001')?.slice(3, 5)).toEqual(['Oct 9, 2099 12:00', 'Asia/Dubai']);
    expect(byId.get('APT-4002')?.slice(3, 5)).toEqual(['Oct 9, 2099 22:30', ZONE]);
  });

  it('opens on tomorrow by the clinic’s clock and blocks the slot a booking holds on it', async () => {
    vi.spyOn(availabilityService, 'get').mockResolvedValue(CLINIC);
    // Seeded busy slots off, so the only unavailable chip is the real booking.
    const capabilities = appointmentService.capabilities;
    Object.defineProperty(appointmentService, 'capabilities', {
      value: { ...capabilities, simulatedBusySlots: false },
      configurable: true,
    });
    try {
      const tomorrow = addDays(clinicToday(new Date(), ZONE), 1);
      const held = instantForWallClock(tomorrow, '10:00', ZONE);
      if (held === null) throw new Error('no such wall time');
      vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
        appointment({ status: 'confirmed', allowedActions: ['reschedule'] }),
        appointment({
          id: 'APT-3002',
          status: 'confirmed',
          dateTime: held.toISOString(),
          allowedActions: [],
        }),
      ]);
      renderBook();

      await userEvent.click(
        within(await openRowMenu('APT-3001')).getByRole('menuitem', { name: /Reschedule/ }),
      );
      const dialog = await screen.findByRole('dialog', { name: /Reschedule APT-3001/ }, LOAD);
      await waitFor(() => {
        expect(within(dialog).getByLabelText<HTMLInputElement>('New date').value).toBe(tomorrow);
      }, LOAD);
      // The earliest date offered is the clinic's today, not the device's (PR #99 residual).
      expect(within(dialog).getByLabelText<HTMLInputElement>('New date').min).toBe(
        clinicToday(new Date(), ZONE),
      );
      await waitFor(() => {
        const blocked = within(dialog)
          .getAllByRole('button', { name: /^\d{2}:\d{2}$/ })
          .filter((button) => (button as HTMLButtonElement).disabled)
          .map((button) => button.textContent?.trim());
        expect(blocked).toEqual(['10:00']);
      }, LOAD);
    } finally {
      Object.defineProperty(appointmentService, 'capabilities', {
        value: capabilities,
        configurable: true,
      });
    }
  });

  it('reschedules to a picked slot as that time on the clinic’s clock', async () => {
    vi.spyOn(availabilityService, 'get').mockResolvedValue(CLINIC);
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ status: 'confirmed', allowedActions: ['reschedule'] }),
    ]);
    const run = vi
      .spyOn(appointmentService, 'runAction')
      .mockResolvedValue(appointment({ status: 'rescheduled', allowedActions: [] }));
    renderBook();

    await userEvent.click(
      within(await openRowMenu('APT-3001')).getByRole('menuitem', { name: /Reschedule/ }),
    );
    const dialog = await screen.findByRole('dialog', { name: /Reschedule APT-3001/ }, LOAD);
    const date = within(dialog).getByLabelText<HTMLInputElement>('New date').value;
    const slot = within(dialog)
      .getAllByRole('button', { name: /^\d{2}:\d{2}$/ })
      .find((button) => !(button as HTMLButtonElement).disabled);
    if (slot === undefined) throw new Error('no free slot to pick');
    const time = (slot.textContent ?? '').trim();
    await userEvent.click(slot);
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'Clinic closed');
    const review = within(dialog).getByRole('button', { name: 'Review new time' });
    await waitFor(() => {
      expect(review).toBeEnabled();
    }, LOAD);
    await userEvent.click(review);
    await userEvent.click(
      await screen.findByRole('button', { name: 'Reschedule appointment' }, LOAD),
    );

    await waitFor(() => {
      expect(run).toHaveBeenCalled();
    });
    const command = run.mock.calls[0]?.[1] as { kind: string; dateTime: string };
    expect(command.kind).toBe('reschedule');
    const read = wallClockIn(new Date(command.dateTime), ZONE);
    expect(read.date).toBe(date);
    const hh = String(Math.floor(read.minutes / 60)).padStart(2, '0');
    const mm = String(read.minutes % 60).padStart(2, '0');
    expect(`${hh}:${mm}`).toBe(time);
    expect(await screen.findByText('APT-3001 rescheduled', undefined, LOAD)).toBeInTheDocument();
  });

  it('proposes a picked slot as that time on the clinic’s clock', async () => {
    vi.spyOn(availabilityService, 'get').mockResolvedValue(CLINIC);
    vi.spyOn(appointmentService, 'listAppointments').mockResolvedValue([
      appointment({ allowedActions: ['propose-slots'] }),
    ]);
    const run = vi
      .spyOn(appointmentService, 'runAction')
      .mockResolvedValue(appointment({ status: 'awaiting-patient', allowedActions: [] }));
    renderBook();

    await userEvent.click(
      within(await openRowMenu('APT-3001')).getByRole('menuitem', { name: /Propose other times/ }),
    );
    const dialog = await screen.findByRole('dialog', { name: /Propose other times/ }, LOAD);
    const date = within(dialog).getByLabelText<HTMLInputElement>('Date').value;
    const slot = within(dialog)
      .getAllByRole('button', { name: /^\d{2}:\d{2}$/ })
      .find((button) => !(button as HTMLButtonElement).disabled);
    if (slot === undefined) throw new Error('no free slot to pick');
    const time = slot.textContent ?? '';
    await userEvent.click(slot);
    await reviewProposal(dialog);
    await userEvent.click(await screen.findByRole('button', { name: 'Send proposal' }, LOAD));

    await waitFor(() => {
      expect(run).toHaveBeenCalled();
    });
    const command = run.mock.calls[0]?.[1] as { slots: readonly string[] };
    const [sent] = command.slots;
    if (sent === undefined) throw new Error('no slot sent');
    const read = wallClockIn(new Date(sent), ZONE);
    expect(read.date).toBe(date);
    expect(
      String(Math.floor(read.minutes / 60)).padStart(2, '0') +
        ':' +
        String(read.minutes % 60).padStart(2, '0'),
    ).toBe(time.trim());
  });
});
