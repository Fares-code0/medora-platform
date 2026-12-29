import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import type { DiscoverStackParamList } from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import type { Department, DoctorSearchParams, PatientSafeDoctor, Specialty } from './model/types';
import { clearRecentDoctors, recordDoctorView } from './recent';
import { DiscoverScreen } from './screens/DiscoverScreen';
import { doctorService } from './service';

/**
 * Filtering by department — checklist G-07.
 *
 * Two claims, and the second is the one worth having tests for.
 *
 * **The filter reaches the server.** `departmentId` goes on the request
 * beside `q` and `specialtyId`; nothing is narrowed on the phone (G-05).
 *
 * **Its states break nothing.** The list is live
 * (`GET /patient/departments`, backend PR #183). Loading, empty and
 * failed each render a small local state, and the search the patient
 * came for keeps running, unfiltered.
 */

function doctor(id: string, name: string): PatientSafeDoctor {
  return {
    id,
    fullName: name,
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
  };
}

const SPECIALTIES: Specialty[] = [{ id: 'SP-1', name: 'Cardiology' }];
const DEPARTMENTS: Department[] = [
  { id: 'DP-1', name: 'Cardiology', description: 'Heart and circulation.' },
  { id: 'DP-2', name: 'Paediatrics', description: null },
];

const installed: { mockRestore: () => void }[] = [];

function stubService(departments: Department[] | Error = DEPARTMENTS) {
  const search = jest.spyOn(doctorService, 'search').mockResolvedValue({
    items: [doctor('DR-1', 'Layla Haddad')],
    totalItems: 1,
    hasMore: false,
  });
  const specialties = jest.spyOn(doctorService, 'listSpecialties').mockResolvedValue(SPECIALTIES);
  const list = jest.spyOn(doctorService, 'listDepartments');
  if (departments instanceof Error) list.mockRejectedValue(departments);
  else list.mockResolvedValue(departments);
  installed.push(search, specialties, list);
  return { search, list };
}

const Stack = createNativeStackNavigator<DiscoverStackParamList>();

function Stub({ testID }: { readonly testID: string }) {
  return <RNText testID={testID}>stub</RNText>;
}

function renderDiscover() {
  const view = renderWithProviders(
    <NavigationContainer>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        <Stack.Screen name="DiscoverRoot" component={DiscoverScreen} />
        <Stack.Screen name="DoctorProfile">
          {() => <Stub testID="doctor-profile-stub" />}
        </Stack.Screen>
        <Stack.Screen name="Clinic">{() => <Stub testID="clinic-stub" />}</Stack.Screen>
      </Stack.Navigator>
    </NavigationContainer>,
  );
  // Department and hospital are behind the Filters button.
  fireEvent.press(view.getByTestId('discover-filters'));
  return view;
}

function lastParams(search: jest.SpyInstance): DoctorSearchParams {
  return (search.mock.calls.at(-1)?.[0] ?? {}) as DoctorSearchParams;
}

beforeEach(() => {
  clearRecentDoctors();
});

afterEach(() => {
  while (installed.length > 0) installed.pop()?.mockRestore();
  clearRecentDoctors();
});

