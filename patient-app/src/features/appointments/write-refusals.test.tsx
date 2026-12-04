import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import { normalizeHttpError } from '@/api/errors';
import type { RootStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';
import { formatTime, startOfDayIn } from '@/utils/datetime';

import { BookingFlow } from './booking/BookingFlow';
import { ActionFailureCard } from './components/ActionFailureCard';
import { AppointmentActions } from './components/AppointmentActions';
import { classifyActionError } from './errors';
import { resetAppointmentFixtures } from './fixtures/appointment-fixtures';
import type { AppointmentDetail } from './model/types';
import { appointmentService } from './service';

/**
 * The refusals a write can meet that `booking-recovery` and
 * `action-recovery` did not cover: a 429 (issue #97), a 503 while the
 * schedule is locked, a 422 `slot_not_eligible` — plus the rule that the
 * server's English `detail` is not shown under Arabic copy, and the
 * booking flow's days and times in the clinic's zone.
 */

const Stack = createNativeStackNavigator<RootStackParamList>();

function TabsStub() {
  return <RNText testID="tabs-stub">tabs</RNText>;
}

let queryClient: QueryClient | null = null;

function renderBooking() {
  const rendered = renderWithProviders(
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="Booking" component={BookingFlow} />
        <Stack.Screen name="Tabs" component={TabsStub} />
      </Stack.Navigator>
    </NavigationContainer>,
  );
  queryClient = rendered.queryClient;
  return rendered;
}

function disabled(testID: string): boolean {
  return screen.getByTestId(testID).props.accessibilityState?.disabled === true;
}

function apiError(kind: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`API error: ${kind}`), { kind, ...extra });
}

/** A real 429 as the server sends it, through the real normaliser. */
function tooMany(retryAfter: string) {
  return normalizeHttpError(
    new Response(JSON.stringify({ code: 'rate_limited', retryAfterSeconds: Number(retryAfter) }), {
      status: 429,
      headers: { 'Content-Type': 'application/json', 'Retry-After': retryAfter },
    }),
  );
}

async function walkToConfirm(reason = 'Ongoing chest pain') {
  fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
  fireEvent.press(await screen.findByTestId('booking-to-time'));
  fireEvent.press((await screen.findAllByTestId(/^booking-slot-/))[0]);
  fireEvent.press(screen.getByTestId('booking-to-reason'));
  fireEvent.changeText(await screen.findByTestId('booking-reason'), reason);
  fireEvent.press(screen.getByTestId('booking-to-confirm'));
  await screen.findByTestId('booking-submit');
}

beforeEach(() => resetAppointmentFixtures());
afterEach(() => {
  jest.restoreAllMocks();
  queryClient?.unmount();
  queryClient?.clear();
  queryClient = null;
});

describe('classifyActionError', () => {
  it('reads a 429 with its wait, and without one', async () => {
    const limited = classifyActionError(await tooMany('20'));
    expect(limited).toMatchObject({
      kind: 'rate_limited',
      messageKey: 'appointment.error.rateLimited',
      messageParams: { seconds: 20 },
      retryAfterSeconds: 20,
    });
    expect(classifyActionError(apiError('rate_limited', { retryAfterSeconds: 0 }))).toMatchObject({
      kind: 'rate_limited',
      messageKey: 'appointment.error.rateLimitedNoWait',
      retryAfterSeconds: null,
    });
  });

  it('reads 503 service_unavailable as busy, not generic', () => {
    const busy = classifyActionError(
      apiError('server', { code: 'service_unavailable', status: 503, ref: 'r' }),
    );
    expect(busy).toMatchObject({ kind: 'busy', messageKey: 'appointment.error.busy' });
  });

  it('reads 422 slot_not_eligible as its own message', () => {
    expect(
      classifyActionError(apiError('validation', { code: 'slot_not_eligible', fieldErrors: {} })),
    ).toMatchObject({ kind: 'slot_not_eligible', messageKey: 'appointment.error.slotNotEligible' });
  });
});

