import { NavigationContainer } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { AccessibilityInfo, Text } from 'react-native';

import { BookingFlow } from '@/features/appointments/booking/BookingFlow';
import type { AuthService, SignInResult } from '@/features/auth/model/types';
import { SessionProvider, useSession } from '@/features/auth/SessionProvider';
import { createTokenStorage } from '@/features/auth/storage';
import type { AppointmentsStackParamList } from '@/navigation/routes';
import { createInMemorySecureStore } from '@/storage/secure-store';
import { renderWithProviders } from '@/test/render';

import { resetAppointmentFixtures } from './fixtures/appointment-fixtures';
import { httpAppointmentService } from './http-appointment-service';
import type { AppointmentDetail } from './model/types';
import { RescheduleRequestScreen } from './screens/RescheduleRequestScreen';
import { appointmentService } from './service';

/**
 * A booking or a reschedule request whose success arrives after the
 * patient signed out (or after another patient signed in) must announce
 * nothing. Real session provider, real API client, real screens; only the
 * network is faked, so a fix in the client or in the screens both count.
 */

const account = (id: string): SignInResult => ({
  tokens: { accessToken: `access-${id}`, refreshToken: `refresh-${id}` },
  identity: {
    subjectId: `subject-${id}`,
    role: 'patient',
    displayName: id,
    email: `${id}@example.com`,
    emailVerified: true,
  },
});

const HOSPITAL = { id: 'HOS-1', name: 'Medora Central', timezone: 'Asia/Amman' };
const WIRE_DETAIL = {
  id: 'APT-9',
  startsAt: '2027-01-10T09:00:00.000Z',
  durationMin: 30,
  status: 'pending',
  priority: 'normal',
  isNewPatient: false,
  isFollowUp: true,
  doctor: {
    id: 'DR-1001',
    fullName: 'Layla Haddad',
    title: 'Dr',
    specialty: 'Cardiology',
    photoUrl: null,
  },
  departmentName: 'Cardiology',
  visitType: 'Follow-up',
  reason: 'Ongoing chest pain',
  hospital: HOSPITAL,
  availableActions: ['cancel', 'reschedule'],
  notes: null,
  cancelledReason: null,
  clinicTimezone: 'Asia/Amman',
  events: [],
  pendingRescheduleRequest: null,
};
const WIRE_REQUEST = {
  id: 'RR-1',
  appointmentId: 'APT-1',
  status: 'pending',
  requestedSlot: { id: 'SL-2', startsAt: '2027-01-12T09:00:00.000Z', durationMin: 30 },
  note: null,
  decisionReason: null,
  createdAt: '2026-12-20T09:00:00.000Z',
  decidedAt: null,
};
const DETAIL = {
  ...WIRE_DETAIL,
  id: 'APT-1',
  status: 'confirmed',
} as unknown as AppointmentDetail;

let session: ReturnType<typeof useSession> | null = null;
let answer: ((body: unknown, status?: number) => void) | null = null;
let sent: string[] = [];

function Gate({ children }: { children: React.ReactNode }) {
  const value = useSession();
  session = value;
  return value.state.status === 'authenticated' ? (
    <>{children}</>
  ) : (
    <Text testID="signed-out">out</Text>
  );
}

const Stack = createNativeStackNavigator();
const booking = (
  <NavigationContainer>
    <Stack.Navigator screenOptions={{ headerShown: false }}>
      <Stack.Screen name="Booking" component={BookingFlow as never} />
      <Stack.Screen name="Tabs">{() => <Text testID="tabs">tabs</Text>}</Stack.Screen>
    </Stack.Navigator>
  </NavigationContainer>
);
const goBack = jest.fn();
const rescheduleProps = {
  navigation: { navigate: jest.fn(), goBack, isFocused: () => true },
  route: { key: 'k', name: 'RescheduleRequest', params: { appointmentId: 'APT-1' } },
} as unknown as NativeStackScreenProps<AppointmentsStackParamList, 'RescheduleRequest'>;

const originalFetch = global.fetch;
let said: jest.SpyInstance;

