import {
  createNavigationContainerRef,
  NavigationContainer,
  StackActions,
  type ParamListBase,
} from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, waitFor } from '@testing-library/react-native';
import { Animated } from 'react-native';

import { BookingFlow } from '@/features/appointments/booking/BookingFlow';
import { appointmentService } from '@/features/appointments/service';
import type { AuthService, SignInResult } from '@/features/auth/model/types';
import { SessionProvider } from '@/features/auth/SessionProvider';
import { createTokenStorage } from '@/features/auth/storage';
import { createInMemorySecureStore } from '@/storage/secure-store';
import { renderWithProviders } from '@/test/render';

import { AppTabs } from './AppTabs';

const RootStack = createNativeStackNavigator();

/**
 * Leaving a tab and coming back shows that tab's ROOT (owner decision,
 * 2026-12-12).
 *
 * The tab stacks stay mounted when their tab loses focus, so before
 * `popToTopOnBlur` a patient who opened the assistant, switched to Profile
 * and came back to Home found the assistant still on screen. The pop runs
 * after the switch and is asynchronous, so every assertion about it waits.
 *
 * The real `AppTabs` runs under a root stack, as `RootNavigator` gives it,
 * so the cross-tab jumps (`navigate('Tabs', { screen: …, params: … })`)
 * resolve exactly as they do in the app.
 */

const SIGNED_IN: SignInResult = {
  tokens: { accessToken: 'access-1', refreshToken: 'refresh-1' },
  identity: {
    subjectId: 'subject-1',
    role: 'patient',
    displayName: 'Sara Ahmed',
    email: 'sara@example.com',
    emailVerified: true,
  },
};

const WAIT = { timeout: 10_000 };

function renderApp() {
  const authService = {
    refresh: jest.fn(() => Promise.resolve(SIGNED_IN)),
    logout: jest.fn(() => Promise.resolve()),
    reportActivity: jest.fn(() => Promise.resolve()),
  } as unknown as AuthService;
  const navigationRef = createNavigationContainerRef<ParamListBase>();

  const view = renderWithProviders(
    <SessionProvider
      authService={authService}
      tokenStorage={createTokenStorage(createInMemorySecureStore())}
    >
      <NavigationContainer ref={navigationRef}>
        <RootStack.Navigator screenOptions={{ headerShown: false }}>
          <RootStack.Screen name="Tabs" component={AppTabs} />
          <RootStack.Screen
            name="Booking"
            component={BookingFlow as never}
            options={{ presentation: 'fullScreenModal' }}
          />
        </RootStack.Navigator>
      </NavigationContainer>
    </SessionProvider>,
  );
  return { ...view, navigationRef };
}
type App = ReturnType<typeof renderApp>;

/** The names of the routes in one tab's stack, bottom first. */
function stackOf(app: App, tab: string): readonly string[] | undefined {
  const tabs = app.navigationRef.getRootState()?.routes[0]?.state;
  return tabs?.routes.find((route) => route.name === tab)?.state?.routes.map((r) => r.name);
}

/**
 * Presses a tab. The tab bar is not drawn on the Medora AI chat
 * (`AppTabs`), so from there the same tab switch is made through the
 * navigation ref, as a deep link or a notification would: the current
 * tab's label pops its stack to the root, any other one switches tabs. *
 * The tab bar renders last, so the last match for a label is the tab.
 */
async function pressTab(app: App, label: string) {
  if (app.queryByTestId('floating-tab-bar') === null) {
    const tabs = app.navigationRef.getRootState()?.routes[0]?.state;
    const current = tabs?.routes[tabs.index ?? 0]?.name;
    await act(async () => {
      if (current === `${label}Tab`) app.navigationRef.dispatch(StackActions.popToTop());
      else app.navigationRef.navigate('Tabs', { screen: `${label}Tab` });
    });
    return;
  }
  const matches = app.getAllByText(label);
  await act(async () => {
    fireEvent.press(matches[matches.length - 1]);
  });
}

async function openTab(app: App, label: string, testId: string) {
  await pressTab(app, label);
  await waitFor(() => expect(app.getByTestId(testId)).toBeTruthy(), WAIT);
}