describe('the department chips come from the server (G-07)', () => {
  it('renders one chip per department, plus Any department', async () => {
    stubService();
    const view = renderDiscover();

    await waitFor(() => expect(view.getByTestId('discover-department-DP-1')).toBeTruthy());
    expect(view.getByTestId('discover-department-DP-2')).toBeTruthy();
    expect(view.getByTestId('discover-department-all')).toBeTruthy();
  });

  it('labels both chip rows, because two unlabelled rows are ambiguous', async () => {
    stubService();
    const view = renderDiscover();

    // `Cardiology` is a specialty AND a department in this fixture,
    // which is the ordinary case rather than a contrived one.
    await waitFor(() => expect(view.getByTestId('discover-department-DP-1')).toBeTruthy());
    expect(view.getByText('Department')).toBeTruthy();
    expect(view.getByText('Specialty')).toBeTruthy();
  });

  it('sends the chosen department to the server', async () => {
    const { search } = stubService();
    const view = renderDiscover();
    await waitFor(() => expect(view.getByTestId('discover-department-DP-2')).toBeTruthy());

    await act(async () => {
      fireEvent.press(view.getByTestId('discover-department-DP-2'));
    });

    await waitFor(() => expect(lastParams(search).departmentId).toBe('DP-2'));
  });

  it('combines with the specialty filter on one request', async () => {
    const { search } = stubService();
    const view = renderDiscover();
    await waitFor(() => expect(view.getByTestId('discover-department-DP-1')).toBeTruthy());

    await act(async () => {
      fireEvent.press(view.getByTestId('discover-specialty-SP-1'));
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('discover-department-DP-1'));
    });

    // Both on the same request. Narrowing the first result set in JS
    // would be the client-side filtering G-05 refuses.
    await waitFor(() => {
      expect(lastParams(search)).toMatchObject({ specialtyId: 'SP-1', departmentId: 'DP-1' });
    });
  });

  it('un-selects on a second tap, rather than needing Any department', async () => {
    const { search } = stubService();
    const view = renderDiscover();
    await waitFor(() => expect(view.getByTestId('discover-department-DP-2')).toBeTruthy());

    await act(async () => {
      fireEvent.press(view.getByTestId('discover-department-DP-2'));
    });
    await waitFor(() => expect(lastParams(search).departmentId).toBe('DP-2'));

    await act(async () => {
      fireEvent.press(view.getByTestId('discover-department-DP-2'));
    });

    await waitFor(() => expect(lastParams(search)).not.toHaveProperty('departmentId'));
  });

  it('hides Recently viewed while a department filter is on', async () => {
    stubService();
    recordDoctorView(doctor('DR-9', 'Omar Nasser'));
    const view = renderDiscover();
    await waitFor(() => expect(view.getByTestId('discover-department-DP-1')).toBeTruthy());
    expect(view.getByTestId('discover-recent')).toBeTruthy();

    await act(async () => {
      fireEvent.press(view.getByTestId('discover-department-DP-1'));
    });

    // Which specialists this patient looked at is an inference about
    // their health, and a filtered result is an answer someone may be
    // reading over their shoulder.
    await waitFor(() => expect(view.queryByTestId('discover-recent')).toBeNull());
  });
});

describe('the filter states', () => {
  it('shows a loading placeholder while the list is on its way, and the search still runs', async () => {
    const { search } = stubService();
    jest.spyOn(doctorService, 'listDepartments').mockReturnValue(new Promise(() => undefined));
    const view = renderDiscover();

    expect(view.getByTestId('discover-department-filter-loading')).toBeTruthy();
    await waitFor(() => expect(view.getByTestId('doctor-card-DR-1')).toBeTruthy());
    expect(search).toHaveBeenCalled();
  });

  it('says so when there are no departments, without a dead chip row', async () => {
    stubService([]);
    const view = renderDiscover();

    expect(await view.findByTestId('discover-department-filter-empty')).toBeTruthy();
    expect(view.getByText('No departments to filter by yet.')).toBeTruthy();
    expect(view.queryByTestId('discover-department-all')).toBeNull();
  });

  it('shows an error with Try again, keeps the search working, and recovers on retry', async () => {
    const { search, list } = stubService(new Error('boom'));
    const view = renderDiscover();

    expect(await view.findByTestId('discover-department-filter-error')).toBeTruthy();
    expect(view.getByText('Could not load departments.')).toBeTruthy();
    await waitFor(() => expect(view.getByTestId('doctor-card-DR-1')).toBeTruthy());
    expect(search).toHaveBeenCalled();
    expect(lastParams(search)).not.toHaveProperty('departmentId');

    list.mockResolvedValue(DEPARTMENTS);
    await act(async () => {
      fireEvent.press(view.getByTestId('discover-department-filter-retry'));
    });

    expect(await view.findByTestId('discover-department-DP-1')).toBeTruthy();
    expect(view.queryByTestId('discover-department-filter-error')).toBeNull();
  });

  it('has an accessible retry button', async () => {
    stubService(new Error('boom'));
    const view = renderDiscover();

    const retry = await view.findByTestId('discover-department-filter-retry');
    expect(retry.props.accessibilityRole).toBe('button');
    expect(retry.props.accessibilityLabel).toBe('Try again');
  });

  it('renders the Arabic copy', async () => {
    stubService([]);
    const view = renderWithProviders(
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          <Stack.Screen name="DiscoverRoot" component={DiscoverScreen} />
        </Stack.Navigator>
      </NavigationContainer>,
      { locale: 'ar' },
    );
    fireEvent.press(view.getByTestId('discover-filters'));

    expect(await view.findByText('لا توجد أقسام للتصفية بها حتى الآن.')).toBeTruthy();
  });
});
