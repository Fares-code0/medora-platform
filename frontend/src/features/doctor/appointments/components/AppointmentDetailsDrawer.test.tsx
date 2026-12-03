import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { MOCK_APPOINTMENTS } from '../model/mock-data';
import type { RescheduleRequest } from '../model/reschedule-request-service';
import type { Appointment } from '../model/types';
import { appointmentService } from '../service';

import { AppointmentDetailsDrawer } from './AppointmentDetailsDrawer';

/**
 * The appointment drawer's server-supplied context: the patient's open
 * reschedule request from `GET /appointments/:id` (#94), and the hospital and
 * zone provenance the list row carries (#101).
 */

const LOAD = { timeout: 10_000 };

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
});

// Asia/Riyadh is a fixed UTC+3 with no DST, so every tzdata agrees in 2099.
const APPOINTMENT: Appointment = {
  ...(MOCK_APPOINTMENTS[0] as Appointment),
  id: 'APT-7001',
  dateTime: '2099-10-05T06:00:00.000Z',
  status: 'confirmed',
  timeZone: 'Asia/Riyadh',
  timeZoneSource: 'hospital',
  hospital: { id: 'H-1', name: 'Riyadh North' },
};

const PENDING: RescheduleRequest = {
  id: 'rr-1',
  appointmentId: 'APT-7001',
  status: 'pending',
  requestedSlot: { id: 'slot-1', startsAt: '2099-10-07T21:30:00.000Z', durationMin: 30 },
  note: 'Evenings only, please',
  decisionReason: null,
  createdAt: '2099-10-04T05:15:00.000Z',
  decidedAt: null,
};