async function press(app: App, testId: string) {
  // Some controls only render once an async answer has arrived, so wait
  // for the control before pressing it.
  await waitFor(() => expect(app.getByTestId(testId)).toBeTruthy(), WAIT);
  await act(async () => {
    fireEvent.press(app.getByTestId(testId));
  });
}

async function start() {
  const app = renderApp();
  await waitFor(() => expect(app.getByTestId('home-screen')).toBeTruthy(), WAIT);
  return app;
}

describe('leaving a tab and returning shows its root', () => {
  it('Home → assistant → Profile → Home shows Home, not the assistant', async () => {
    const app = await start();
    await press(app, 'home-assistant-card');
    await waitFor(() => expect(app.getByTestId('ai-chat-screen')).toBeTruthy(), WAIT);
    expect(stackOf(app, 'HomeTab')).toEqual(['HomeRoot', 'AiChat']);

    await openTab(app, 'Profile', 'profile-screen');
    await pressTab(app, 'Home');

    await waitFor(() => expect(app.queryByTestId('ai-chat-screen')).toBeNull(), WAIT);
    expect(stackOf(app, 'HomeTab')).toEqual(['HomeRoot']);
    expect(app.getByTestId('home-screen')).toBeTruthy();
    expect(app.getByTestId('tab-HomeTab').props.accessibilityState).toEqual({ selected: true });
  });

  it('hides the tab bar on the assistant chat and brings it back on leaving', async () => {
    const app = await start();
    expect(app.getByTestId('floating-tab-bar')).toBeTruthy();
    await press(app, 'home-assistant-card');
    await waitFor(() => expect(app.getByTestId('ai-chat-screen')).toBeTruthy(), WAIT);
    await waitFor(() => expect(app.queryByTestId('floating-tab-bar')).toBeNull(), WAIT);

    await act(async () => {
      app.navigationRef.goBack();
    });
    await waitFor(() => expect(app.getByTestId('home-screen')).toBeTruthy(), WAIT);
    await waitFor(() => expect(app.getByTestId('floating-tab-bar')).toBeTruthy(), WAIT);
    expect(app.getByTestId('tab-HomeTab').props.accessibilityState).toEqual({ selected: true });
  });

  it('Discover → a doctor → Home → Discover shows Discover', async () => {
    const app = await start();
    await openTab(app, 'Discover', 'discover-screen');
    await waitFor(() => expect(app.getByTestId('doctor-card-DR-1001')).toBeTruthy(), WAIT);
    await press(app, 'doctor-card-DR-1001');
    await waitFor(() => expect(app.getByTestId('doctor-profile-screen')).toBeTruthy(), WAIT);

    await openTab(app, 'Home', 'home-screen');
    await pressTab(app, 'Discover');

    await waitFor(() => expect(app.queryByTestId('doctor-profile-screen')).toBeNull(), WAIT);
    expect(stackOf(app, 'DiscoverTab')).toEqual(['DiscoverRoot']);
    expect(app.getByTestId('discover-screen')).toBeTruthy();
  });

  it('Appointments → an appointment → Profile → Appointments shows the list', async () => {
    const app = await start();
    await openTab(app, 'Appointments', 'appointments-screen');
    await waitFor(() => expect(app.getByTestId('appointment-card-APT-2001')).toBeTruthy(), WAIT);
    await press(app, 'appointment-card-APT-2001');
    await waitFor(() => expect(app.getByTestId('appointment-detail-screen')).toBeTruthy(), WAIT);

    await openTab(app, 'Profile', 'profile-screen');
    await pressTab(app, 'Appointments');

    await waitFor(() => expect(app.queryByTestId('appointment-detail-screen')).toBeNull(), WAIT);
    expect(stackOf(app, 'AppointmentsTab')).toEqual(['AppointmentsRoot']);
  });

  it('Messages → a thread → Home → Messages shows the list', async () => {
    const app = await start();
    await openTab(app, 'Messages', 'messages-screen');
    await waitFor(() => expect(app.getByTestId('conversation-CV-1')).toBeTruthy(), WAIT);
    await press(app, 'conversation-CV-1');
    await waitFor(() => expect(app.getByTestId('thread-screen')).toBeTruthy(), WAIT);

    await openTab(app, 'Home', 'home-screen');
    await pressTab(app, 'Messages');

    await waitFor(() => expect(app.queryByTestId('thread-screen')).toBeNull(), WAIT);
    expect(stackOf(app, 'MessagesTab')).toEqual(['MessagesRoot']);
  });

  it('Profile → a settings page → Home → Profile shows Profile', async () => {
    const app = await start();
    await openTab(app, 'Profile', 'profile-screen');
    await press(app, 'profile-to-preferences');
    await waitFor(() => expect(app.getByTestId('preferences-screen')).toBeTruthy(), WAIT);

    await openTab(app, 'Home', 'home-screen');
    await pressTab(app, 'Profile');

    await waitFor(() => expect(app.queryByTestId('preferences-screen')).toBeNull(), WAIT);
    expect(stackOf(app, 'ProfileTab')).toEqual(['ProfileRoot']);
  });

  it('needs one tap, not two', async () => {
    const app = await start();
    await openTab(app, 'Profile', 'profile-screen');
    await press(app, 'profile-to-preferences');
    await waitFor(() => expect(app.getByTestId('preferences-screen')).toBeTruthy(), WAIT);
    await openTab(app, 'Home', 'home-screen');

    // The one tap that comes back.
    await pressTab(app, 'Profile');

    await waitFor(() => expect(stackOf(app, 'ProfileTab')).toEqual(['ProfileRoot']), WAIT);
    expect(app.getByTestId('tab-ProfileTab').props.accessibilityState).toEqual({ selected: true });
  });
});

