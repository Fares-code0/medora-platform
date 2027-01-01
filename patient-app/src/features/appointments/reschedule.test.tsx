import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { ScrollView, StyleSheet } from 'react-native';

import type { AppointmentsStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import { describeCancelledReason } from './cancel-reasons';
import type {
  AppointmentDetail,
  BookableSlot,
  RescheduleRequest,
  RescheduleRequestStatus,
} from './model/types';
import { AppointmentDetailScreen } from './screens/AppointmentDetailScreen';
import { RescheduleRequestScreen } from './screens/RescheduleRequestScreen';
import { appointmentService } from './service';

/**
 * The reschedule REQUEST workflow (ADR-049): ask, see the status, withdraw.
 * The words that matter are asserted: the appointment stays booked until
 * the hospital approves, and the requested time is not held.
 */

const HOSPITAL = { id: 'HOS-1', name: 'Medora Central', timezone: 'Asia/Amman' };

function request(
  status: RescheduleRequestStatus = 'pending',
  overrides: Partial<RescheduleRequest> = {},
): RescheduleRequest {
  return {
    id: 'RR-1',
    appointmentId: 'APT-1',
    status,
    requestedSlot: { id: 'SL-2', startsAt: '2026-10-05T09:00:00.000Z', durationMin: 30 },
    note: null,
    decisionReason: null,
    createdAt: '2026-09-20T09:00:00.000Z',
    decidedAt: null,
    ...overrides,
  };
}

function detail(overrides: Partial<AppointmentDetail> = {}): AppointmentDetail {
  return {
    id: 'APT-1',
    startsAt: '2026-10-01T09:30:00.000Z',
    durationMin: 30,
    status: 'confirmed',
    priority: 'normal',
    doctor: {
      id: 'DR-1',
      fullName: 'Layla Haddad',
      title: 'Dr',
      specialty: 'Cardiology',
      photoUrl: null,
    },
    departmentName: 'Cardiology',
    visitType: 'Follow-up',
    reason: 'Review',
    notes: null,
    cancelledReason: null,
    clinicTimezone: 'Asia/Amman',
    hospital: HOSPITAL,
    availableActions: ['cancel', 'reschedule'],
    pendingRescheduleRequest: null,
    events: [],
    ...overrides,
  };
}

function slot(id: string, hours: number, hospital = HOSPITAL): BookableSlot {
  return {
    id,
    startsAt: new Date(Date.now() + hours * 3_600_000).toISOString(),
    durationMin: 30,
    hospital,
  };
}

function conflict(code: string) {
  return Object.assign(new Error('API error: conflict'), {
    kind: 'conflict' as const,
    code,
    detail: 'detail',
  });
}

afterEach(() => jest.restoreAllMocks());

function props<T extends 'AppointmentDetail' | 'RescheduleRequest'>(name: T) {
  return {
    navigation: { navigate: jest.fn(), goBack: jest.fn(), isFocused: jest.fn(() => true) },
    route: { key: 'k', name, params: { appointmentId: 'APT-1' } },
  } as unknown as NativeStackScreenProps<AppointmentsStackParamList, T>;
}

describe('the request screen', () => {
  function setup(slots: BookableSlot[], appointment = detail()) {
    jest.spyOn(appointmentService, 'getById').mockResolvedValue(appointment);
    jest.spyOn(appointmentService, 'listSlots').mockResolvedValue(slots);
    const p = props('RescheduleRequest');
    return { ...renderWithProviders(<RescheduleRequestScreen {...p} />), nav: p.navigation };
  }

  it('says the appointment stays booked and the new time is not held — before anything is sent', async () => {
    const view = setup([slot('SL-2', 48)]);

    const explainer = await view.findByTestId('reschedule-explainer');
    expect(explainer).toBeTruthy();
    expect(
      view.getByText(/stays booked at its current time until the hospital approves/),
    ).toBeTruthy();
    expect(view.getByText(/is not held for you/)).toBeTruthy();
  });

  it('offers only this hospital’s times, and sends the slot with the note', async () => {
    const send = jest.spyOn(appointmentService, 'requestReschedule').mockResolvedValue(request());
    const view = setup([
      slot('SL-2', 48),
      slot('SL-X', 50, { id: 'HOS-9', name: 'Other', timezone: 'Asia/Amman' }),
    ]);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    expect(view.queryByTestId('reschedule-slot-SL-X')).toBeNull();
    fireEvent.changeText(view.getByTestId('reschedule-note'), '  Travelling  ');
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toBe('APT-1');
    expect(send.mock.calls[0]?.[1]).toEqual({ slotId: 'SL-2', note: 'Travelling' });
    expect(send.mock.calls[0]?.[2]).toBeTruthy();
    await waitFor(() => expect(view.nav.goBack).toHaveBeenCalled());
  });

  it('lists the times one per row, one selectable at a time, with no sideways scroll', async () => {
    const view = setup([slot('SL-2', 48), slot('SL-3', 48.5), slot('SL-4', 72)]);
    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));

    const selected = () =>
      view
        .getAllByTestId(/^reschedule-slot-/)
        .map((row) => row.props.accessibilityState.selected as boolean);
    expect(selected()).toEqual([true, false, false]);
    fireEvent.press(view.getByTestId('reschedule-slot-SL-4'));
    expect(selected()).toEqual([false, false, true]);

    for (const list of view.getAllByTestId('reschedule-day-times')) {
      expect(list.props.accessibilityRole).toBe('radiogroup');
      const style = StyleSheet.flatten(list.props.style);
      expect(style.flexDirection ?? 'column').toBe('column');
      expect(style.flexWrap).toBeUndefined();
    }
    for (const row of view.getAllByTestId(/^reschedule-slot-/)) {
      expect(row.props.accessibilityRole).toBe('radio');
      expect(StyleSheet.flatten(row.props.style).minHeight).toBeGreaterThanOrEqual(44);
    }
    expect(
      view.UNSAFE_queryAllByType(ScrollView).filter((node) => node.props.horizontal === true),
    ).toHaveLength(0);
  });

  it('will not send without a chosen time', async () => {
    const view = setup([slot('SL-2', 48)]);
    await view.findByTestId('reschedule-slot-SL-2');
    expect(view.getByTestId('reschedule-submit').props.accessibilityState.disabled).toBe(true);
  });

  it('renders no form when the server no longer offers reschedule', async () => {
    const view = setup([slot('SL-2', 48)], detail({ availableActions: ['cancel'] }));
    expect(await view.findByTestId('reschedule-unavailable')).toBeTruthy();
    expect(view.queryByTestId('reschedule-submit')).toBeNull();
  });

  it('says the request is waiting when its answer was lost but the hospital has it', async () => {
    jest
      .spyOn(appointmentService, 'requestReschedule')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'network' as const }));
    const view = setup([slot('SL-2', 48)]);
    jest.spyOn(appointmentService, 'listRescheduleRequests').mockResolvedValue([request()]);
    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));

    // Filed: the re-read that follows every attempt no longer offers it.
    jest
      .spyOn(appointmentService, 'getById')
      .mockResolvedValue(
        detail({ availableActions: ['cancel'], pendingRescheduleRequest: request() }),
      );
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    expect(await view.findByText('Waiting for the hospital')).toBeTruthy();
    expect(view.getByTestId('reschedule-pending')).toBeTruthy();
    expect(view.queryByTestId('reschedule-unavailable')).toBeNull();
    expect(view.queryByTestId('reschedule-submit')).toBeNull();
    fireEvent.press(view.getByTestId('reschedule-back'));
    expect(view.nav.goBack).toHaveBeenCalledTimes(1);
  });

  it('on a taken time, refreshes the list, clears the pick and keeps the note', async () => {
    const send = jest
      .spyOn(appointmentService, 'requestReschedule')
      .mockRejectedValue(conflict('slot_taken'));
    const view = setup([slot('SL-2', 48)]);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    fireEvent.changeText(view.getByTestId('reschedule-note'), 'Keep me');
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    expect(await view.findByText(/Someone else booked that time/)).toBeTruthy();
    expect(send).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('reschedule-note').props.value).toBe('Keep me');
    expect(view.getByTestId('reschedule-submit').props.accessibilityState.disabled).toBe(true);
  });

  it('says a request is already open on 409 reschedule_request_pending', async () => {
    jest
      .spyOn(appointmentService, 'requestReschedule')
      .mockRejectedValue(conflict('reschedule_request_pending'));
    const view = setup([slot('SL-2', 48)]);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    expect(await view.findByText(/already have a reschedule request waiting/)).toBeTruthy();
  });

  it('keeps the form on a dropped connection and retries under the same key', async () => {
    const send = jest
      .spyOn(appointmentService, 'requestReschedule')
      .mockRejectedValueOnce(Object.assign(new Error('x'), { kind: 'network' as const }))
      .mockResolvedValueOnce(request());
    const view = setup([slot('SL-2', 48)]);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });
    expect(await view.findByText(/could not be reached/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[2]).toBe(send.mock.calls[0]?.[2]);
  });

  it('treats an attempt the server already applied as sent (409 idempotency_request_committed)', async () => {
    jest
      .spyOn(appointmentService, 'requestReschedule')
      .mockRejectedValue(conflict('idempotency_request_committed'));
    const view = setup([slot('SL-2', 48)]);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    await waitFor(() => expect(view.nav.goBack).toHaveBeenCalled());
    expect(view.queryByTestId('reschedule-failure')).toBeNull();
  });

  it('keeps the key while the first attempt is still being processed', async () => {
    const send = jest
      .spyOn(appointmentService, 'requestReschedule')
      .mockRejectedValueOnce(conflict('idempotency_request_in_progress'))
      .mockResolvedValueOnce(request());
    const view = setup([slot('SL-2', 48)]);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });
    expect(await view.findByText(/still being processed/)).toBeTruthy();
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });

    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]?.[2]).toBe(send.mock.calls[0]?.[2]);
  });

  it("says the times are the hospital's when the phone is in another zone (#41)", async () => {
    const zone = 'Pacific/Kiritimati';
    const view = setup(
      [slot('SL-2', 48, { ...HOSPITAL, timezone: zone })],
      detail({ clinicTimezone: zone, hospital: { ...HOSPITAL, timezone: zone } }),
    );
    expect(await view.findByTestId('reschedule-zone')).toBeTruthy();
  });
});

