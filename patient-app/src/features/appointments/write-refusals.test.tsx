import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import { normalizeHttpError } from '@/api/errors';
import type { RootStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';
import { formatDateTime, formatTime, startOfDayIn } from '@/utils/datetime';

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

/** A real 503 `rate_limit_unavailable` (the limiter could not count), through the real normaliser. */
function unavailable(retryAfter: string | null) {
  return normalizeHttpError(
    new Response(
      JSON.stringify({
        code: 'rate_limit_unavailable',
        message: 'This action is temporarily unavailable. Try again shortly.',
      }),
      {
        status: 503,
        headers: {
          'Content-Type': 'application/json',
          ...(retryAfter === null ? {} : { 'Retry-After': retryAfter }),
        },
      },
    ),
  );
}

async function walkToConfirm(reason = 'Ongoing chest pain') {
  fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
  fireEvent.press(await screen.findByTestId('booking-to-time'));
  fireEvent.press((await screen.findAllByTestId(/^booking-slot-/))[0]);
  fireEvent.press(screen.getByTestId('booking-to-reason'));
  fireEvent.press(await screen.findByTestId('booking-reason-option-other'));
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

  it('reads 503 rate_limit_unavailable with its Retry-After, through the real normaliser (#97)', async () => {
    const failure = classifyActionError(await unavailable('5'));
    expect(failure).toMatchObject({
      kind: 'limit_unavailable',
      messageKey: 'appointment.error.limitUnavailable',
      messageParams: { seconds: 5 },
      retryAfterSeconds: 5,
    });
    expect(classifyActionError(await unavailable(null))).toMatchObject({
      kind: 'limit_unavailable',
      messageKey: 'appointment.error.limitUnavailableNoWait',
      retryAfterSeconds: null,
    });
  });

  it('reads 409 appointment_limit_reached and request_expired as their own messages (#97)', () => {
    const conflictWith = (code: string) => apiError('conflict', { code, detail: 'English detail' });
    expect(classifyActionError(conflictWith('appointment_limit_reached'))).toMatchObject({
      kind: 'limit_reached',
      messageKey: 'appointment.error.limitReached',
      // Not `conflict`, so the server's English sentence is not appended.
      detail: null,
    });
    expect(classifyActionError(conflictWith('request_expired'), 'appointment')).toMatchObject({
      kind: 'request_expired',
      messageKey: 'appointment.error.requestExpired',
      detail: null,
    });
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

describe('booking, 503 rate_limit_unavailable (#97)', () => {
  it('waits out Retry-After with Send disabled, then retries under the SAME key', async () => {
    const book = jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValueOnce(await unavailable('1'));
    renderBooking();
    await walkToConfirm();

    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    expect(
      await screen.findByText(
        'This cannot be done just now. Nothing was changed — try again in 1s.',
      ),
    ).toBeTruthy();
    expect(screen.getByText('Step 5 of 5')).toBeTruthy();
    expect(disabled('booking-submit')).toBe(true);

    await waitFor(() => expect(disabled('booking-submit')).toBe(false), { timeout: 3000 });
    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    await waitFor(() => expect(book).toHaveBeenCalledTimes(2));
    expect(book.mock.calls[1]?.[1]).toBe(book.mock.calls[0]?.[1]);
  });
});

describe('booking, 409 appointment_limit_reached (#97)', () => {
  it('says why, keeps the patient on Confirm with their input, and does not disable Send', async () => {
    jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValueOnce(
        apiError('conflict', { code: 'appointment_limit_reached', detail: 'You already have 5…' }),
      );
    renderBooking();
    await walkToConfirm('Keep this reason');

    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
    });
    expect(await screen.findByText(/reached the limit of upcoming appointments/)).toBeTruthy();
    expect(screen.getByText('Step 5 of 5')).toBeTruthy();
    expect(screen.getByText('Keep this reason')).toBeTruthy();
    expect(disabled('booking-submit')).toBe(false);
  });

  it('reads in Arabic', () => {
    const failure = classifyActionError(
      apiError('conflict', { code: 'appointment_limit_reached', detail: '' }),
    );
    renderWithProviders(<ActionFailureCard failure={failure} testID="f" />, { locale: 'ar' });
    expect(screen.getByText(/لقد بلغت الحد الأقصى للمواعيد القادمة/)).toBeTruthy();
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
        hospital: { id: 'HOS-1', name: 'Medora Clinic', timezone: ZONE },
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

/**
 * Issue #41: the hospital's zone, not the platform's. The list's
 * `clinicTimezone` is the platform zone; each slot names its own
 * hospital's zone, and that is the one the patient's day and times are in.
 */
describe("booking in the hospital's zone (#41)", () => {
  // Two zones no CI machine shares a calendar day with all day.
  const PLATFORM = 'Pacific/Pago_Pago'; // UTC-11
  const HOSPITAL_ZONE = 'Pacific/Kiritimati'; // UTC+14

  function platformList() {
    return jest.spyOn(appointmentService, 'list').mockResolvedValue({
      items: [],
      totalItems: 0,
      hasMore: false,
      clinicTimezone: PLATFORM,
    });
  }

  it("moves the day window to the hospital's zone once the slots name it", async () => {
    platformList();
    const at = (from: string) => new Date(new Date(from).getTime() + 30 * 3_600_000).toISOString();
    const listSlots = jest
      .spyOn(appointmentService, 'listSlots')
      .mockImplementation(async (_doctor, from) => [
        {
          id: 'SLOT-H',
          startsAt: at(from),
          durationMin: 30,
          hospital: { id: 'HOS-1', name: 'Medora Clinic', timezone: HOSPITAL_ZONE },
        },
      ]);
    renderBooking();

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    await screen.findByTestId('booking-slot-SLOT-H');

    // First asked in the only zone known then (the platform's)...
    expect(listSlots.mock.calls[0]?.[1]).toBe(startOfDayIn(1, PLATFORM).toISOString());
    // ...then over the hospital's own day.
    await waitFor(() => {
      const [, from, to] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
      expect(from).toBe(startOfDayIn(1, HOSPITAL_ZONE).toISOString());
      expect(to).toBe(startOfDayIn(2, HOSPITAL_ZONE).toISOString());
    });
    const [, lastFrom] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
    await waitFor(() =>
      expect(screen.getByText(formatTime(at(lastFrom ?? ''), 'en', HOSPITAL_ZONE))).toBeTruthy(),
    );
  });

  it('re-learns the zone, and drops the chosen time, when the patient switches doctor', async () => {
    platformList();
    // Doctor A works at a hospital in UTC+14, every other doctor in UTC+9.
    const zoneOf = (doctorId: string) => (doctorId === 'DR-1001' ? HOSPITAL_ZONE : 'Asia/Tokyo');
    const listSlots = jest
      .spyOn(appointmentService, 'listSlots')
      .mockImplementation(async (doctorId, from) => [
        {
          id: `SLOT-${doctorId}`,
          startsAt: new Date(new Date(from).getTime() + 12 * 3_600_000).toISOString(),
          durationMin: 30,
          hospital: { id: `HOS-${doctorId}`, name: 'Hospital', timezone: zoneOf(doctorId) },
        },
      ]);
    renderBooking();

    fireEvent.press(await screen.findByTestId('booking-doctor-DR-1001'));
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    await waitFor(() => {
      const [, from] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
      expect(from).toBe(startOfDayIn(1, HOSPITAL_ZONE).toISOString());
    });
    fireEvent.press(await screen.findByTestId('booking-slot-SLOT-DR-1001'));
    expect(disabled('booking-to-reason')).toBe(false);

    // Back to the doctor step, and a different doctor.
    fireEvent.press(screen.getByTestId('booking-back'));
    fireEvent.press(await screen.findByTestId('booking-back'));
    fireEvent.press(await screen.findByTestId('booking-doctor-DR-1002'));
    fireEvent.press(await screen.findByTestId('booking-to-time'));

    // The window follows doctor B's hospital, not doctor A's.
    await waitFor(() => {
      const [doctorId, from, to] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
      expect(doctorId).toBe('DR-1002');
      expect(from).toBe(startOfDayIn(1, 'Asia/Tokyo').toISOString());
      expect(to).toBe(startOfDayIn(2, 'Asia/Tokyo').toISOString());
    });
    // Doctor A's time is not carried over to doctor B.
    await screen.findByTestId('booking-slot-SLOT-DR-1002');
    expect(disabled('booking-to-reason')).toBe(true);
  });

  it("renders each time in its own hospital's zone when a day spans two", async () => {
    platformList();
    const startsAt = new Date(startOfDayIn(1, PLATFORM).getTime() + 12 * 3_600_000).toISOString();
    const listSlots = jest.spyOn(appointmentService, 'listSlots').mockResolvedValue([
      {
        id: 'SLOT-A',
        startsAt,
        durationMin: 30,
        hospital: { id: 'HOS-A', name: 'North Hospital', timezone: 'Asia/Tokyo' },
      },
      {
        id: 'SLOT-B',
        startsAt,
        durationMin: 30,
        hospital: { id: 'HOS-B', name: 'South Hospital', timezone: 'America/New_York' },
      },
    ]);
    renderBooking();

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));

    const chipA = await screen.findByTestId('booking-slot-SLOT-A');
    const chipB = screen.getByTestId('booking-slot-SLOT-B');
    // The same instant reads as two different clock times — one per hospital —
    // and each chip carries its own local date, since the day window is the
    // platform's and the two hospitals' calendar days need not agree.
    expect(within(chipA).getByText(formatDateTime(startsAt, 'en', 'Asia/Tokyo'))).toBeTruthy();
    expect(
      within(chipB).getByText(formatDateTime(startsAt, 'en', 'America/New_York')),
    ).toBeTruthy();
    // No single zone to adopt: the window stays the platform's.
    for (const [, from] of listSlots.mock.calls) {
      expect(from).toBe(startOfDayIn(1, PLATFORM).toISOString());
    }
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
    hospital: { id: 'HOS-1', name: 'Medora Clinic', timezone: 'Asia/Amman' },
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

  it('holds the confirm for a 503 rate_limit_unavailable wait too, then allows it again', async () => {
    const cancel = jest
      .spyOn(appointmentService, 'cancel')
      .mockRejectedValueOnce(await unavailable('1'));
    renderWithProviders(<AppointmentActions appointment={detail()} onAskReschedule={jest.fn()} />);

    fireEvent.press(screen.getByTestId('appointment-cancel'));
    await waitFor(() => expect(screen.getByTestId('appointment-cancel-confirm')).toBeTruthy());
    fireEvent.press(screen.getByTestId('cancel-reason-transport'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('appointment-cancel-confirm'));
    });

    expect(await screen.findByText(/Nothing was changed — try again in 1s/)).toBeTruthy();
    expect(disabled('appointment-cancel-confirm')).toBe(true);
    expect(cancel).toHaveBeenCalledTimes(1);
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