describe('a tab the patient is already back on', () => {
  afterEach(() => jest.restoreAllMocks());

  it('is not reset by the switch away from it finishing late', async () => {
    const app = await start();
    // Every tab transition is held, so the first one ends only after the
    // assistant has been opened: a slow phone, or two quick taps.
    const held: (() => void)[] = [];
    const parallel = Animated.parallel;
    jest.spyOn(Animated, 'parallel').mockImplementation((...args) => {
      const animation = parallel(...args);
      return { ...animation, start: (done) => void held.push(() => animation.start(done)) };
    });
    await openTab(app, 'Discover', 'discover-screen');
    await press(app, 'assistant-fab');
    expect(stackOf(app, 'HomeTab')).toEqual(['HomeRoot', 'AiChat']);

    expect(held.length).toBeGreaterThan(0);
    jest.restoreAllMocks();
    await act(async () => {
      held.forEach((finish) => finish());
      await new Promise((resolve) => setTimeout(resolve, 100));
    });

    expect(stackOf(app, 'HomeTab')).toEqual(['HomeRoot', 'AiChat']);
    expect(app.getByTestId('ai-chat-screen')).toBeTruthy();
  });
});

describe('navigation inside the active tab does not reset', () => {
  it('keeps Discover → hospitals → a hospital while the patient stays on Discover', async () => {
    const app = await start();
    await openTab(app, 'Discover', 'discover-screen');
    await press(app, 'discover-hospitals-card');
    await waitFor(
      () => expect(app.getAllByTestId(/^hospital-card-/).length).toBeGreaterThan(0),
      WAIT,
    );
    await act(async () => {
      fireEvent.press(app.getAllByTestId(/^hospital-card-/)[0]);
    });
    await waitFor(() => expect(app.getByTestId('hospital-screen')).toBeTruthy(), WAIT);

    // Nothing leaves the tab, so nothing pops.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(stackOf(app, 'DiscoverTab')).toEqual(['DiscoverRoot', 'Hospitals', 'Hospital']);
    expect(app.getByTestId('hospital-screen')).toBeTruthy();
  });
});