describe('status on the appointment detail', () => {
  function renderDetail(appointment: AppointmentDetail, history: RescheduleRequest[] = []) {
    jest.spyOn(appointmentService, 'getById').mockResolvedValue(appointment);
    jest.spyOn(appointmentService, 'listRescheduleRequests').mockResolvedValue(history);
    return renderWithProviders(<AppointmentDetailScreen {...props('AppointmentDetail')} />);
  }

  it('shows a pending request with the stays-booked and not-held sentences', async () => {
    const view = renderDetail(
      detail({ pendingRescheduleRequest: request(), availableActions: ['cancel'] }),
    );

    expect(await view.findByTestId('reschedule-pending')).toBeTruthy();
    expect(view.getByTestId('reschedule-pending-status')).toBeTruthy();
    expect(view.getByText('Waiting for the hospital')).toBeTruthy();
    expect(view.getByText(/stays booked at its current time/)).toBeTruthy();
    expect(view.getByText(/not held for you/)).toBeTruthy();
    // The server stopped offering reschedule; there is no second ask.
    expect(view.queryByTestId('appointment-reschedule')).toBeNull();
  });

  it.each([
    ['approved', 'Approved'],
    ['rejected', 'Not approved'],
    ['withdrawn', 'Withdrawn'],
    ['superseded', 'No longer needed'],
  ] as const)('renders a %s request in the history', async (status, label) => {
    const view = renderDetail(detail(), [
      request(status, {
        id: 'RR-9',
        decisionReason: status === 'rejected' ? 'Doctor is away' : null,
      }),
    ]);

    expect(await view.findByTestId('reschedule-history-RR-9')).toBeTruthy();
    expect(view.getByText(label)).toBeTruthy();
    if (status === 'rejected') expect(view.getByText(/Doctor is away/)).toBeTruthy();
  });

  it('withdraws through a confirmation, once', async () => {
    const withdraw = jest
      .spyOn(appointmentService, 'withdrawRescheduleRequest')
      .mockResolvedValue(request('withdrawn'));
    const view = renderDetail(detail({ pendingRescheduleRequest: request() }));

    fireEvent.press(await view.findByTestId('reschedule-withdraw'));
    expect(withdraw).not.toHaveBeenCalled();
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-withdraw-sheet-confirm'));
    });

    expect(withdraw).toHaveBeenCalledWith('RR-1');
    expect(await view.findByText('Request withdrawn')).toBeTruthy();
  });

  it('says the request is no longer available when the withdraw answers 404 (R-22)', async () => {
    jest
      .spyOn(appointmentService, 'withdrawRescheduleRequest')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'not_found' as const }));
    const view = renderDetail(detail({ pendingRescheduleRequest: request() }));

    fireEvent.press(await view.findByTestId('reschedule-withdraw'));
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-withdraw-sheet-confirm'));
    });

    expect(await view.findByText(/no longer available/)).toBeTruthy();
    expect(view.queryByText(/Someone else booked that time/)).toBeNull();
  });

  it("renders a lapsed request as Expired, not as the hospital's words (D7, #97)", async () => {
    // The server stores a lapsed request as `superseded` with the marker
    // `decisionReason: 'expired'` — its own marker, not a hospital note.
    const view = renderDetail(detail(), [
      request('superseded', { id: 'RR-9', decisionReason: 'expired' }),
    ]);

    expect(await view.findByTestId('reschedule-history-RR-9')).toBeTruthy();
    expect(view.getByText('Expired')).toBeTruthy();
    expect(view.queryByText('No longer needed')).toBeNull();
    expect(view.queryByText(/The hospital said/)).toBeNull();
  });

  it('says the request expired when the withdraw answers 409 request_expired (#97)', async () => {
    jest
      .spyOn(appointmentService, 'withdrawRescheduleRequest')
      .mockRejectedValue(conflict('request_expired'));
    const view = renderDetail(detail({ pendingRescheduleRequest: request() }));

    fireEvent.press(await view.findByTestId('reschedule-withdraw'));
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-withdraw-sheet-confirm'));
    });

    expect(await view.findByText(/This request expired before the hospital decided/)).toBeTruthy();
    expect(view.queryByText(/changed while you were working on it/)).toBeNull();
  });

  it('offers the reschedule button only because availableActions says so', async () => {
    const view = renderDetail(detail());
    expect(await view.findByTestId('appointment-reschedule')).toBeTruthy();
    fireEvent.press(view.getByTestId('appointment-reschedule'));
  });

  it('shows the hospital', async () => {
    const view = renderDetail(detail());
    expect((await view.findByTestId('appointment-hospital')).props.children).toBe('Medora Central');
  });
});

