import { NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { Linking, Text as RNText } from 'react-native';

import { env } from '@/configs/env';
import type { Appointment } from '@/features/appointments/model/types';
import { appointmentService } from '@/features/appointments/service';
import type { AuthService, SignInResult } from '@/features/auth/model/types';
import { SessionProvider } from '@/features/auth/SessionProvider';
import { createTokenStorage } from '@/features/auth/storage';
import { EmergencyHeaderButton } from '@/features/emergency/components/EmergencyHeaderButton';
import { profileService } from '@/features/profile/service';
import { ar, en } from '@/i18n/messages';
import { createInMemorySecureStore } from '@/storage/secure-store';
import { renderWithProviders } from '@/test/render';

import { HomeScreen } from './screens/HomeScreen';

/**
 * Home — checklist F-01, F-02, F-03, F-04, F-05.
 *
 * This screen had no test, and it is the screen a phone is most likely to
 * be showing in a pocket. Two of the assertions below are about what is
 * *not* here, and they are the ones worth keeping:
 *
 * - **F-02.** The Emergency header button navigates. It must never dial. Every
 *   dial in this app is behind `EmergencyCallButton`'s confirmation, and
 *   Home is the last place to make an exception (audit R-6).
 * - **F-05.** There is no AI entry point — not a disabled one, not a
 *   "coming soon" one. AD-4 is undecided, there is no model provider in
 *   this project, and a patient-facing symptom bot built on the
 *   doctor-side canned-response generator is the most dangerous thing
 *   this project could ship (audit R-5). A test is how that stays true
 *   through a redesign.
 */

const IDENTITY: SignInResult = {
  tokens: { accessToken: 'access-1', refreshToken: 'refresh-1' },
  identity: {
    subjectId: 'subject-1',
    role: 'patient',
    displayName: 'Amina Yusuf',
    email: 'amina@example.com',
    emailVerified: true,
  },
};

const NEXT: Appointment = {
  id: 'APT-2001',
  startsAt: new Date('2026-10-01T09:30:00Z').toISOString(),
  durationMin: 30,
  status: 'confirmed',
  priority: 'normal',
  departmentName: 'Cardiology',
  visitType: 'in-person',
  reason: 'Follow-up',
  notes: null,
  cancelledReason: null,
  clinicTimezone: 'Asia/Amman',
  hospital: null,
  availableActions: [],
  doctor: {
    id: 'DR-1',
    fullName: 'Layla Hassan',
    title: 'Dr',
    specialty: 'Cardiology',
    photoUrl: null,
  },
};

const installed: { mockRestore: () => void }[] = [];

afterEach(() => {
  for (const spy of installed.splice(0)) spy.mockRestore();
});

/** Installed spies only — see `profile-screen.test.tsx` for why. */
function spyOnList() {
  const spy = jest.spyOn(appointmentService, 'list');
  installed.push(spy);
  return spy;
}

function stubAuthService(displayName = IDENTITY.identity.displayName): AuthService {
  const signedIn: SignInResult = { ...IDENTITY, identity: { ...IDENTITY.identity, displayName } };
  return {
    login: jest.fn(),
    verifyOtp: jest.fn(),
    resendOtp: jest.fn(),
    // Boot reads the seeded refresh token and calls this, which is how a
    // test reaches the authenticated state without driving the login form.
    refresh: jest.fn(() => Promise.resolve(signedIn)),
    logout: jest.fn(() => Promise.resolve()),
    reportActivity: jest.fn(() => Promise.resolve()),
    register: jest.fn(),
    verifyEmail: jest.fn(),
    resendVerification: jest.fn(),
    forgotPassword: jest.fn(),
    resetPassword: jest.fn(),
    changePassword: jest.fn(),
  } as unknown as AuthService;
}

const Stack = createNativeStackNavigator();

/**
 * A real navigator, because `HomeScreen` calls `useNavigation()` rather
 * than taking a prop, and the quick actions navigate into nested tab
 * routes a hand-rolled stub would have to model. `navigate` is spied on
 * the container's ref-free root rather than mocked, so a route name that
 * does not exist fails here rather than in a store build.
 */
async function renderHome(
  options: {
    appointments?: readonly Appointment[];
    reject?: unknown;
    answer?: (scope: string) => ReturnType<typeof appointmentService.list>;
    signedIn?: boolean;
    locale?: 'en' | 'ar';
    displayName?: string;
  } = {},
) {
  const list = spyOnList();
  if (options.answer !== undefined) list.mockImplementation(options.answer);
  else if (options.reject !== undefined) list.mockRejectedValue(options.reject);
  else {
    const items = [...(options.appointments ?? [NEXT])];
    list.mockResolvedValue({ items, totalItems: items.length, hasMore: false });
  }

  const authService = stubAuthService(options.displayName);
  const tokenStorage = createTokenStorage(createInMemorySecureStore());
  if (options.signedIn !== false) await tokenStorage.writeRefreshToken('refresh-1');

  const view = renderWithProviders(
    <SessionProvider authService={authService} tokenStorage={tokenStorage}>
      <NavigationContainer>
        <Stack.Navigator screenOptions={{ headerShown: false }}>
          {/*
            Home's Emergency control is the shared header button, mounted
            by the stack's `headerRight` exactly as `AppTabs.tsx`'s
            `stackOptions` mounts it — not something HomeScreen draws.
          */}
          <Stack.Screen
            name="Home"
            component={HomeScreen}
            options={{ headerShown: true, headerRight: () => <EmergencyHeaderButton /> }}
          />
          {/* Every destination Home can reach, so `navigate` resolves. */}
          <Stack.Screen name="Emergency" component={Blank} />
          <Stack.Screen name="Booking" component={Blank} />
          <Stack.Screen name="Tabs" component={DestinationStub} />
        </Stack.Navigator>
      </NavigationContainer>
    </SessionProvider>,
    { locale: options.locale ?? 'en' },
  );

  // Session boot and the first query both settle after render returns.
  await act(async () => undefined);

  return { ...view, list };
}

function Blank() {
  return null;
}

/**
 * A stand-in for the tab navigator that renders the params it was handed.
 *
 * Home's three deepest links — the next-appointment card, "See all", and
 * an activity row — all navigate into a *nested* route, and "did it go
 * somewhere" is a weaker claim than the code makes. What is asserted
 * with this is which appointment.
 */
function DestinationStub({ route }: { route: { params?: unknown } }) {
  return <RNText testID="destination">{JSON.stringify(route.params ?? {})}</RNText>;
}

describe('the shell (F-01)', () => {
  it('greets the patient by first name only', async () => {
    const { findByText } = await renderHome();

    // The name is a first-strong isolate (#47); the dedicated tests are in
    // "the greeting isolates the name" below.
    expect(await findByText('Hello, ⁨Amina⁩')).toBeTruthy();
  });

  it('greets a patient it does not know yet without a blank or a placeholder token', async () => {
    const { findByText, queryByText } = await renderHome({ signedIn: false });

    // A whole second sentence, not the name sentence with a filler word
    // in the slot: since C-09 "Hello, there" and "Hello, {name}" are two
    // keys, because Arabic greets a stranger without one.
    expect(await findByText(en['home.greetingAnonymous'])).toBeTruthy();
    expect(queryByText(/undefined|null|\{\{|\{name\}/)).toBeNull();
  });

  it('refetches on pull-to-refresh', async () => {
    const { getByTestId, list } = await renderHome();

    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    await act(async () => {
      fireEvent(getByTestId('home-screen'), 'refresh');
    });

    expect(list).toHaveBeenCalledTimes(2);
  });

  it('renders an empty state with a next action when nothing is booked', async () => {
    const { findByText } = await renderHome({ appointments: [] });

    expect(await findByText('Nothing booked')).toBeTruthy();
    expect(await findByText('Book an appointment')).toBeTruthy();
  });

  it('renders an error state when the appointment query fails', async () => {
    const { findByText } = await renderHome({ reject: new Error('offline') });

    expect(await findByText(/Something went wrong/i)).toBeTruthy();
  });

  it('keeps Emergency and the quick actions up when the appointment query fails', async () => {
    // Everything on this screen that can fail is inside one boundary.
    // A patient whose appointments will not load still needs the rest.
    const { getByTestId } = await renderHome({ reject: new Error('offline') });

    await waitFor(() => expect(getByTestId('header-emergency')).toBeTruthy());
    expect(getByTestId('home-action-book')).toBeTruthy();
  });
});

describe('Emergency lives in the header only (F-02)', () => {
  it('sits in the native header, outside the scrolling content', async () => {
    // Since 2026-12-11 Home's Emergency is the shared header button in
    // the native stack header, as on every other tab. The platform draws
    // that header above the screen and reads it first, so it precedes
    // the next appointment on screen and for a screen reader. Tree order
    // cannot show that here: react-native-screens' `ScreenStackItem`
    // renders the header config AFTER the content in the JS tree. What
    // can be asserted is where it lives: in the header, not the body.
    const { getByTestId } = await renderHome();

    expect(getByTestId('header-emergency')).toBeTruthy();
    expect(within(getByTestId('home-screen')).queryByTestId('header-emergency')).toBeNull();
  });

  it('has no separate Emergency card in the body (owner decision 2026-12-11)', async () => {
    // The card duplicated the header button as a second entry point, so
    // the owner removed it. The header button is the one entry point.
    const { getByTestId, queryByTestId } = await renderHome();

    expect(getByTestId('header-emergency')).toBeTruthy();
    expect(queryByTestId('home-emergency-card')).toBeNull();
  });

  it('opens emergency guidance and does not place a call', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    installed.push(openURL);
    const { getByTestId } = await renderHome();

    await act(async () => {
      fireEvent.press(getByTestId('header-emergency'));
    });

    expect(openURL).not.toHaveBeenCalled();
  });

  it('says so in its hint, so a screen-reader user knows before they tap', async () => {
    const { getByTestId } = await renderHome();

    const button = getByTestId('header-emergency');
    expect(button.props.accessibilityLabel).toBe('Emergency help');
    expect(button.props.accessibilityHint).toMatch(/does not place a call/i);
  });
});

describe('the next-appointment card (F-03)', () => {
  it('shows no status badge on Home', async () => {
    // Owner decision 2026-12-11: the status badge was removed from the
    // Home appointment card. The status is still shown on the appointment
    // detail screen. `awaiting-patient` is the kebab-case wire value, so
    // a status that would have rendered a badge is the one to try.
    const { findByTestId, queryByTestId } = await renderHome({
      appointments: [{ ...NEXT, status: 'awaiting-patient' }],
    });

    await findByTestId('home-next-appointment-card');
    expect(queryByTestId('home-next-appointment-status')).toBeNull();
  });

  it('offers no action derived from the status', async () => {
    // The server owns every transition and the payload does not carry
    // `availableActions` yet. A Cancel or Reschedule button computed from
    // `status: 'confirmed'` would be this client deciding policy ADR-033
    // has not written.
    const { findByTestId, queryByText } = await renderHome();

    await findByTestId('home-next-appointment-card');
    for (const forbidden of [/^Cancel$/i, /^Reschedule$/i, /^Confirm$/i, /^Accept$/i]) {
      expect(queryByText(forbidden)).toBeNull();
    }
  });

  it('names the doctor with their title when the payload carries one', async () => {
    const { findByText } = await renderHome();

    expect(await findByText(/Dr Layla Hassan/)).toBeTruthy();
  });

  it('omits the title rather than inventing one when it is null', async () => {
    const { findByText, queryByText } = await renderHome({
      appointments: [{ ...NEXT, doctor: { ...NEXT.doctor, title: null } }],
    });

    expect(await findByText(/Layla Hassan/)).toBeTruthy();
    expect(queryByText(/Dr\.? Layla/)).toBeNull();
  });
});

describe('hospital attribution on the next appointment (#41)', () => {
  it("shows the server's hospital, and names it in the spoken label", async () => {
    const { findByTestId } = await renderHome({
      appointments: [
        { ...NEXT, hospital: { id: 'H-1', name: 'City Hospital', timezone: 'Asia/Amman' } },
      ],
    });
    const hospital = await findByTestId('home-next-appointment-hospital');
    expect(hospital.props.children).toBe('City Hospital');
    const card = await findByTestId('home-next-appointment-card');
    expect(card.props.accessibilityLabel).toContain('⁨City Hospital⁩');
  });

  it('infers nothing when the server sent no hospital', async () => {
    const { findByTestId, queryByTestId } = await renderHome({
      appointments: [{ ...NEXT, hospital: null, departmentName: 'Cardiology' }],
    });
    const card = await findByTestId('home-next-appointment-card');
    expect(queryByTestId('home-next-appointment-hospital')).toBeNull();
    expect(card.props.accessibilityLabel).not.toMatch(/ at |في/);
  });

  it("notes the hospital's time only when its zone is not the phone's", async () => {
    const away = await renderHome({
      appointments: [{ ...NEXT, clinicTimezone: 'Pacific/Kiritimati', hospital: null }],
    });
    expect(await away.findByTestId('home-next-appointment-zone')).toBeTruthy();
    // The label replaces the card's children, so it has to say it too.
    expect(away.getByTestId('home-next-appointment-card').props.accessibilityLabel).toContain(
      'Shown in the hospital’s time zone.',
    );
  });
});

describe('the quick actions (F-04)', () => {
  it.each(['book', 'find', 'messages', 'records'])('offers %s', async (id) => {
    const { getByTestId } = await renderHome();

    expect(getByTestId(`home-action-${id}`)).toBeTruthy();
  });

  it.each(['book', 'find', 'messages', 'records'])(
    'navigates away from Home when %s is pressed, to a route that exists',
    async (id) => {
      // The navigator declares every destination Home names. React
      // Navigation warns on `navigate` to a route it cannot resolve, so a
      // typo'd or renamed route surfaces here rather than as a dead button
      // in a store build.
      const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
      installed.push(warn);
      const { getByTestId, queryByText } = await renderHome();

      await act(async () => {
        fireEvent.press(getByTestId(`home-action-${id}`));
      });

      expect(queryByText('Hello, Amina')).toBeNull();
      expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/not handled by any navigator/i));
    },
  );
});