describe('a jump into a tab that was never opened has that tab’s root underneath', () => {
  it('Home bell → Notifications sits on ProfileRoot, and Back lands there', async () => {
    const app = await start();

    await press(app, 'home-header-notifications');
    await waitFor(() => expect(app.getByTestId('notifications-screen')).toBeTruthy(), WAIT);

    expect(stackOf(app, 'ProfileTab')).toEqual(['ProfileRoot', 'Notifications']);
    await act(async () => {
      app.navigationRef.goBack();
    });
    await waitFor(() => expect(stackOf(app, 'ProfileTab')).toEqual(['ProfileRoot']), WAIT);
    expect(app.getByTestId('profile-screen')).toBeTruthy();
  });

  it('leaving it and returning shows ProfileRoot, not Notifications', async () => {
    const app = await start();
    await press(app, 'home-header-notifications');
    await waitFor(() => expect(app.getByTestId('notifications-screen')).toBeTruthy(), WAIT);

    await openTab(app, 'Home', 'home-screen');
    await pressTab(app, 'Profile');

    await waitFor(() => expect(app.queryByTestId('notifications-screen')).toBeNull(), WAIT);
    expect(stackOf(app, 'ProfileTab')).toEqual(['ProfileRoot']);
  });

  it('Home appointment card → detail sits on AppointmentsRoot', async () => {
    const app = await start();
    await waitFor(() => expect(app.getByTestId('home-next-appointment-card')).toBeTruthy(), WAIT);

    await press(app, 'home-next-appointment-card');
    await waitFor(() => expect(app.getByTestId('appointment-detail-screen')).toBeTruthy(), WAIT);

    expect(stackOf(app, 'AppointmentsTab')).toEqual(['AppointmentsRoot', 'AppointmentDetail']);
  });
});

describe('Discover filters start over after a tab switch', () => {
  it('forgets what was typed into the hospital search', async () => {
    const app = await start();
    await openTab(app, 'Discover', 'discover-screen');
    await press(app, 'discover-hospitals-card');
    await waitFor(() => expect(app.getByTestId('hospitals-search')).toBeTruthy(), WAIT);
    await act(async () => {
      fireEvent.changeText(app.getByTestId('hospitals-search'), 'central');
    });
    expect(app.getByTestId('hospitals-search').props.value).toBe('central');

    await openTab(app, 'Home', 'home-screen');
    await pressTab(app, 'Discover');
    await waitFor(() => expect(app.queryByTestId('hospitals-screen')).toBeNull(), WAIT);

    await press(app, 'discover-hospitals-card');
    await waitFor(() => expect(app.getByTestId('hospitals-search')).toBeTruthy(), WAIT);
    expect(app.getByTestId('hospitals-search').props.value).toBe('');
  });

  it('forgets the comparison search and filters', async () => {
    const app = await start();
    await openTab(app, 'Discover', 'discover-screen');
    await press(app, 'discover-compare-card');
    await waitFor(() => expect(app.getByTestId('compare-search')).toBeTruthy(), WAIT);
    await act(async () => {
      fireEvent.changeText(app.getByTestId('compare-search'), 'heart');
    });
    expect(app.getByTestId('compare-search').props.value).toBe('heart');

    await openTab(app, 'Home', 'home-screen');
    await pressTab(app, 'Discover');
    await waitFor(() => expect(app.queryByTestId('compare-screen')).toBeNull(), WAIT);

    await press(app, 'discover-compare-card');
    await waitFor(() => expect(app.getByTestId('compare-search')).toBeTruthy(), WAIT);
    expect(app.getByTestId('compare-search').props.value).toBe('');
  });
});

describe('a request that resolves after the patient has left', () => {
  afterEach(() => jest.restoreAllMocks());

  it('does not throw them back to Home when the reschedule request is accepted late', async () => {
    let accept: () => void = () => undefined;
    const request = jest.spyOn(appointmentService, 'requestReschedule').mockImplementation(
      () =>
        new Promise((resolve) => {
          accept = () =>
            resolve({
              id: 'RR-1',
              appointmentId: 'APT-2001',
              status: 'pending',
              requestedSlot: { id: 'SL', startsAt: '2026-10-05T09:00:00.000Z', durationMin: 30 },
              note: null,
              decisionReason: null,
              createdAt: '2026-09-20T09:00:00.000Z',
              decidedAt: null,
            });
        }),
    );
    const app = await start();
    await openTab(app, 'Appointments', 'appointments-screen');
    await press(app, 'appointment-card-APT-2001');
    await press(app, 'appointment-reschedule');
    await waitFor(
      () => expect(app.getAllByTestId(/^reschedule-slot-/).length).toBeGreaterThan(0),
      WAIT,
    );
    await act(async () => {
      fireEvent.press(app.getAllByTestId(/^reschedule-slot-/)[0]);
    });
    await press(app, 'reschedule-submit');
    await waitFor(() => expect(request).toHaveBeenCalled(), WAIT);

    // Away to Profile while the request is still in flight; the Appointments
    // stack pops to its root underneath.
    await openTab(app, 'Profile', 'profile-screen');
    await waitFor(
      () => expect(stackOf(app, 'AppointmentsTab')).toEqual(['AppointmentsRoot']),
      WAIT,
    );

    await act(async () => {
      accept();
      await Promise.resolve();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(app.getByTestId('tab-ProfileTab').props.accessibilityState).toEqual({ selected: true });
    expect(app.getByTestId('tab-HomeTab').props.accessibilityState).toEqual({ selected: false });

    await pressTab(app, 'Appointments');
    await waitFor(
      () =>
        expect(app.getByTestId('tab-AppointmentsTab').props.accessibilityState).toEqual({
          selected: true,
        }),
      WAIT,
    );
    expect(stackOf(app, 'AppointmentsTab')).toEqual(['AppointmentsRoot']);
    expect(app.getByTestId('appointments-screen')).toBeTruthy();
  });
});

const settle = () =>
  act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
  });