function renderDrawer(appointment: Appointment = APPOINTMENT, timeZone: string | null = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AppointmentDetailsDrawer
          appointment={appointment}
          open
          onClose={vi.fn()}
          onAction={vi.fn()}
          actionPending={false}
          timeZone={timeZone}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function section() {
  return screen.getByRole('heading', { name: 'Reschedule request' }).closest('section')!;
}

describe('pending reschedule request (#94)', () => {
  it('shows the requested slot and when the request was filed, in the hospital zone', async () => {
    const get = vi
      .spyOn(appointmentService, 'getAppointment')
      .mockResolvedValue({ appointment: APPOINTMENT, pendingRescheduleRequest: PENDING });
    renderDrawer();

    // 21:30Z on 7 Oct is 00:30 on 8 Oct in Riyadh (UTC+3).
    expect(await screen.findByText(/Oct 8, 2099 00:30 · 30 min/, undefined, LOAD)).toBeVisible();
    // Filed 05:15Z → 08:15 Riyadh.
    expect(within(section()).getByText('Oct 4, 2099 08:15')).toBeInTheDocument();
    expect(within(section()).getByText('Evenings only, please')).toHaveAttribute('dir', 'auto');
    expect(
      within(section()).getByRole('link', { name: 'Review in reschedule requests' }),
    ).toHaveAttribute('href', '/doctor/appointments/reschedule-requests');
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('APT-7001');
  });

  it('says plainly when there is no open request', async () => {
    vi.spyOn(appointmentService, 'getAppointment').mockResolvedValue({
      appointment: APPOINTMENT,
      pendingRescheduleRequest: null,
    });
    renderDrawer();

    expect(
      await screen.findByText(
        'The patient has not asked to move this appointment.',
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('shows a loading state while the detail is read', () => {
    vi.spyOn(appointmentService, 'getAppointment').mockReturnValue(new Promise(() => {}));
    renderDrawer();

    expect(screen.getByLabelText('Loading the reschedule request')).toHaveAttribute(
      'aria-busy',
      'true',
    );
  });

  it('reports a failed read with a retry, and recovers', async () => {
    const get = vi
      .spyOn(appointmentService, 'getAppointment')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'server', ref: 'HTTP-500' }));
    renderDrawer();

    expect(
      await screen.findByText("Couldn't check for a reschedule request", undefined, LOAD),
    ).toBeInTheDocument();
    get.mockResolvedValue({ appointment: APPOINTMENT, pendingRescheduleRequest: PENDING });
    await userEvent.click(within(section()).getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Oct 8, 2099 00:30/, undefined, LOAD)).toBeInTheDocument();
  });

  it.each([
    ['forbidden', "Your account can't view this appointment's reschedule requests."],
    ['not_found', 'This appointment is no longer in your book.'],
  ])('shows %s as a refusal, with no retry', async (kind, message) => {
    vi.spyOn(appointmentService, 'getAppointment').mockRejectedValue(
      Object.assign(new Error('x'), { kind }),
    );
    renderDrawer();

    expect(await screen.findByText(message, undefined, LOAD)).toBeInTheDocument();
    expect(within(section()).queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('keeps no patient identifier the list row does not already hold', async () => {
    vi.spyOn(appointmentService, 'getAppointment').mockResolvedValue({
      appointment: APPOINTMENT,
      pendingRescheduleRequest: PENDING,
    });
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    renderDrawer();

    await screen.findByText(/Oct 8, 2099 00:30/, undefined, LOAD);
    // Nothing from the detail read is written to browser storage.
    const written = setItem.mock.calls.map(([, value]) => String(value)).join('\n');
    expect(written).not.toContain(APPOINTMENT.patient.mrn);
    expect(written).not.toContain(APPOINTMENT.patient.phone);
    expect(written).not.toContain(PENDING.id);
  });
});

describe('hospital and zone provenance (#101)', () => {
  function stubNoRequest() {
    vi.spyOn(appointmentService, 'getAppointment').mockResolvedValue({
      appointment: APPOINTMENT,
      pendingRescheduleRequest: null,
    });
  }

  it("names the appointment's hospital as the server sends it", async () => {
    stubNoRequest();
    renderDrawer();

    const name = await screen.findByText('Riyadh North', undefined, LOAD);
    expect(name.tagName).toBe('BDI');
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('shows its time on its own hospital clock, not the clinic zone', async () => {
    stubNoRequest();
    // The clinic zone (Kiritimati, UTC+14) would put 06:00Z at 20:00.
    renderDrawer(APPOINTMENT, 'Pacific/Kiritimati');

    expect(await screen.findByText(/^09:00/, undefined, LOAD)).toBeInTheDocument();
    expect(screen.queryByText(/^20:00/)).toBeNull();
  });

  it('says when its times are on the platform fallback clock', async () => {
    stubNoRequest();
    renderDrawer({
      ...APPOINTMENT,
      timeZone: 'Asia/Riyadh',
      timeZoneSource: 'platform_fallback',
      hospital: null,
    });

    expect(await screen.findByRole('note', undefined, LOAD)).toHaveTextContent(
      /platform's default time zone \(.*Asia\/Riyadh.*\)/,
    );
    // No hospital is invented for a row the server says has none.
    expect(screen.getByText('No hospital recorded')).toBeInTheDocument();
    expect(screen.queryByText('Riyadh North')).toBeNull();
  });

  it('leaves the hospital out when the server did not send the field', async () => {
    stubNoRequest();
    const legacy: Appointment = { ...APPOINTMENT };
    delete (legacy as { hospital?: unknown }).hospital;
    delete (legacy as { timeZoneSource?: unknown }).timeZoneSource;
    renderDrawer(legacy);

    await waitFor(() => expect(screen.queryByText('Hospital')).toBeNull());
    expect(screen.queryByText('No hospital recorded')).toBeNull();
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('title', () => {
  it('isolates the Latin reference left-to-right inside the translated title', async () => {
    vi.spyOn(appointmentService, 'getAppointment').mockResolvedValue({
      appointment: APPOINTMENT,
      pendingRescheduleRequest: null,
    });
    renderDrawer();

    const dialog = await screen.findByRole('dialog', { name: /APT-7001/ }, LOAD);
    expect(within(dialog).getByText('Appointment ⁦APT-7001⁩')).toBeInTheDocument();
  });
});
