import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import {
  NavigationContainer,
  createNavigationContainerRef,
  type NavigationState,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import type { QueryClient } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Text as RNText } from 'react-native';

import type {
  AppTabsParamList,
  AppointmentsStackParamList,
  HomeStackParamList,
  ProfileStackParamList,
  RootStackParamList,
} from '@/navigation/routes';
import { renderWithProviders } from '@/test/render';

import { BookingFlow } from './booking/BookingFlow';
import { resetAppointmentFixtures } from './fixtures/appointment-fixtures';
import { appointmentKeys } from './hooks';
import { appointmentService } from './service';

/**
 * Where a patient lands after booking — the regression suite for the
 * post-booking navigation defect.
 *
 * ── The defect ───────────────────────────────────────────────────────
 * On success the flow called `navigate('Tabs', { AppointmentsTab →
 * AppointmentDetail })` from inside the full-screen `Booking` modal. Since
 * React Navigation 7 a stack only reuses a route for NAVIGATE when it is
 * the current one (or `pop` is set), so that call PUSHED a second `Tabs`
 * on top of the modal. On a device it showed as the appointment detail in
 * a sheet over "Check and send", with the real tab bar underneath.
 *
 * The other booking suites mount `Booking` with a stub `Tabs` and cannot
 * see this: a duplicate stub renders the same text. This suite mirrors the
 * real shape — root stack, bottom tabs, a stack per tab — and asserts on
 * the navigation STATE, which is where the duplicate lived.
 */

const Root = createNativeStackNavigator<RootStackParamList>();
const Tabs = createBottomTabNavigator<AppTabsParamList>();
const HomeStack = createNativeStackNavigator<HomeStackParamList>();
const AppointmentsStack = createNativeStackNavigator<AppointmentsStackParamList>();
const ProfileStack = createNativeStackNavigator<ProfileStackParamList>();

const stub = (testID: string) =>
  function Stub() {
    return <RNText testID={testID}>{testID}</RNText>;
  };

const HomeRoot = stub('home-root');
const AiChat = stub('ai-chat');
const AppointmentsRoot = stub('appointments-root');
const AppointmentDetail = stub('appointment-detail');
const ProfileRoot = stub('profile-root');
const LinkRecord = stub('link-record');
const Emergency = stub('emergency');

function HomeNavigator() {
  return (
    <HomeStack.Navigator screenOptions={{ headerShown: false }}>
      <HomeStack.Screen name="HomeRoot" component={HomeRoot} />
      <HomeStack.Screen name="AiChat" component={AiChat} />
    </HomeStack.Navigator>
  );
}

function AppointmentsNavigator() {
  return (
    <AppointmentsStack.Navigator screenOptions={{ headerShown: false }}>
      <AppointmentsStack.Screen name="AppointmentsRoot" component={AppointmentsRoot} />
      <AppointmentsStack.Screen name="AppointmentDetail" component={AppointmentDetail} />
    </AppointmentsStack.Navigator>
  );
}

function ProfileNavigator() {
  return (
    <ProfileStack.Navigator screenOptions={{ headerShown: false }}>
      <ProfileStack.Screen name="ProfileRoot" component={ProfileRoot} />
      <ProfileStack.Screen name="LinkRecord" component={LinkRecord} />
    </ProfileStack.Navigator>
  );
}

function TabsNavigator() {
  return (
    <Tabs.Navigator screenOptions={{ headerShown: false }}>
      <Tabs.Screen name="HomeTab" component={HomeNavigator} />
      <Tabs.Screen name="AppointmentsTab" component={AppointmentsNavigator} />
      <Tabs.Screen name="ProfileTab" component={ProfileNavigator} />
    </Tabs.Navigator>
  );
}

const navigation = createNavigationContainerRef<RootStackParamList>();
let queryClient: QueryClient | null = null;

function renderApp() {
  const rendered = renderWithProviders(
    <NavigationContainer ref={navigation}>
      <Root.Navigator screenOptions={{ headerShown: false }}>
        <Root.Screen name="Tabs" component={TabsNavigator} />
        <Root.Screen name="Emergency" component={Emergency} options={{ presentation: 'modal' }} />
        <Root.Screen
          name="Booking"
          component={BookingFlow}
          options={{ presentation: 'fullScreenModal' }}
        />
      </Root.Navigator>
    </NavigationContainer>,
  );
  queryClient = rendered.queryClient;
  return rendered;
}

/** Route names of a navigator state, outermost first. */
function names(state: NavigationState | Partial<NavigationState> | undefined): string[] {
  return (state?.routes ?? []).map((route) => route.name);
}

function rootState(): NavigationState {
  const state = navigation.getRootState();
  if (state === undefined) throw new Error('navigation is not ready');
  return state;
}

/** The tab navigator's state inside the root's single `Tabs` route. */
function tabsState(): NavigationState {
  const tabs = rootState().routes.find((route) => route.name === 'Tabs');
  return tabs?.state as NavigationState;
}

function tabStack(tab: keyof AppTabsParamList): NavigationState | undefined {
  return tabsState().routes.find((route) => route.name === tab)?.state as
    NavigationState | undefined;
}

async function openBooking() {
  await screen.findByTestId('home-root');
  await act(async () => {
    navigation.navigate('Booking', {});
  });
  await screen.findByTestId('booking-flow');
}