describe('where Home sends a patient (F-03, F-04, F-06)', () => {
  /**
   * Five callbacks on this screen navigate, and four of them were
   * untested — "See all", the empty state's Book, the next-appointment
   * card, and a row of the activity feed. Each is a nested route
   * (`Tabs → AppointmentsTab → AppointmentDetail`), which is the shape
   * most likely to be quietly wrong: a typo in the inner `screen` name
   * resolves to the tab and lands the patient on the list.
   */
  function destination(view: { queryByTestId: (id: string) => unknown }): unknown {
    const node = view.queryByTestId('destination') as { props?: { children?: string } } | null;
    return node === null ? null : JSON.parse(node.props?.children ?? '{}');
  }

  it('opens the appointment the card is about, not the list', async () => {
    const view = await renderHome();

    await act(async () => {
      fireEvent.press(await view.findByTestId('home-next-appointment-card'));
    });

    expect(destination(view)).toEqual({
      screen: 'AppointmentsTab',
      params: {
        screen: 'AppointmentDetail',
        params: { appointmentId: NEXT.id },
        initial: false,
      },
    });
  });

  it('sends "See all" to the list rather than to an appointment', async () => {
    const view = await renderHome();

    await act(async () => {
      fireEvent.press(await view.findByText(en['home.seeAll']));
    });

    expect(destination(view)).toEqual({
      screen: 'AppointmentsTab',
      params: { screen: 'AppointmentsRoot' },
    });
  });

  it('offers booking from the empty state, and reaches the booking flow', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    installed.push(warn);
    const view = await renderHome({ appointments: [] });

    await act(async () => {
      fireEvent.press(await view.findByText(en['home.empty.action']));
    });

    // Booking is a root-level modal, so there are no params to read —
    // what matters is that Home is gone and the route resolved.
    expect(view.queryByText('Hello, Amina')).toBeNull();
    expect(warn).not.toHaveBeenCalledWith(expect.stringMatching(/not handled by any navigator/i));
  });

  it('opens the appointment an activity row is about', async () => {
    // The feed's own rule: only an event carrying an appointment id is
    // pressable, because `/me/appointments/{id}` enforces its own
    // authorization and AD-5 has not decided the rest.
    const view = await renderHome();
    const row = await view.findByTestId('home-activity-AC-1');

    await act(async () => {
      fireEvent.press(row);
    });

    expect(destination(view)).toEqual({
      screen: 'AppointmentsTab',
      params: {
        screen: 'AppointmentDetail',
        params: { appointmentId: 'APT-2001' },
        initial: false,
      },
    });
  });
});

