import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import { doctorService } from '@/features/doctors/service';
import type { RootStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';
import { formatDate, formatDateTime, formatTime, startOfDayIn } from '@/utils/datetime';

import { BookingFlow } from './booking/BookingFlow';
import { AppointmentCard } from './components/AppointmentCard';
import { RescheduleRequestPanel } from './components/RescheduleRequestPanel';
import { resetAppointmentFixtures } from './fixtures/appointment-fixtures';
import type { Appointment, RescheduleRequest } from './model/types';
import { appointmentService } from './service';

/** Card, booking flow and expired-request display against per-hospital zones. */

function TabsStub() {
  return <RNText>tabs</RNText>;
}

const Stack = createNativeStackNavigator<RootStackParamList>();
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
}

beforeEach(() => resetAppointmentFixtures());
afterEach(() => {
  jest.restoreAllMocks();
  queryClient?.unmount();
  queryClient?.clear();
  queryClient = null;
});

function appointment(id: string, zone: string | null, hospitalName: string): Appointment {
  return {
    id,
    startsAt: '2026-03-08T07:30:00.000Z',
    durationMin: 30,
    status: 'confirmed',
    priority: 'normal',
    doctor: { id: 'DR-1', fullName: 'Layla', title: 'Dr', specialty: 'Cardiology', photoUrl: null },
    departmentName: null,
    visitType: 'Follow-up',
    reason: 'x',
    notes: null,
    cancelledReason: null,
    clinicTimezone: zone,
    hospital: { id: `h-${id}`, name: hospitalName },
    availableActions: [],
  };
}

describe('the card in two hospitals', () => {
  it('shows each appointment in its own hospital zone, DST day included', () => {
    renderWithProviders(
      <>
        <AppointmentCard
          testID="ny"
          appointment={appointment('a', 'America/New_York', 'NY')}
          onPress={jest.fn()}
        />
        <AppointmentCard
          testID="tokyo"
          appointment={appointment('b', 'Asia/Tokyo', 'Tokyo')}
          onPress={jest.fn()}
        />
      </>,
    );
    const ny = formatDateTime('2026-03-08T07:30:00.000Z', 'en', 'America/New_York');
    const tokyo = formatDateTime('2026-03-08T07:30:00.000Z', 'en', 'Asia/Tokyo');
    expect(ny).not.toBe(tokyo);
    expect(screen.getByText(ny)).toBeTruthy();
    expect(screen.getByText(tokyo)).toBeTruthy();
  });
});

describe('booking with today’s payload: no doctor zone, a slot in another zone', () => {
  const PLATFORM = 'Asia/Amman';
  const SLOT_ZONE = 'America/New_York';

  it('names the slot’s own date on the chip and on Confirm', async () => {
    jest.spyOn(appointmentService, 'list').mockResolvedValue({
      items: [],
      totalItems: 0,
      hasMore: false,
      clinicTimezone: PLATFORM,
    });
    // 01:00 on the Amman strip day is the PREVIOUS evening in New York.
    const startsAt = new Date(startOfDayIn(1, PLATFORM).getTime() + 3_600_000);
    const iso = startsAt.toISOString();
    jest.spyOn(appointmentService, 'listSlots').mockResolvedValue([
      {
        id: 'SLOT-NY',
        startsAt: iso,
        durationMin: 30,
        hospital: { id: 'HOS-1', name: 'Medora Clinic', timezone: SLOT_ZONE },
      },
    ]);
    renderBooking();

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    await screen.findByTestId('booking-slot-SLOT-NY');

    const local = formatDateTime(iso, 'en', SLOT_ZONE);
    expect(formatDate(iso, 'en', SLOT_ZONE)).not.toBe(formatDate(iso, 'en', PLATFORM));
    // The chip carries the date as well as the time.
    expect(screen.getByText(local)).toBeTruthy();

    fireEvent.press(screen.getByTestId('booking-slot-SLOT-NY'));
    fireEvent.press(screen.getByTestId('booking-to-reason'));
    fireEvent.changeText(await screen.findByTestId('booking-reason'), 'Check-up');
    fireEvent.press(screen.getByTestId('booking-to-confirm'));
    await screen.findByTestId('booking-submit');
    // Confirm shows the same New York date and time.
    expect(screen.getByText(local)).toBeTruthy();
  });

  it('shows only the time when the slot’s date is the strip day', async () => {
    jest.spyOn(appointmentService, 'list').mockResolvedValue({
      items: [],
      totalItems: 0,
      hasMore: false,
      clinicTimezone: PLATFORM,
    });
    const startsAt = new Date(startOfDayIn(1, PLATFORM).getTime() + 10 * 3_600_000);
    jest.spyOn(appointmentService, 'listSlots').mockResolvedValue([
      {
        id: 'SLOT-A',
        startsAt: startsAt.toISOString(),
        durationMin: 30,
        hospital: { id: 'HOS-1', name: 'Medora Clinic', timezone: PLATFORM },
      },
    ]);
    renderBooking();
    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    await screen.findByTestId('booking-slot-SLOT-A');
    expect(screen.getByText(formatTime(startsAt.toISOString(), 'en', PLATFORM))).toBeTruthy();
  });
});