describe('describing a stored cancellation reason', () => {
  const t = (key: string) => (key.endsWith('transport') ? 'I cannot get there' : key);
  it('localizes a patient code and keeps the note', () => {
    expect(describeCancelledReason('patient:transport Car broke', t)).toBe(
      'I cannot get there — Car broke',
    );
    expect(describeCancelledReason('patient:transport', t)).toBe('I cannot get there');
  });
  it('returns nothing for anything else — it may be staff-typed (R-06)', () => {
    expect(describeCancelledReason('Cancelled by the clinic', t)).toBeNull();
    expect(describeCancelledReason('patient:unknown_code', t)).toBeNull();
  });
});

describe('a connection that is still down after the attempt', () => {
  it('keeps the form, the reason it failed and the same key for the retry', async () => {
    const offline = Object.assign(new Error('x'), { kind: 'network' as const });
    jest
      .spyOn(appointmentService, 'getById')
      .mockResolvedValueOnce(detail())
      .mockRejectedValue(offline);
    jest.spyOn(appointmentService, 'listSlots').mockResolvedValue([slot('SL-2', 48)]);
    const send = jest.spyOn(appointmentService, 'requestReschedule').mockRejectedValue(offline);
    const view = renderWithProviders(<RescheduleRequestScreen {...props('RescheduleRequest')} />);

    fireEvent.press(await view.findByTestId('reschedule-slot-SL-2'));
    fireEvent.changeText(view.getByTestId('reschedule-note'), 'Mornings suit me');
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });
    await act(async () => undefined);

    expect(view.getByTestId('reschedule-failure')).toBeTruthy();
    expect(view.getByTestId('reschedule-note').props.value).toBe('Mornings suit me');
    await act(async () => {
      fireEvent.press(view.getByTestId('reschedule-submit'));
    });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]?.[2]).toBe(send.mock.calls[0]?.[2]);
  });
});