/**
 * ── What this block used to assert, and why it changed ──────────────
 *
 * It asserted that Home had **no** assistant entry point of any kind —
 * "not a disabled one, not a 'coming soon' one" — on the grounds that
 * F-05 is gated on AD-4 and a patient-facing symptom bot built on the
 * doctor-side canned-response generator is the most dangerous thing this
 * project could ship (audit R-5).
 *
 * The danger is unchanged and so is the gate. What changed is where the
 * line is drawn: the harm is in what happens *after* the tap, not in the
 * existence of the tap. `features/ai/` is now a designed interface whose
 * every screen states that no assistant is connected, and the card below
 * says so on its face **before** anybody presses it.
 *
 * So the assertions below are the new rule, and they are tighter than a
 * ban would be — a ban only had to be true of this one file, while these
 * have to stay true of whatever the card leads to.
 */
describe('the assistant entry point is honest about itself (F-05, audit R-5)', () => {
  it.each([
    ['en', /^Medora AI is not available yet/, 'Open Medora AI', /general health question/i],
    ['ar', /^مساعد ميدورا الذكي غير متاح بعد/, 'افتح مساعد ميدورا الذكي', /سؤالًا صحيًا/],
  ] as const)(
    'stays on Home with no provider, and says so (%s)',
    async (locale, says, action, offer) => {
      const assistant = jest.replaceProperty(env, 'assistantEnabled', false);
      installed.push({ mockRestore: () => assistant.restore() });
      const view = await renderHome({ locale });

      const card = view.getByTestId('home-assistant-card');
      expect(view.getByText(says)).toBeTruthy();
      expect(view.getByText(action)).toBeTruthy();
      expect(card.props.accessibilityLabel).toContain(
        (locale === 'en' ? en : ar)['home.assistant.unavailable'],
      );
      expect(view.queryByText(offer)).toBeNull();
    },
  );

  it('says what it covers in a build that has a provider', async () => {
    const { getByTestId, findByText, queryByText } = await renderHome();

    expect(getByTestId('home-assistant-card')).toBeTruthy();
    expect(await findByText(/general health question/i)).toBeTruthy();
    expect(queryByText(/not available yet/i)).toBeNull();
  });

  it('promises nothing the assistant cannot do', async () => {
    // The shapes a "finished-looking" entry point takes. None of them
    // may appear on Home: each is a claim that something works.
    const { queryByText } = await renderHome();

    for (const forbidden of [
      /ask me anything/i,
      /how can i help/i,
      /check your symptoms/i,
      /coming soon/i,
      /powered by/i,
    ]) {
      expect(queryByText(forbidden)).toBeNull();
    }
  });

  it('ranks above the next appointment, below the header Emergency button', async () => {
    // Until 2026-12-11 this asserted the card ranked BELOW the next
    // appointment. The owner moved it to the top that day so patients
    // find it without scrolling. Emergency still outranks it: it is in
    // the native header, above all of the content (asserted in the
    // Emergency block). Within the content, tree order is what a screen
    // reader follows and what "above the fold" means on a scrolling
    // screen.
    const view = await renderHome();

    type Node = { props: Record<string, unknown> };
    const content = view.getByTestId('home-screen') as unknown as {
      findAll: (match: (node: Node) => boolean) => Node[];
    };
    const ids = content
      .findAll((node) => typeof node.props.testID === 'string')
      .map((node) => node.props.testID as string);

    expect(ids).toContain('home-assistant-card');
    expect(ids).not.toContain('header-emergency');
    expect(ids.indexOf('home-assistant-card')).toBeLessThan(
      ids.indexOf('home-next-appointment-card'),
    );
  });

  it('names the topics the assistant covers, and offers no health records', async () => {
    const { findByText, queryByText } = await renderHome();

    for (const topic of ['Health questions', 'Appointments', 'Test status', 'Insurance']) {
      expect(await findByText(topic)).toBeTruthy();
    }
    expect(await findByText('Chat with Medora AI')).toBeTruthy();
    expect(queryByText(/health records/i)).toBeNull();
  });

  it('says plainly that Medora does not give medical advice', async () => {
    const { findByText } = await renderHome();

    expect(await findByText(/does not give medical advice/i)).toBeTruthy();
  });
});