describe('a 409 without a detail', () => {
  it('carries no invented English sentence', async () => {
    const error = await normalizeHttpError(
      new Response(JSON.stringify({ code: 'conflict' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    expect(error).toMatchObject({ kind: 'conflict', detail: '' });
    expect(classifyActionError(error).detail).toBeNull();
  });
});

describe("the server's detail", () => {
  const failure = classifyActionError(
    apiError('validation', {
      code: 'insurance_not_covered',
      fieldErrors: {},
      detail: 'Plan X is not accepted at this hospital.',
    }),
  );

  it('is shown under the message in English', () => {
    renderWithProviders(<ActionFailureCard failure={failure} testID="f" />);
    expect(screen.getByTestId('f-detail')).toBeTruthy();
  });

  it('is NOT shown in Arabic — the translated message stands alone', () => {
    renderWithProviders(<ActionFailureCard failure={failure} testID="f" />, { locale: 'ar' });
    expect(screen.queryByTestId('f-detail')).toBeNull();
    expect(screen.queryByText('Plan X is not accepted at this hospital.')).toBeNull();
    expect(
      screen.getByText('التأمين المسجَّل لديك لا يغطي هذا الحجز في هذا المستشفى.'),
    ).toBeTruthy();
  });
});

describe('booking, 429 with Retry-After (#97)', () => {
  it('says how long, keeps Send disabled until then, and retries under the SAME key', async () => {
    const book = jest.spyOn(appointmentService, 'book').mockRejectedValueOnce(await tooMany('1'));
    renderBooking();
    await walkToConfirm();

    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    expect(await screen.findByText('Too many requests just now. Try again in 1s.')).toBeTruthy();
    expect(screen.getByText('Step 5 of 5')).toBeTruthy();
    expect(disabled('booking-submit')).toBe(true);

    // Pressing while disabled sends nothing.
    fireEvent.press(screen.getByTestId('booking-submit'));
    expect(book).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(disabled('booking-submit')).toBe(false), {
      timeout: 3000,
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    await waitFor(() => expect(book).toHaveBeenCalledTimes(2));
    expect(book.mock.calls[0]?.[1]).toBeTruthy();
    expect(book.mock.calls[1]?.[1]).toBe(book.mock.calls[0]?.[1]);
  });
});

describe('booking, 503 while the schedule is being changed', () => {
  it('says so, stays on Confirm, and the retry keeps the key', async () => {
    const book = jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValueOnce(
        apiError('server', { code: 'service_unavailable', status: 503, ref: 'HTTP-503' }),
      );
    renderBooking();
    await walkToConfirm('Keep this reason');

    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    expect(await screen.findByText(/schedule is being updated/)).toBeTruthy();
    expect(screen.getByText('Step 5 of 5')).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    await waitFor(() => expect(book).toHaveBeenCalledTimes(2));
    expect(book.mock.calls[1]?.[1]).toBe(book.mock.calls[0]?.[1]);
    expect(book.mock.calls[1]?.[0].reason).toBe('Keep this reason');
  });
});

describe("booking in the clinic's zone", () => {
  // UTC+14: no device a test runs on shares its calendar day all day.
  const ZONE = 'Pacific/Kiritimati';

  it('asks for the clinic day and renders the times in the clinic zone', async () => {
    jest.spyOn(appointmentService, 'list').mockResolvedValue({
      items: [],
      totalItems: 0,
      hasMore: false,
      clinicTimezone: ZONE,
    });
    const startsAt = startOfDayIn(1, ZONE);
    startsAt.setTime(startsAt.getTime() + 10 * 3_600_000);
    const listSlots = jest.spyOn(appointmentService, 'listSlots').mockResolvedValue([
      {
        id: 'SLOT-Z',
        startsAt: startsAt.toISOString(),
        durationMin: 30,
        hospital: { id: 'HOS-1', name: 'Medora Clinic' },
      },
    ]);
    renderBooking();

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    await screen.findByTestId('booking-slot-SLOT-Z');

    const [, from, to] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
    expect(from).toBe(startOfDayIn(1, ZONE).toISOString());
    expect(to).toBe(startOfDayIn(2, ZONE).toISOString());
    expect(screen.getByText(formatTime(startsAt.toISOString(), 'en', ZONE))).toBeTruthy();
  });
});

describe('booking when the clinic zone cannot be read', () => {
  it("still loads the slots, over the device's day", async () => {
    jest.spyOn(appointmentService, 'list').mockRejectedValue(apiError('network'));
    const listSlots = jest.spyOn(appointmentService, 'listSlots');
    renderBooking();

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    expect((await screen.findAllByTestId(/^booking-slot-/)).length).toBeGreaterThan(0);

    const [, from, to] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
    expect(from).toBe(startOfDayIn(1, null).toISOString());
    expect(to).toBe(startOfDayIn(2, null).toISOString());
  });
});

function detail(): AppointmentDetail {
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
    hospital: { id: 'HOS-1', name: 'Medora Clinic' },
    availableActions: ['cancel', 'reschedule'],
    pendingRescheduleRequest: null,
    events: [],
  };
}

describe('cancelling, 429 with Retry-After (#97)', () => {
  it('says how long and keeps the confirm disabled until then, also after reopening', async () => {
    const cancel = jest
      .spyOn(appointmentService, 'cancel')
      .mockRejectedValueOnce(await tooMany('1'));
    renderWithProviders(<AppointmentActions appointment={detail()} onAskReschedule={jest.fn()} />);

    fireEvent.press(screen.getByTestId('appointment-cancel'));
    await waitFor(() => expect(screen.getByTestId('appointment-cancel-confirm')).toBeTruthy());
    fireEvent.press(screen.getByTestId('cancel-reason-transport'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('appointment-cancel-confirm'));
    });

    expect(await screen.findByText('Too many requests just now. Try again in 1s.')).toBeTruthy();
    expect(disabled('appointment-cancel-confirm')).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);

    // Closing and reopening the sheet clears the message, not the wait.
    fireEvent.press(screen.getByText('Keep it'));
    fireEvent.press(screen.getByTestId('appointment-cancel'));
    await waitFor(() => expect(screen.getByTestId('appointment-cancel-confirm')).toBeTruthy());
    fireEvent.press(screen.getByTestId('cancel-reason-transport'));
    expect(disabled('appointment-cancel-confirm')).toBe(true);

    await waitFor(() => expect(disabled('appointment-cancel-confirm')).toBe(false), {
      timeout: 3000,
    });
  });

  it('reads in Arabic with the wait', async () => {
    jest.spyOn(appointmentService, 'cancel').mockRejectedValueOnce(await tooMany('30'));
    renderWithProviders(<AppointmentActions appointment={detail()} onAskReschedule={jest.fn()} />, {
      locale: 'ar',
    });

    fireEvent.press(screen.getByTestId('appointment-cancel'));
    await waitFor(() => expect(screen.getByTestId('appointment-cancel-confirm')).toBeTruthy());
    fireEvent.press(screen.getByTestId('cancel-reason-transport'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('appointment-cancel-confirm'));
    });

    expect(
      await screen.findByText('طلبات كثيرة في وقت قصير. حاول مرة أخرى بعد 30 ثانية.'),
    ).toBeTruthy();
    expect(disabled('appointment-cancel-confirm')).toBe(true);
  });
});
