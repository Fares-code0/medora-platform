import { createNavigationContainerRef, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import type { HospitalSummary } from '@/features/hospitals/model/types';
import { hospitalService } from '@/features/hospitals/service';
import type { DiscoverStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import { DoctorCard } from './components/DoctorCard';
import { HospitalFilter } from './components/HospitalFilter';
import type { DoctorSearchParams, PatientSafeDoctor } from './model/types';
import { DiscoverScreen } from './screens/DiscoverScreen';
import { doctorService } from './service';

/**
 * The hospital on a doctor card and the hospital filter on Discover
 * (issues #42, #48).
 */

function doctor(overrides: Partial<PatientSafeDoctor> = {}): PatientSafeDoctor {
  return {
    id: 'DR-1',
    fullName: 'Layla Haddad',
    title: 'Dr',
    specialty: 'Cardiology',
    departmentName: 'Cardiology',
    photoUrl: null,
    yearsOfExperience: 9,
    languages: ['English'],
    biography: null,
    education: [],
    ratingAvg: null,
    hospital: null,
    officeLocation: null,
    ...overrides,
  };
}

const HOSPITAL = (id: string, name: string): HospitalSummary => ({
  id,
  name,
  city: null,
  clinicCount: 1,
  departmentCount: 1,
});

const installed: { mockRestore: () => void }[] = [];

afterEach(() => {
  while (installed.length > 0) installed.pop()?.mockRestore();
});

function stubHospitals(items: HospitalSummary[]) {
  const spy = jest
    .spyOn(hospitalService, 'list')
    .mockResolvedValue({ items, totalItems: items.length, hasMore: false });
  installed.push(spy);
  return spy;
}

describe('DoctorCard hospital', () => {
  it('shows the hospital the server sent', () => {
    const view = renderWithProviders(
      <DoctorCard
        doctor={doctor({ hospital: { id: 'HOS-1', name: 'North Hospital' } })}
        onPress={jest.fn()}
        testID="card"
      />,
    );
    expect(view.getByTestId('card-hospital').props.children).toBe('North Hospital');
  });

  it('shows nothing when there is no hospital', () => {
    const view = renderWithProviders(
      <DoctorCard doctor={doctor()} onPress={jest.fn()} testID="card" />,
    );
    expect(view.queryByTestId('card-hospital')).toBeNull();
  });
});

describe('HospitalFilter', () => {
  it('is hidden with fewer than two hospitals', async () => {
    const list = stubHospitals([HOSPITAL('HOS-1', 'North Hospital')]);
    const view = renderWithProviders(
      <HospitalFilter selectedId={undefined} selectedName={undefined} onChange={jest.fn()} />,
    );
    await waitFor(() => expect(list).toHaveBeenCalled());
    await act(async () => undefined);
    expect(view.queryByTestId('discover-hospital-filter')).toBeNull();
  });

  it('selects a hospital, clears it on a second tap, and clears it from All', async () => {
    stubHospitals([HOSPITAL('HOS-1', 'North Hospital'), HOSPITAL('HOS-2', 'South Hospital')]);
    const onChange = jest.fn();
    const view = renderWithProviders(
      <HospitalFilter selectedId={undefined} selectedName={undefined} onChange={onChange} />,
    );
    fireEvent.press(await view.findByTestId('discover-hospital-HOS-2'));
    expect(onChange).toHaveBeenLastCalledWith('HOS-2');

    view.rerender(
      <HospitalFilter selectedId="HOS-2" selectedName={undefined} onChange={onChange} />,
    );
    fireEvent.press(view.getByTestId('discover-hospital-HOS-2'));
    expect(onChange).toHaveBeenLastCalledWith(undefined);

    onChange.mockClear();
    fireEvent.press(view.getByTestId('discover-hospital-all'));
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});

describe('the hospital filter reaches the search', () => {
  const Stack = createNativeStackNavigator<DiscoverStackParamList>();
  const Stub = () => <RNText>stub</RNText>;

  it("sends the chosen hospital as the search's hospitalId, and drops it when cleared", async () => {
    stubHospitals([HOSPITAL('HOS-1', 'North Hospital'), HOSPITAL('HOS-2', 'South Hospital')]);
    const search = jest
      .spyOn(doctorService, 'search')
      .mockResolvedValue({ items: [doctor()], totalItems: 1, hasMore: false });
    const specialties = jest.spyOn(doctorService, 'listSpecialties').mockResolvedValue([]);
    installed.push(search, specialties);
    const last = (): DoctorSearchParams => search.mock.calls.at(-1)?.[0] ?? {};

    const view = renderWithProviders(
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="DiscoverRoot" component={DiscoverScreen} />
          <Stack.Screen name="DoctorProfile" component={Stub} />
          <Stack.Screen name="Clinic" component={Stub} />
        </Stack.Navigator>
      </NavigationContainer>,
    );

    const filters = view.getByTestId('discover-filters');
    expect(view.queryByTestId('discover-hospital-filter')).toBeNull();
    expect(filters.props.accessibilityState.expanded).toBe(false);
    fireEvent.press(filters);
    expect(view.getByTestId('discover-filters').props.accessibilityState.expanded).toBe(true);
    await act(async () => {
      fireEvent.press(await view.findByTestId('discover-hospital-HOS-1'));
    });
    await waitFor(() => expect(last().hospitalId).toBe('HOS-1'));

    await act(async () => {
      fireEvent.press(view.getByTestId('discover-hospital-all'));
    });
    await waitFor(() => expect(last()).not.toHaveProperty('hospitalId'));
  });
});

describe('coming back to Discover from a hospital', () => {
  it('narrows to that hospital again after the patient cleared the filter', async () => {
    stubHospitals([HOSPITAL('HOS-1', 'North Hospital'), HOSPITAL('HOS-2', 'South Hospital')]);
    installed.push(
      jest
        .spyOn(doctorService, 'search')
        .mockResolvedValue({ items: [doctor()], totalItems: 1, hasMore: false }),
      jest.spyOn(doctorService, 'listSpecialties').mockResolvedValue([]),
    );
    const Stack = createNativeStackNavigator<DiscoverStackParamList>();
    const ref = createNavigationContainerRef<DiscoverStackParamList>();
    const view = renderWithProviders(
      <NavigationContainer ref={ref}>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="DiscoverRoot" component={DiscoverScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
    );
    const arrive = () =>
      act(async () => {
        ref.navigate('DiscoverRoot', { hospitalId: 'HOS-1', hospitalName: 'North Hospital' });
      });
    const selected = async () =>
      (await view.findByTestId('discover-hospital-HOS-1')).props.accessibilityState.selected;

    await arrive();
    expect(await selected()).toBe(true);
    fireEvent.press(view.getByTestId('discover-hospital-all'));
    expect(await selected()).toBe(false);

    await arrive();
    expect(await selected()).toBe(true);
  });
});