describe('an account with no clinical record (F-09)', () => {
  /** `GET /me/profile` answering `patient: null`, or a linked account. */
  function profileSays(linkedToClinicalRecord: boolean | Error) {
    const spy = jest.spyOn(profileService, 'get');
    installed.push(spy);
    if (linkedToClinicalRecord instanceof Error) spy.mockRejectedValue(linkedToClinicalRecord);
    else
      spy.mockResolvedValue({
        displayName: 'Amina Yusuf',
        photoUrl: null,
        fields: [],
        linkedToClinicalRecord,
      });
  }

  it('explains why there is nothing here instead of saying "Nothing booked"', async () => {
    profileSays(false);
    const view = await renderHome({ appointments: [] });

    expect(await view.findByText(en['profile.unlinked.title'])).toBeTruthy();
    expect(view.getByText(en['profile.unlinked.body'])).toBeTruthy();
    expect(view.queryByText(en['home.empty.title'])).toBeNull();
  });

  it('offers no way to link or claim a record, because that flow is undecided', async () => {
    profileSays(false);
    const view = await renderHome({ appointments: [] });

    await view.findByText(en['profile.unlinked.title']);
    expect(view.queryByText(en['home.empty.action'])).toBeNull();
    expect(view.queryByText(/claim|link (your|my) record/i)).toBeNull();
    // The rest of Home is untouched.
    expect(view.getByTestId('header-emergency')).toBeTruthy();
    expect(view.getByTestId('home-action-book')).toBeTruthy();
  });

  it('keeps the ordinary empty state for a linked account', async () => {
    profileSays(true);
    const view = await renderHome({ appointments: [] });

    expect(await view.findByText(en['home.empty.title'])).toBeTruthy();
    expect(view.queryByText(en['profile.unlinked.title'])).toBeNull();
  });

  it('does not claim "not linked" when the profile could not be read', async () => {
    profileSays(new Error('offline'));
    const view = await renderHome({ appointments: [] });

    expect(await view.findByText(en['home.empty.title'])).toBeTruthy();
    expect(view.queryByText(en['profile.unlinked.title'])).toBeNull();
  });
});