async function walkToConfirm() {
  fireEvent.press((await screen.findAllByTestId(/^booking-doctor-/))[0]);
  fireEvent.press(await screen.findByTestId('booking-to-time'));
  fireEvent.press((await screen.findAllByTestId(/^booking-slot-/))[0]);
  fireEvent.press(screen.getByTestId('booking-to-reason'));
  fireEvent.press(await screen.findByTestId('booking-reason-option-other'));
  fireEvent.changeText(await screen.findByTestId('booking-reason'), 'Ongoing chest pain');
  fireEvent.press(screen.getByTestId('booking-to-confirm'));
  await screen.findByTestId('booking-submit');
}

async function submit() {
  await act(async () => {
    fireEvent.press(screen.getByTestId('booking-submit'));
  });
}

function apiError(kind: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(`API error: ${kind}`), { kind, ...extra });
}

beforeEach(() => {
  resetAppointmentFixtures();
});

afterEach(() => {
  queryClient?.unmount();
  queryClient?.clear();
  queryClient = null;
  jest.restoreAllMocks();
});

describe('after a booking the server confirmed', () => {
  it('closes the flow and returns to the existing Home tab, with one tab navigator', async () => {
    renderApp();
    await openBooking();
    await walkToConfirm();

    await submit();

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    // The root holds the ORIGINAL tabs and nothing else: no second `Tabs`
    // pushed over the modal, and no Booking left for Back to return to.
    expect(names(rootState())).toEqual(['Tabs']);
    const tabs = tabsState();
    expect(tabs.routes[tabs.index]?.name).toBe('HomeTab');
    expect(names(tabStack('HomeTab'))).toEqual(['HomeRoot']);
    expect(screen.getByTestId('home-root')).toBeTruthy();
  });

  it('does not open the appointment detail, as a screen or as a sheet', async () => {
    renderApp();
    await openBooking();
    await walkToConfirm();

    await submit();

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    expect(screen.queryByTestId('appointment-detail')).toBeNull();
    expect(names(tabStack('AppointmentsTab'))).not.toContain('AppointmentDetail');
  });

  it('returns the Home stack to its root rather than pushing another HomeRoot', async () => {
    renderApp();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('Tabs', { screen: 'HomeTab', params: { screen: 'AiChat' } });
    });
    await screen.findByTestId('ai-chat');
    await openBookingFromHere();
    await walkToConfirm();

    await submit();

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    expect(names(rootState())).toEqual(['Tabs']);
    expect(names(tabStack('HomeTab'))).toEqual(['HomeRoot']);
  });

  it('closes Emergency too when booking began there', async () => {
    renderApp();
    await screen.findByTestId('home-root');
    await act(async () => {
      navigation.navigate('Emergency');
    });
    await screen.findByTestId('emergency');
    await openBookingFromHere();
    expect(names(rootState())).toEqual(['Tabs', 'Emergency', 'Booking']);
    await walkToConfirm();

    await submit();

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    expect(names(rootState())).toEqual(['Tabs']);
  });

  it('refreshes the appointment lists, so the new one is in the Appointments tab', async () => {
    renderApp();
    await openBooking();
    await walkToConfirm();
    const invalidate = jest.spyOn(queryClient as QueryClient, 'invalidateQueries');

    await submit();

    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: appointmentKeys.all }));
  });
});

describe('a booking the server did not confirm', () => {
  it('stays in the flow with the error, and navigates nowhere', async () => {
    const book = jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValueOnce(apiError('server', { ref: 'REF-1' }));
    renderApp();
    await openBooking();
    await walkToConfirm();

    await submit();

    expect(await screen.findByTestId('booking-failure')).toBeTruthy();
    expect(names(rootState())).toEqual(['Tabs', 'Booking']);
    expect(screen.getByText('Step 5 of 5')).toBeTruthy();
    expect(book).toHaveBeenCalledTimes(1);
  });

  it('retries from the same step and then leaves once, without a second booking', async () => {
    const book = jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValueOnce(apiError('server', { ref: 'REF-1' }));
    renderApp();
    await openBooking();
    await walkToConfirm();
    await submit();
    await screen.findByTestId('booking-failure');

    await submit();

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    expect(book).toHaveBeenCalledTimes(2);
    expect(names(rootState())).toEqual(['Tabs']);
  });

  it('sends one request for a double tap on Send', async () => {
    const book = jest.spyOn(appointmentService, 'book');
    renderApp();
    await openBooking();
    await walkToConfirm();

    await act(async () => {
      fireEvent.press(screen.getByTestId('booking-submit'));
      fireEvent.press(screen.getByTestId('booking-submit'));
    });

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    expect(book).toHaveBeenCalledTimes(1);
  });
});

describe('an account that is not linked', () => {
  it('closes the flow onto the existing Profile tab’s link screen', async () => {
    jest
      .spyOn(appointmentService, 'book')
      .mockRejectedValueOnce(apiError('conflict', { code: 'patient_not_linked', detail: 'x' }));
    renderApp();
    await openBooking();
    await walkToConfirm();
    await submit();

    fireEvent.press(await screen.findByTestId('booking-failure-link'));

    await waitFor(() => expect(screen.queryByTestId('booking-flow')).toBeNull());
    expect(names(rootState())).toEqual(['Tabs']);
    const tabs = tabsState();
    expect(tabs.routes[tabs.index]?.name).toBe('ProfileTab');
    expect(names(tabStack('ProfileTab')).at(-1)).toBe('LinkRecord');
  });
});

/** Opens Booking from whatever is on screen, without expecting Home. */
async function openBookingFromHere() {
  await act(async () => {
    navigation.navigate('Booking', {});
  });
  await screen.findByTestId('booking-flow');
}
