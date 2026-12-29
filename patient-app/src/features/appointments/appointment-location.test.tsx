import { NavigationContainer } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import type { HospitalDetail } from '@/features/hospitals/model/types';
import { hospitalService } from '@/features/hospitals/service';
import type { AppointmentsStackParamList, RootStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import { BookingFlow } from './booking/BookingFlow';
import {
  AppointmentLocation,
  type AppointmentLocationValue,
} from './components/AppointmentLocation';
import { resetAppointmentFixtures } from './fixtures/appointment-fixtures';
import type { AppointmentDetail } from './model/types';
import { AppointmentDetailScreen } from './screens/AppointmentDetailScreen';
import { appointmentService } from './service';

/**
 * Appointment location (issue #41) — the UI foundation, and the rule
 * that it is never fabricated.
 *
 * No appointment payload carries a location yet, so every screen passes
 * `null` and shows the unavailable state. The real-shaped value below
 * lives in THIS test file only: it proves the component renders the
 * backend's hospital-location view correctly for the day the contract
 * lands, without any app code holding an address.
 */

const FSI = '⁨';
const PDI = '⁩';

/** The backend's `PatientHospitalDetail.locations[]` shape, minus the zone. Test-only. */
const REAL_SHAPED: AppointmentLocationValue = {
  id: 'LOC-T1',
  name: 'East Wing',
  addressLine: '7 Test Lane',
  city: 'Testville',
};

describe('AppointmentLocation', () => {
  it('renders the name, address and city of a real-shaped value', () => {
    const view = renderWithProviders(<AppointmentLocation location={REAL_SHAPED} />);

    expect(view.getByTestId('appointment-location-name').props.children).toBe('East Wing');
    expect(view.getByTestId('appointment-location-address').props.children).toBe('7 Test Lane');
    expect(view.getByTestId('appointment-location-city').props.children).toBe('Testville');
    expect(view.getByText('Location')).toBeTruthy();
    expect(view.queryByTestId('appointment-location-unavailable')).toBeNull();
  });

  it('is one accessible element whose label isolates every server value', () => {
    const view = renderWithProviders(<AppointmentLocation location={REAL_SHAPED} />);
    const row = view.getByTestId('appointment-location');

    expect(row.props.accessible).toBe(true);
    expect(row.props.accessibilityLabel).toBe(
      `Location: ${FSI}East Wing${PDI}, ${FSI}7 Test Lane${PDI}, ${FSI}Testville${PDI}`,
    );
    // Read-only: nothing to press, so no button role and no handler.
    expect(row.props.accessibilityRole).toBeUndefined();
    expect(row.props.onPress).toBeUndefined();
  });

  it('leaves out a missing address or city instead of inventing one', () => {
    const view = renderWithProviders(
      <AppointmentLocation location={{ ...REAL_SHAPED, addressLine: null, city: null }} />,
    );

    expect(view.queryByTestId('appointment-location-address')).toBeNull();
    expect(view.queryByTestId('appointment-location-city')).toBeNull();
    expect(view.getByTestId('appointment-location').props.accessibilityLabel).toBe(
      `Location: ${FSI}East Wing${PDI}`,
    );
  });

  it.each([
    ['null', null],
    ['undefined', undefined],
  ])('shows the unavailable state for %s', (_label, value) => {
    const view = renderWithProviders(<AppointmentLocation location={value} />);
    const row = view.getByTestId('appointment-location-unavailable');

    expect(view.getByText('Location')).toBeTruthy();
    expect(view.getByText('Not available')).toBeTruthy();
    expect(row.props.accessible).toBe(true);
    expect(row.props.accessibilityLabel).toBe('Location not available');
    expect(view.queryByTestId('appointment-location-name')).toBeNull();
  });

  it('treats a location whose every part is blank as unavailable, without throwing', () => {
    const view = renderWithProviders(
      <AppointmentLocation
        location={{ ...REAL_SHAPED, name: '   ', addressLine: null, city: '' }}
      />,
    );

    expect(view.getByTestId('appointment-location-unavailable').props.accessibilityLabel).toBe(
      'Location not available',
    );
    expect(view.queryByTestId('appointment-location')).toBeNull();
  });

  it('renders in Arabic, both states', () => {
    const missing = renderWithProviders(<AppointmentLocation location={null} />, {
      locale: 'ar',
    });
    expect(missing.getByText('الموقع')).toBeTruthy();
    expect(missing.getByText('غير متوفر')).toBeTruthy();
    expect(missing.getByTestId('appointment-location-unavailable').props.accessibilityLabel).toBe(
      'الموقع غير متوفر',
    );
    expect(missing.queryByText('Location')).toBeNull();
    missing.unmount();

    const present = renderWithProviders(<AppointmentLocation location={REAL_SHAPED} />, {
      locale: 'ar',
    });
    expect(present.getByTestId('appointment-location').props.accessibilityLabel).toBe(
      `الموقع: ${FSI}East Wing${PDI}، ${FSI}7 Test Lane${PDI}، ${FSI}Testville${PDI}`,
    );
  });
});

/** An appointment detail as `GET /me/appointments/:id` maps it: hospital, no location. */
const DETAIL: AppointmentDetail = {
  id: 'APT-LOC-1',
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
  reason: 'Check-up',
  notes: null,
  cancelledReason: null,
  clinicTimezone: 'Asia/Amman',
  hospital: { id: 'HOS-T1', name: 'Test General Hospital', timezone: 'Asia/Amman' },
  availableActions: [],
  pendingRescheduleRequest: null,
  events: [],
};

/** The same hospital as the directory would describe it — WITH locations. Test-only. */
const HOSPITAL_WITH_LOCATIONS: HospitalDetail = {
  id: 'HOS-T1',
  name: 'Test General Hospital',
  description: null,
  phone: null,
  clinics: [],
  locations: [
    {
      id: 'LOC-H1',
      name: 'North Annex',
      addressLine: '99 Guard Road',
      city: 'Guardtown',
      timezone: 'Asia/Amman',
    },
  ],
  departments: [{ id: 'DEP-1', name: 'Cardiology' }],
  specialties: [],
};

async function renderDetail(detail: AppointmentDetail, locale: 'en' | 'ar' = 'en') {
  jest.spyOn(appointmentService, 'getById').mockResolvedValue(detail);
  const props = {
    navigation: { navigate: jest.fn(), goBack: jest.fn() },
    route: { key: 'ad-loc', name: 'AppointmentDetail', params: { appointmentId: detail.id } },
  } as unknown as NativeStackScreenProps<AppointmentsStackParamList, 'AppointmentDetail'>;
  const view = renderWithProviders(<AppointmentDetailScreen {...props} />, { locale });
  await act(async () => undefined);
  await waitFor(() => expect(view.getByTestId('appointment-hospital')).toBeTruthy());
  return view;
}

describe('the appointment detail screen', () => {
  afterEach(() => jest.restoreAllMocks());

  it('shows the unavailable state for a real API-shaped appointment', async () => {
    const view = await renderDetail(DETAIL);

    expect(view.getByTestId('appointment-location-unavailable').props.accessibilityLabel).toBe(
      'Location not available',
    );
    expect(view.queryByTestId('appointment-location')).toBeNull();
  });

  it('never borrows a location from the hospital directory', async () => {
    const lookup = jest
      .spyOn(hospitalService, 'getById')
      .mockResolvedValue(HOSPITAL_WITH_LOCATIONS);
    const view = await renderDetail(DETAIL);

    expect(lookup).not.toHaveBeenCalled();
    for (const text of ['North Annex', '99 Guard Road', 'Guardtown']) {
      expect(view.queryByText(text, { exact: false })).toBeNull();
    }
    expect(view.getByTestId('appointment-location-unavailable')).toBeTruthy();
  });

  it('ignores a location field the wire might add, until the contract defines it', async () => {
    // Not part of `AppointmentDetail`: a stray field must not reach the screen.
    const withStray = {
      ...DETAIL,
      location: { id: 'X', name: 'Stray Place', addressLine: '1 Stray St', city: 'Nowhere' },
    };
    const view = await renderDetail(withStray);

    expect(view.queryByText('Stray Place')).toBeNull();
    expect(view.getByTestId('appointment-location-unavailable')).toBeTruthy();
  });

  it('says so in Arabic', async () => {
    const view = await renderDetail(DETAIL, 'ar');

    expect(view.getByTestId('appointment-location-unavailable').props.accessibilityLabel).toBe(
      'الموقع غير متوفر',
    );
    expect(view.getByText('غير متوفر')).toBeTruthy();
  });
});

describe('the booking confirm step', () => {
  const Stack = createNativeStackNavigator<RootStackParamList>();
  let queryClient: QueryClient | null = null;

  function TabsStub() {
    return <RNText testID="tabs-stub">tabs</RNText>;
  }

  beforeEach(() => resetAppointmentFixtures());
  afterEach(() => {
    jest.restoreAllMocks();
    queryClient?.unmount();
    queryClient?.clear();
    queryClient = null;
  });

  it('shows the location as unavailable beside the hospital', async () => {
    const rendered = renderWithProviders(
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="Booking" component={BookingFlow} />
          <Stack.Screen name="Tabs" component={TabsStub} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    queryClient = rendered.queryClient;

    fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
    fireEvent.press(await screen.findByTestId('booking-to-time'));
    fireEvent.press((await screen.findAllByTestId(/^booking-slot-/))[0]);
    fireEvent.press(screen.getByTestId('booking-to-reason'));
    fireEvent.press(await screen.findByTestId('booking-reason-option-other'));
    fireEvent.changeText(await screen.findByTestId('booking-reason'), 'A reason');
    fireEvent.press(screen.getByTestId('booking-to-confirm'));
    await screen.findByTestId('booking-submit');

    expect(screen.getByTestId('booking-confirm-hospital')).toBeTruthy();
    expect(
      screen.getByTestId('booking-confirm-location-unavailable').props.accessibilityLabel,
    ).toBe('Location not available');
    expect(screen.queryByTestId('booking-confirm-location')).toBeNull();
  });
});