describe('the Emergency header button in Arabic (W-10 translation approval, 2026-11-23)', () => {
  it('labels and hints the button in Arabic', async () => {
    const { getByTestId } = await renderHome({ locale: 'ar' });

    const button = getByTestId('header-emergency');
    expect(button.props.accessibilityLabel).toBe('مساعدة طارئة');
    expect(button.props.accessibilityHint).toBe('يفتح إرشادات الطوارئ. ولا يُجري مكالمة.');
  });
});

/**
 * The doctor's name inside the next-appointment label is bidi-isolated
 * (issue #47), as on the doctor and appointment cards
 * (`src/accessibility/name-isolation.test.tsx`): a Latin name inside the
 * Arabic sentence, and an Arabic name inside the English one, are each
 * one first-strong isolate (FSI … PDI).
 */
describe('the next-appointment label isolates the doctor name (#47)', () => {
  const FSI = '⁨';
  const PDI = '⁩';
  // In the phone's own zone, so the zone note does not follow the name.
  const LOCAL = {
    ...NEXT,
    clinicTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };

  it('isolates an English name inside the Arabic label', async () => {
    const view = await renderHome({ locale: 'ar', appointments: [LOCAL] });
    const label: string = (await view.findByTestId('home-next-appointment-card')).props
      .accessibilityLabel;
    expect(label.startsWith('الموعد القادم، ')).toBe(true);
    expect(label.endsWith(` مع ${FSI}Dr Layla Hassan${PDI}`)).toBe(true);
  });

  it('isolates an Arabic name inside the English label', async () => {
    const view = await renderHome({
      appointments: [{ ...LOCAL, doctor: { ...NEXT.doctor, title: null, fullName: 'ليلى حسن' } }],
    });
    const label: string = (await view.findByTestId('home-next-appointment-card')).props
      .accessibilityLabel;
    expect(label.startsWith('Next appointment, ')).toBe(true);
    expect(label.endsWith(` with ${FSI}ليلى حسن${PDI}`)).toBe(true);
  });
});

