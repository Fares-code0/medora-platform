import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';

import Feather from '@expo/vector-icons/Feather';
import { createBottomTabNavigator, type BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { getFocusedRouteNameFromRoute, StackActions } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { OfflineBanner } from '@/components';
import { useToastClearance } from '@/components/feedback/Toast';
import {
  ScreenBottomClearanceContext,
  useKeyboardVisible,
} from '@/components/layout/screen-content';
import { AiChatScreen } from '@/features/ai/screens/AiChatScreen';
import { AiConversationsScreen } from '@/features/ai/screens/AiConversationsScreen';
import { DeprecationBanner } from '@/features/app-version/DeprecationBanner';
import { AppointmentDetailScreen } from '@/features/appointments/screens/AppointmentDetailScreen';
import { AppointmentsScreen } from '@/features/appointments/screens/AppointmentsScreen';
import { RescheduleRequestScreen } from '@/features/appointments/screens/RescheduleRequestScreen';
import { ConsentScreen } from '@/features/auth/screens/ConsentScreen';
import { ClinicScreen } from '@/features/clinic/screens/ClinicScreen';
import { DepartmentScreen } from '@/features/clinic/screens/DepartmentScreen';
import { DiscoverScreen } from '@/features/doctors/screens/DiscoverScreen';
import { DoctorProfileScreen } from '@/features/doctors/screens/DoctorProfileScreen';
import { EmergencyHeaderButton } from '@/features/emergency/components/EmergencyHeaderButton';
import { HealthRecordsScreen } from '@/features/health/screens/HealthRecordsScreen';
import { InsuranceScreen } from '@/features/health/screens/InsuranceScreen';
import { TestsScreen } from '@/features/health/screens/TestsScreen';
import { HomeScreen } from '@/features/home/screens/HomeScreen';
import { CompareHospitalsScreen } from '@/features/hospitals/compare/CompareHospitalsScreen';
import { HospitalDetailScreen } from '@/features/hospitals/screens/HospitalDetailScreen';
import { HospitalsScreen } from '@/features/hospitals/screens/HospitalsScreen';
import { MessagesScreen } from '@/features/messages/screens/MessagesScreen';
import { ThreadScreen } from '@/features/messages/screens/ThreadScreen';
import { NotificationPrefsScreen } from '@/features/notifications/screens/NotificationPrefsScreen';
import { NotificationsScreen } from '@/features/notifications/screens/NotificationsScreen';
import { formatUnreadBadge, unreadTabAnnouncement } from '@/features/notifications/unread';
import { useUnreadCount } from '@/features/notifications/useUnreadCount';
import { LinkRecordScreen } from '@/features/patient-link/screens/LinkRecordScreen';
import { EditProfileScreen } from '@/features/profile/screens/EditProfileScreen';
import { PreferencesScreen } from '@/features/profile/screens/PreferencesScreen';
import { PrivacyScreen } from '@/features/profile/screens/PrivacyScreen';
import { ProfileScreen } from '@/features/profile/screens/ProfileScreen';
import { SecurityScreen } from '@/features/profile/screens/SecurityScreen';
import { SupportScreen } from '@/features/support/screens/SupportScreen';
import { useT, type TranslateFn } from '@/i18n';
import { useTheme, type Theme } from '@/theme';

import {
  ASSISTANT_FAB_CLEARANCE,
  ASSISTANT_FAB_GAP,
  AssistantFab,
  isAssistantFabHidden,
} from './AssistantFab';
import { FloatingTabBar, useFloatingTabBarFootprint } from './FloatingTabBar';
import type {
  AppointmentsStackParamList,
  AppTabsParamList,
  DiscoverStackParamList,
  HomeStackParamList,
  MessagesStackParamList,
  ProfileStackParamList,
} from './routes';

/**
 * The signed-in shell: five tabs, each a stack.
 *
 * ── The persistent Emergency affordance ─────────────────────────────
 * `EmergencyHeaderButton` is in the header of every authenticated stack
 * (audit §13, checklist N-01), and since N-12 in every signed-out one
 * too — it moved to `features/emergency/components/` so `AuthStack` can
 * mount the same control rather than a second copy of it. That file
 * carries why it is labelled, why it is error-toned, and why its words
 * are not in the message catalogue.
 *
 * ── Records are not a tab ────────────────────────────────────────────
 * They live in the Profile stack. Five tabs is the platform maximum
 * before labels truncate at 375pt, and records are a reference surface
 * rather than a daily destination (audit §13).
 */

function stackOptions(theme: Theme) {
  return {
    headerStyle: { backgroundColor: theme.colors.background },
    headerTintColor: theme.colors.textPrimary,
    headerShadowVisible: false,
    contentStyle: { backgroundColor: theme.colors.background },
    headerRight: () => <EmergencyHeaderButton />,
  };
}

const HomeStack = createNativeStackNavigator<HomeStackParamList>();
function HomeNavigator() {
  const theme = useTheme();
  const t = useT();
  return (
    <HomeStack.Navigator screenOptions={stackOptions(theme)}>
      {/* "Medora" is a name; a name is not translated. */}
      <HomeStack.Screen name="HomeRoot" component={HomeScreen} options={{ title: 'Medora' }} />
      {/*
        The assistant lives here rather than in a sixth tab — five is the
        platform maximum before labels truncate at 375pt, and a surface
        that is not connected to anything must not displace one that is.
        It is reached from Home's banner and from the floating assistant
        button on every main tab (`AssistantFab`, below), and both open
        the chat directly: there is one assistant, "Medora AI". The server
        answers 503 until a provider is configured, and every screen says
        so.
      */}
      <HomeStack.Screen
        name="AiConversations"
        component={AiConversationsScreen}
        options={{ title: t('nav.title.assistant') }}
      />
      <HomeStack.Screen
        name="AiChat"
        component={AiChatScreen}
        options={{ title: t('nav.title.assistant') }}
      />
    </HomeStack.Navigator>
  );
}

const DiscoverStack = createNativeStackNavigator<DiscoverStackParamList>();
function DiscoverNavigator() {
  const theme = useTheme();
  const t = useT();
  return (
    <DiscoverStack.Navigator screenOptions={stackOptions(theme)}>
      <DiscoverStack.Screen
        name="DiscoverRoot"
        component={DiscoverScreen}
        options={{ title: t('nav.title.discover') }}
      />
      <DiscoverStack.Screen
        name="DoctorProfile"
        component={DoctorProfileScreen}
        options={{ title: t('nav.title.doctor') }}
      />
      <DiscoverStack.Screen
        name="Hospitals"
        component={HospitalsScreen}
        options={{ title: t('nav.title.hospitals') }}
      />
      <DiscoverStack.Screen
        name="CompareHospitals"
        component={CompareHospitalsScreen}
        options={{ title: t('nav.title.compareHospitals') }}
      />
      <DiscoverStack.Screen
        name="Hospital"
        component={HospitalDetailScreen}
        options={({ route }) => ({ title: route.params.hospitalName ?? t('nav.title.hospital') })}
      />
      <DiscoverStack.Screen
        name="Clinic"
        component={ClinicScreen}
        options={{ title: t('nav.title.clinic') }}
      />
      {/*
        The header title is the department's own name, which arrived in
        the route params — a fixed "Department" above a screen whose H1
        already says "Cardiology" wastes the one line a back-stack gives
        a patient to know where they are.
      */}
      <DiscoverStack.Screen
        name="Department"
        component={DepartmentScreen}
        options={({ route }) => ({ title: route.params.departmentName })}
      />
    </DiscoverStack.Navigator>
  );
}

const AppointmentsStack = createNativeStackNavigator<AppointmentsStackParamList>();
function AppointmentsNavigator() {
  const theme = useTheme();
  const t = useT();
  return (
    <AppointmentsStack.Navigator screenOptions={stackOptions(theme)}>
      <AppointmentsStack.Screen
        name="AppointmentsRoot"
        component={AppointmentsScreen}
        options={{ title: t('nav.title.appointments') }}
      />
      <AppointmentsStack.Screen
        name="AppointmentDetail"
        component={AppointmentDetailScreen}
        options={{ title: t('nav.title.appointment') }}
      />
      <AppointmentsStack.Screen
        name="RescheduleRequest"
        component={RescheduleRequestScreen}
        options={{ title: t('nav.title.rescheduleRequest') }}
      />
    </AppointmentsStack.Navigator>
  );
}

const MessagesStack = createNativeStackNavigator<MessagesStackParamList>();
function MessagesNavigator() {
  const theme = useTheme();
  const t = useT();
  return (
    <MessagesStack.Navigator screenOptions={stackOptions(theme)}>
      <MessagesStack.Screen
        name="MessagesRoot"
        component={MessagesScreen}
        options={{ title: t('nav.title.messages') }}
      />
      <MessagesStack.Screen
        name="Thread"
        component={ThreadScreen}
        options={{ title: t('nav.title.conversation') }}
      />
    </MessagesStack.Navigator>
  );
}

const ProfileStack = createNativeStackNavigator<ProfileStackParamList>();
function ProfileNavigator() {
  const theme = useTheme();
  const t = useT();
  return (
    <ProfileStack.Navigator screenOptions={stackOptions(theme)}>
      <ProfileStack.Screen
        name="ProfileRoot"
        component={ProfileScreen}
        options={{ title: t('nav.title.profile') }}
      />
      <ProfileStack.Screen
        name="EditProfile"
        component={EditProfileScreen}
        options={{ title: t('nav.title.yourDetails') }}
      />
      <ProfileStack.Screen
        name="HealthRecords"
        component={HealthRecordsScreen}
        options={{ title: t('nav.title.healthRecords') }}
      />
      <ProfileStack.Screen
        name="Tests"
        component={TestsScreen}
        options={{ title: t('nav.title.tests') }}
      />
      <ProfileStack.Screen
        name="Insurance"
        component={InsuranceScreen}
        options={{ title: t('nav.title.insurance') }}
      />
      <ProfileStack.Screen
        name="Notifications"
        component={NotificationsScreen}
        options={{ title: t('nav.title.notifications') }}
      />
      <ProfileStack.Screen
        name="NotificationPrefs"
        component={NotificationPrefsScreen}
        options={{ title: t('nav.title.notificationPrefs') }}
      />
      <ProfileStack.Screen
        name="Preferences"
        component={PreferencesScreen}
        options={{ title: t('nav.title.appearance') }}
      />
      <ProfileStack.Screen
        name="Privacy"
        component={PrivacyScreen}
        options={{ title: t('nav.title.privacy') }}
      />
      <ProfileStack.Screen
        name="Security"
        component={SecurityScreen}
        options={{ title: t('nav.title.security') }}
      />
      <ProfileStack.Screen
        name="Consent"
        component={ConsentScreen}
        options={{ title: t('nav.title.consent') }}
      />
      <ProfileStack.Screen
        name="Support"
        component={SupportScreen}
        options={{ title: t('nav.title.help') }}
      />
      <ProfileStack.Screen
        name="LinkRecord"
        component={LinkRecordScreen}
        options={{ title: t('link.title') }}
      />
    </ProfileStack.Navigator>
  );
}

const Tabs = createBottomTabNavigator<AppTabsParamList>();

/**
 * Screens that are a full-screen experience of their own: the tab bar is
 * not drawn while one is focused, and screens reserve no room for it.
 * Medora AI's chat is one — a messaging surface whose composer owns the
 * bottom edge. Leaving it (back, or any other screen) brings the bar back.
 */
const TAB_BAR_HIDDEN_ON: ReadonlySet<string> = new Set(['AiChat']);

function isTabBarHidden(focusedRouteName: string | undefined): boolean {
  return focusedRouteName !== undefined && TAB_BAR_HIDDEN_ON.has(focusedRouteName);
}

export function AppTabs() {
  const theme = useTheme();
  const t = useT();

  // The badge sits on Profile because the notification centre does
  // (`ProfileStack`, below). Records are not a tab and neither are
  // notifications; putting the badge on a tab the patient cannot reach
  // the feed from would be an indicator with no destination.
  //
  // Messages has no badge. M-04 is the row that would give it one and it
  // is blocked on BE-13 — an unread count this client cannot obtain is
  // not a badge to invent (F-07 says the same about push).
  const { count: unread } = useUnreadCount();
  const unreadBadge = formatUnreadBadge(unread);

  // The floating assistant button. The tab bar is the one place that
  // sees which screen is focused inside which tab, so it reports that
  // here (`ShellTabBar`), along with the navigation the button uses.
  const [focusedScreen, setFocusedScreen] = useState<string | undefined>(undefined);
  const tabNavigation = useRef<BottomTabBarProps['navigation'] | null>(null);
  const keyboardVisible = useKeyboardVisible();
  const tabBarFootprint = useFloatingTabBarFootprint();
  const fabVisible = !keyboardVisible && !isAssistantFabHidden(focusedScreen);
  // The tab bar floats over the screens (`FloatingTabBar`), so every
  // screen reserves its footprint — less the home-indicator inset, which
  // `useScreenContentStyle` already pads for — plus the assistant button's
  // while it shows. Both hide with the keyboard, and so does the clearance.
  const insets = useSafeAreaInsets();
  const bottomClearance =
    keyboardVisible || isTabBarHidden(focusedScreen)
      ? 0
      : Math.max(tabBarFootprint - insets.bottom, 0) + (fabVisible ? ASSISTANT_FAB_CLEARANCE : 0);
  useToastClearance(bottomClearance);
  const openAssistant = useCallback(() => {
    // `pop` re-aims an AiChat already in the Home stack (dropping History
    // above it) instead of pushing a second one; `initial: false` keeps the
    // Home root underneath when the stack has to be built for the first time.
    tabNavigation.current?.navigate('HomeTab', { screen: 'AiChat', initial: false, pop: true });
  }, []);

  return (
    <View style={styles.fill}>
      <OfflineBanner />
      {/* Advisory, so it sits with the offline banner rather than
          gating anything — W-06's `UpgradeGate` is the gate (W-07). */}
      <DeprecationBanner />
      <ScreenBottomClearanceContext.Provider value={bottomClearance}>
        <Tabs.Navigator
          // The floating pill with the sliding capsule (`FloatingTabBar`):
          // the same navigator and the same per-screen options, drawn
          // differently. Its colours come from the theme, so the tint
          // options the default bar read are not set here. Labels are
          // always visible: an icon-only tab bar is a memory test, and it
          // is the first thing to fail for a screen-reader user.
          tabBar={(props) => (
            <ShellTabBar
              {...props}
              onFocusedScreen={setFocusedScreen}
              navigationRef={tabNavigation}
            />
          )}
          // Leaving a tab pops its stack back to the root, so coming back
          // to it shows its root screen and not whatever was left open
          // (the assistant, a doctor, a settings page). Navigation inside
          // the active tab is untouched: the pop runs only when the tab
          // changes (`usePopTabOnLeave`). The drafts a patient had typed
          // live in `drafts/draft-store.ts`, in memory, so they survive it.
          screenOptions={{ headerShown: false }}
        >
          {/* No tab `initialParams`: the tab bar and FAB would re-push stale nested params. */}
          <Tabs.Screen
            name="HomeTab"
            component={HomeNavigator}
            options={{
              title: t('nav.tab.home'),
              tabBarIcon: ({ color, size }) => <TabIcon name="home" color={color} size={size} />,
            }}
          />
          <Tabs.Screen
            name="DiscoverTab"
            component={DiscoverNavigator}
            options={{
              title: t('nav.tab.discover'),
              tabBarIcon: ({ color, size }) => <TabIcon name="search" color={color} size={size} />,
            }}
          />
          <Tabs.Screen
            name="AppointmentsTab"
            component={AppointmentsNavigator}
            options={{
              title: t('nav.tab.appointments'),
              tabBarIcon: ({ color, size }) => (
                <TabIcon name="calendar" color={color} size={size} />
              ),
            }}
          />
          <Tabs.Screen
            name="MessagesTab"
            component={MessagesNavigator}
            options={{
              title: t('nav.tab.messages'),
              tabBarIcon: ({ color, size }) => <TabIcon name="message" color={color} size={size} />,
            }}
          />
          <Tabs.Screen
            name="ProfileTab"
            component={ProfileNavigator}
            options={{
              title: t('nav.tab.profile'),
              tabBarIcon: ({ color, size }) => <TabIcon name="user" color={color} size={size} />,
              // `?? undefined` rather than the `null` `formatUnreadBadge`
              // returns: React Navigation hides the badge for `undefined`
              // and renders an empty dot for `null`.
              tabBarBadge: unreadBadge ?? undefined,
              // `Badge`'s subtle-background pairing is for a badge inside
              // a themed surface; a tab-bar badge is a solid dot on the
              // tab bar's own colour, so it takes the full-strength tone
              // and `textInverse`, which inverts with the palette (white
              // on #c0271f in light, near-black on #f0908a in dark).
              tabBarBadgeStyle: {
                backgroundColor: theme.colors.error,
                color: theme.colors.textInverse,
              },
              // `tabBarBadge` is not announced by either screen reader, so
              // the count has to reach the label or it does not exist for
              // a VoiceOver user (S-02).
              tabBarAccessibilityLabel: unreadTabLabel(t, unread),
            }}
          />
        </Tabs.Navigator>
      </ScreenBottomClearanceContext.Provider>
      {fabVisible ? (
        <AssistantFab bottom={tabBarFootprint + ASSISTANT_FAB_GAP} onPress={openAssistant} />
      ) : null}
    </View>
  );
}

/**
 * Returns a tab to its root screen as soon as another tab replaces it.
 *
 * Not the navigator's own `popToTopOnBlur`: that pops when the tab transition
 * ends, without looking at where the patient is by then. Leaving Home and
 * opening the assistant at once had the late pop close the chat it had just
 * opened. Not the screens' `blur` event either: a full-screen modal such as
 * booking blurs the tab first, so a tab changed underneath it has no blur left
 * to give.
 */
function usePopTabOnLeave({ state, navigation }: Pick<BottomTabBarProps, 'state' | 'navigation'>) {
  const current = state.routes[state.index]?.key;
  const shown = useRef(current);

  useEffect(() => {
    if (shown.current === current) return;
    const left = navigation.getState().routes.find(({ key }) => key === shown.current)?.state;
    shown.current = current;
    if (left?.type !== 'stack' || left.key === undefined || left.routes.length < 2) return;
    navigation.dispatch({ ...StackActions.popToTop(), target: left.key });
  }, [current, navigation]);
}

/**
 * `FloatingTabBar`, plus the two things the shell needs from inside the
 * navigator: the name of the screen focused in the current tab
 * (`undefined` for a stack's initial screen), and the tab navigation the
 * assistant button navigates with.
 */
function ShellTabBar({
  onFocusedScreen,
  navigationRef,
  ...props
}: BottomTabBarProps & {
  readonly onFocusedScreen: (name: string | undefined) => void;
  readonly navigationRef: MutableRefObject<BottomTabBarProps['navigation'] | null>;
}) {
  const route = props.state.routes[props.state.index];
  const focused = route === undefined ? undefined : getFocusedRouteNameFromRoute(route);

  useEffect(() => {
    navigationRef.current = props.navigation;
  }, [navigationRef, props.navigation]);

  usePopTabOnLeave(props);

  useEffect(() => {
    onFocusedScreen(focused);
  }, [focused, onFocusedScreen]);

  if (isTabBarHidden(focused)) return null;
  return <FloatingTabBar {...props} />;
}

/**
 * The tab bar supplies a raw colour string (active/inactive tint), so
 * this is the one icon in the app that does not take a theme token. The
 * colour still comes FROM the theme — `screenOptions` sets both tints
 * from `theme.colors` — it just arrives through React Navigation.
 */
const TAB_GLYPHS = {
  home: 'home',
  search: 'search',
  calendar: 'calendar',
  message: 'message-circle',
  user: 'user',
} as const;

function TabIcon({
  name,
  color,
  size,
}: {
  name: keyof typeof TAB_GLYPHS;
  color: string;
  size: number;
}) {
  return <Feather name={TAB_GLYPHS[name]} size={size} color={color} />;
}

/**
 * "Profile", or "Profile, 3 unread notifications".
 *
 * `unreadTabAnnouncement` owns the rule — what counts, and the one/many
 * split — and the catalogue owns the sentence, so the label is correct in
 * both languages without either half knowing about the other.
 */
function unreadTabLabel(t: TranslateFn, count: number | undefined): string {
  const tab = t('nav.tab.profile');
  const announcement = unreadTabAnnouncement(count);
  if (announcement === null) return tab;
  return announcement.count === 1
    ? t('nav.tab.unreadOne', { tab })
    : t('nav.tab.unreadMany', { tab, count: announcement.count });
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  headerButton: { alignItems: 'center', flexDirection: 'row' },
});