describe('booking when a doctor zone is sent (FUTURE contract, not today’s backend)', () => {
  const HOSPITAL_ZONE = 'Pacific/Kiritimati';

  it('counts the day in that zone, without waiting on any doctor read', async () => {
    jest.spyOn(appointmentService, 'list').mockResolvedValue({
      items: [],
      totalItems: 0,
      hasMore: false,
      clinicTimezone: 'Asia/Amman',
    });
    const real = await doctorService.search({ page: 1 });
    jest.spyOn(doctorService, 'search').mockResolvedValue({
      ...real,
      items: real.items.map((d) => ({
        ...d,
        hospital: { id: 'HOS-1', name: 'Medora Clinic', timezone: HOSPITAL_ZONE },
      })),
    });
    const getById = jest.spyOn(doctorService, 'getById');
    const listSlots = jest.spyOn(appointmentService, 'listSlots');
    renderBooking();

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    await waitFor(() => expect(listSlots).toHaveBeenCalled());
    const [, from, to] = listSlots.mock.calls[listSlots.mock.calls.length - 1] ?? [];
    expect(from).toBe(startOfDayIn(1, HOSPITAL_ZONE).toISOString());
    expect(to).toBe(startOfDayIn(2, HOSPITAL_ZONE).toISOString());
    expect(getById).not.toHaveBeenCalled();
  });
});

describe('Send request after appointment_limit_reached', () => {
  it('stays disabled instead of repeating the refusal', async () => {
    jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValue(
        Object.assign(new Error('x'), {
          kind: 'conflict',
          code: 'appointment_limit_reached',
          detail: '',
        }),
      );
    renderBooking();
    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    fireEvent.press((await screen.findAllByTestId(/^booking-slot-/))[0]);
    fireEvent.press(screen.getByTestId('booking-to-reason'));
    fireEvent.changeText(await screen.findByTestId('booking-reason'), 'Check-up');
    fireEvent.press(screen.getByTestId('booking-to-confirm'));
    fireEvent.press(await screen.findByTestId('booking-submit'));
    await screen.findByText(/5 upcoming appointments/);
    expect(screen.getByTestId('booking-submit').props.accessibilityState?.disabled).toBe(true);
  });
});

describe('an expired reschedule request', () => {
  function request(overrides: Partial<RescheduleRequest>): RescheduleRequest {
    return {
      id: 'RR-1',
      appointmentId: 'APT-1',
      status: 'superseded',
      requestedSlot: { id: 'S', startsAt: '2026-10-01T09:00:00.000Z', durationMin: 30 },
      note: null,
      decisionReason: 'expired',
      createdAt: '2026-09-01T09:00:00.000Z',
      decidedAt: '2026-09-03T09:00:00.000Z',
      ...overrides,
    };
  }

  it('reads Expired, and not the raw reason code', async () => {
    jest.spyOn(appointmentService, 'listRescheduleRequests').mockResolvedValue([request({})]);
    renderWithProviders(
      <RescheduleRequestPanel appointmentId="APT-1" pending={null} timeZone="Asia/Amman" />,
    );
    await screen.findByTestId('reschedule-history-RR-1-status');
    expect(screen.getByText('Expired')).toBeTruthy();
    expect(screen.queryByText('No longer needed')).toBeNull();
    expect(screen.queryByText(/Reason:/)).toBeNull();
  });

  it('keeps "No longer needed" for other superseded requests', async () => {
    jest
      .spyOn(appointmentService, 'listRescheduleRequests')
      .mockResolvedValue([request({ decisionReason: null })]);
    renderWithProviders(
      <RescheduleRequestPanel appointmentId="APT-1" pending={null} timeZone="Asia/Amman" />,
    );
    await screen.findByTestId('reschedule-history-RR-1-status');
    expect(screen.getByText('No longer needed')).toBeTruthy();
    expect(screen.queryByText('Expired')).toBeNull();
  });
});