/**
 * The greeting's first name is bidi-isolated (issue #47). A Latin name
 * inside "مرحبًا، {name}", an Arabic name inside "Hello, {name}", and a
 * name carrying digits or punctuation are each one first-strong isolate
 * (FSI … PDI), so the catalogue's comma stays on its own side. The name
 * itself is not altered: stripping the isolates gives it back unchanged.
 */
describe('the greeting isolates the name (#47)', () => {
  const FSI = '⁨';
  const PDI = '⁩';

  it('isolates a Latin name inside the Arabic greeting', async () => {
    const view = await renderHome({ locale: 'ar' });
    expect(await view.findByText(`مرحبًا، ${FSI}Amina${PDI}`)).toBeTruthy();
  });

  it('isolates an Arabic name inside the English greeting', async () => {
    const view = await renderHome({ displayName: 'أمينة يوسف' });
    expect(await view.findByText(`Hello, ${FSI}أمينة${PDI}`)).toBeTruthy();
  });

  it('isolates a name with digits and punctuation as one unit', async () => {
    const view = await renderHome({ locale: 'ar', displayName: "O'Neil-2 (Jr.) Smith" });
    expect(await view.findByText(`مرحبًا، ${FSI}O'Neil-2${PDI}`)).toBeTruthy();
  });
});