describe('after booking from a doctor’s profile', () => {
  it('Discover is back at its root, not on the doctor just booked', async () => {
    const app = await start();
    await openTab(app, 'Discover', 'discover-screen');
    await press(app, 'doctor-card-DR-1001');
    await press(app, 'doctor-profile-book');
    await press(app, 'booking-to-time');
    await waitFor(
      () => expect(app.getAllByTestId(/^booking-slot-/).length).toBeGreaterThan(0),
      WAIT,
    );
    await act(async () => void fireEvent.press(app.getAllByTestId(/^booking-slot-/)[0]));
    await press(app, 'booking-to-reason');
    await press(app, 'booking-reason-option-other');
    await act(
      async () =>
        void fireEvent.changeText(app.getByTestId('booking-reason'), 'Ongoing chest pain'),
    );
    await press(app, 'booking-to-confirm');
    await press(app, 'booking-submit');
    await waitFor(() => expect(app.queryByTestId('booking-flow')).toBeNull(), WAIT);
    await waitFor(() => expect(app.getByTestId('home-screen')).toBeTruthy(), WAIT);
    await settle();

    await pressTab(app, 'Discover');
    await settle();
    expect(stackOf(app, 'DiscoverTab')).toEqual(['DiscoverRoot']);
  });
});

describe('the clinic moves an appointment to another doctor, then cancels it', () => {
  afterEach(() => jest.restoreAllMocks());

  it('the patient sees it on opening the appointment, and on the list on coming back to the tab', async () => {
    const realList = appointmentService.list.bind(appointmentService);
    const realGet = appointmentService.getById.bind(appointmentService);
    let moved = false;
    const change = <T extends { id: string }>(a: T): T =>
      moved && a.id === 'APT-2001'
        ? {
            ...a,
            status: 'cancelled',
            doctor: {
              ...(a as unknown as { doctor: object }).doctor,
              id: 'DR-9',
              fullName: 'Nadia Replacement',
            },
          }
        : a;
    const list = jest.spyOn(appointmentService, 'list').mockImplementation(async (scope, page) => {
      const answer = await realList(scope, page);
      return { ...answer, items: answer.items.map(change) };
    });
    jest
      .spyOn(appointmentService, 'getById')
      .mockImplementation(async (id) => change(await realGet(id)));

    const app = await start();
    await openTab(app, 'Appointments', 'appointments-screen');
    await waitFor(() => expect(app.getByTestId('appointment-card-APT-2001')).toBeTruthy(), WAIT);
    await openTab(app, 'Profile', 'profile-screen');
    await settle();

    // Ten minutes later: every cached answer is long past the 30 s staleTime.
    moved = true;
    const now = Date.now();
    jest.spyOn(Date, 'now').mockImplementation(() => now + 10 * 60_000);
    const before = list.mock.calls.length;

    await openTab(app, 'Appointments', 'appointments-screen');
    await press(app, 'appointment-card-APT-2001');
    await waitFor(() => expect(app.getByTestId('appointment-detail-screen')).toBeTruthy(), WAIT);
    await waitFor(
      () => expect(app.getAllByText(/Nadia Replacement/).length).toBeGreaterThan(0),
      WAIT,
    );

    await act(async () => app.navigationRef.goBack());
    await settle();
    expect(list.mock.calls.length).toBeGreaterThan(before);
    expect(app.queryAllByText(/Nadia Replacement/).length).toBeGreaterThan(0);
  });
});