beforeEach(() => {
  resetAppointmentFixtures();
  sent = [];
  answer = null;
  goBack.mockClear();
  said = jest
    .spyOn(AccessibilityInfo, 'announceForAccessibility')
    .mockImplementation(() => undefined);
  jest.spyOn(appointmentService, 'book').mockImplementation(httpAppointmentService.book);
  jest
    .spyOn(appointmentService, 'requestReschedule')
    .mockImplementation(httpAppointmentService.requestReschedule);
  global.fetch = jest.fn((url: unknown, init?: { method?: string }) => {
    sent.push(`${init?.method ?? 'GET'} ${String(url)}`);
    return new Promise((resolve) => {
      answer = (data, status = 201) =>
        resolve(
          new Response(JSON.stringify(status < 400 ? { data } : data), {
            status,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
    });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = originalFetch;
});

async function mount(ui: React.ReactElement) {
  const authService = {
    refresh: jest.fn(() => Promise.resolve(account('a'))),
    logout: jest.fn(() => Promise.resolve()),
    reportActivity: jest.fn(() => Promise.resolve()),
  } as unknown as AuthService;
  renderWithProviders(
    <SessionProvider
      authService={authService}
      tokenStorage={createTokenStorage(createInMemorySecureStore())}
    >
      <Gate>{ui}</Gate>
    </SessionProvider>,
  );
  await screen.findByTestId('signed-out');
  await act(async () => void (await session?.adoptSession(account('a'))));
}
const press = async (id: string) => {
  const target = await screen.findByTestId(id);
  await act(async () => void fireEvent.press(target));
};
async function sendBooking() {
  await mount(booking);
  const doctor = (await screen.findAllByTestId(/^booking-doctor-/))[0];
  await act(async () => void fireEvent.press(doctor));
  await press('booking-to-time');
  const slot = (await screen.findAllByTestId(/^booking-slot-/))[0];
  await act(async () => void fireEvent.press(slot));
  await press('booking-to-reason');
  fireEvent.press(await screen.findByTestId('booking-reason-option-other'));
  fireEvent.changeText(await screen.findByTestId('booking-reason'), 'Ongoing chest pain');
  await press('booking-to-confirm');
  await press('booking-submit');
  await waitFor(() => expect(sent.filter((s) => s.startsWith('POST'))).toHaveLength(1));
}
async function sendReschedule() {
  jest.spyOn(appointmentService, 'getById').mockResolvedValue(DETAIL);
  jest.spyOn(appointmentService, 'listSlots').mockResolvedValue([
    {
      id: 'SL-2',
      startsAt: new Date(Date.now() + 48 * 3_600_000).toISOString(),
      durationMin: 30,
      hospital: HOSPITAL,
    },
  ]);
  await mount(<RescheduleRequestScreen {...rescheduleProps} />);
  await press('reschedule-slot-SL-2');
  await press('reschedule-submit');
  await waitFor(() => expect(sent.filter((s) => s.startsWith('POST'))).toHaveLength(1));
}
const signOut = async () => {
  await act(async () => void (await session?.logout()));
  await screen.findByTestId('signed-out');
};
const deliver = async (body: unknown) => {
  await act(async () => {
    answer?.(body);
    await new Promise((r) => setTimeout(r, 100));
  });
};
const refuse = async () => {
  await act(async () => {
    answer?.({ status: 500, code: 'internal_error', title: 'Internal error' }, 500);
    await new Promise((r) => setTimeout(r, 100));
  });
};
const announced = () => said.mock.calls.map((c) => String(c[0]));

const cases = [
  {
    name: 'booking',
    send: sendBooking,
    body: WIRE_DETAIL,
    toast: /Your request is with the hospital/,
    a11y: /Appointment requested/,
  },
  {
    name: 'reschedule',
    send: sendReschedule,
    body: WIRE_REQUEST,
    toast: /Request sent\. Your appointment has not changed/,
    a11y: /Request sent|reschedule/i,
  },
];

describe.each(cases)('$name', ({ send, body, toast, a11y }) => {
  it('control: still signed in, the success is announced', async () => {
    await send();
    await deliver(body);
    expect(await screen.findByText(toast)).toBeTruthy();
    expect(announced().some((m) => a11y.test(m))).toBe(true);
  });

  it('signed out before the answer: nothing is announced', async () => {
    await send();
    await signOut();
    said.mockClear();
    await deliver(body);
    expect({
      toast: screen.queryByText(toast) !== null,
      said: announced(),
      wentBack: goBack.mock.calls.length,
    }).toEqual({
      toast: false,
      said: [],
      wentBack: 0,
    });
  });

  it('signed out before a refusal arrives: nothing is announced', async () => {
    await send();
    await signOut();
    said.mockClear();
    await refuse();
    expect(announced()).toEqual([]);
    expect(goBack).not.toHaveBeenCalled();
  });

  it('another patient signed in before the answer: nothing is announced to them', async () => {
    await send();
    await signOut();
    await act(async () => void (await session?.adoptSession(account('b'))));
    said.mockClear();
    await deliver(body);
    expect({
      toast: screen.queryByText(toast) !== null,
      said: announced(),
      wentBack: goBack.mock.calls.length,
    }).toEqual({
      toast: false,
      said: [],
      wentBack: 0,
    });
  });
});