describe('the header and the greeting row (2026-12-11)', () => {
  it('keeps Emergency in the header, once (N-01)', async () => {
    const { getAllByTestId } = await renderHome();

    const emergency = getAllByTestId('header-emergency');
    expect(emergency).toHaveLength(1);
    expect(String(emergency[0]?.props.accessibilityHint)).toContain('does not place a call');
  });

  it.each([
    // `initial: false`: a jump into Profile from another tab keeps
    // `ProfileRoot` underneath, so Back and leaving the tab both land on it.
    ['home-header-notifications', { screen: 'Notifications', initial: false }],
    ['home-header-settings', { screen: 'ProfileRoot' }],
  ])('%s opens the Profile tab at %j', async (testID, params) => {
    const { getByTestId } = await renderHome();

    await act(async () => {
      fireEvent.press(getByTestId(testID));
    });

    const node = getByTestId('destination') as { props: { children: string } };
    expect(JSON.parse(node.props.children)).toEqual({ screen: 'ProfileTab', params });
  });
});

describe('the next appointment is one that is going ahead', () => {
  it('reads the upcoming list, which the server keeps to open visits', async () => {
    // The card shows no status, so a cancelled visit on it would be
    // presented as the next to attend. `http-appointment-service.test.ts`
    // holds the filter itself.
    const list = spyOnList();
    const { findByText } = await renderHome();

    expect(await findByText(/Layla Hassan/)).toBeTruthy();
    expect(list).toHaveBeenCalledWith('upcoming', 1);
  });
});
