import { createRef } from 'react';

import { NavigationContainer, type NavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { act, fireEvent, waitFor, within } from '@testing-library/react-native';
import { PixelRatio, StyleSheet, type ViewProps } from 'react-native';

import { env } from '@/configs/env';
import type { AuthService, SignInResult } from '@/features/auth/model/types';
import { SessionProvider } from '@/features/auth/SessionProvider';
import { createTokenStorage } from '@/features/auth/storage';
import { createInMemorySecureStore } from '@/storage/secure-store';
import { renderWithProviders } from '@/test/render';

import { AppTabs } from './AppTabs';

const RootStack = createNativeStackNavigator();

/**
 * The five tabs, and what is on every one of them — checklist U-03,
 * N-01, and the audit's §13 note about which surfaces earn a tab.
 *
 * `navigation.test.tsx` proves the *gate*: signed out lands on Welcome,
 * signed in lands on the shell. It never leaves Home, so four of the five
 * stacks had never been mounted by anything — `AppTabs.tsx` sat at 73.5%
 * with each unvisited navigator uncovered.
 *
 * What that missed is not the tab bar. It is the **header affordance**:
 * `stackOptions` puts Emergency on the header of every stack, and the
 * only way to find a stack that forgot it is to open that stack. N-01
 * requires Emergency within one tap from anywhere in the signed-in app,
 * and "anywhere" is the part a Home-only test cannot check.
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

/**
 * A signed-in shell. The Profile tab reads the session for its identity
 * header, so the provider is not optional scaffolding here — it is the
 * state these tabs exist in.
 */
function renderTabs({
  underRootStack = false,
  locale = 'en',
  containerRef,
}: {
  underRootStack?: boolean;
  locale?: 'en' | 'ar';
  containerRef?: React.RefObject<NavigationContainerRef<ReactNavigation.RootParamList> | null>;
} = {}) {
  const authService = {
    refresh: jest.fn(() => Promise.resolve(SIGNED_IN)),
    logout: jest.fn(() => Promise.resolve()),
    reportActivity: jest.fn(() => Promise.resolve()),
  } as unknown as AuthService;

  return renderWithProviders(
    <SessionProvider
      authService={authService}
      tokenStorage={createTokenStorage(createInMemorySecureStore())}
    >
      <NavigationContainer ref={containerRef}>
        {underRootStack ? (
          // The shape `RootNavigator` gives it, so Home's
          // `navigate('Tabs', …)` resolves.
          <RootStack.Navigator screenOptions={{ headerShown: false }}>
            <RootStack.Screen name="Tabs" component={AppTabs} />
          </RootStack.Navigator>
        ) : (
          <AppTabs />
        )}
      </NavigationContainer>
    </SessionProvider>,
    { locale },
  );
}

/**
 * Presses a tab by its label and waits for the screen behind it.
 *
 * The bottom tab bar takes its accessible name from the label text
 * rather than an `accessibilityLabel`, and the same word can appear on
 * the screen above it — Home's quick actions include a "Messages"
 * button. The tab bar renders last, so the last match is the tab.
 */
async function openTab(view: ReturnType<typeof renderTabs>, label: string, screenTestId: string) {
  const matches = view.getAllByText(label);
  await act(async () => {
    fireEvent.press(matches[matches.length - 1]);
  });
  await waitFor(() => expect(view.getByTestId(screenTestId)).toBeTruthy(), { timeout: 10_000 });
}

describe('the five tabs each mount their own stack', () => {
  it('starts on Home', async () => {
    const view = renderTabs();

    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });
  });

  it.each([
    ['Discover', 'discover-screen'],
    ['Appointments', 'appointments-screen'],
    ['Messages', 'messages-screen'],
    ['Profile', 'profile-screen'],
  ])('opens %s', async (label, testId) => {
    const view = renderTabs();
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });

    await openTab(view, label, testId);
  });
});

describe('Emergency is on every header (N-01)', () => {
  it.each([
    ['Home', 'home-screen'],
    ['Discover', 'discover-screen'],
    ['Appointments', 'appointments-screen'],
    ['Messages', 'messages-screen'],
    ['Profile', 'profile-screen'],
  ])('is reachable in one tap from %s', async (label, testId) => {
    // One tap from anywhere in the signed-in app. A stack whose
    // `screenOptions` forgot `headerRight` would fail here and nowhere
    // else, because the affordance is per-stack.
    const view = renderTabs();
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });

    if (testId !== 'home-screen') await openTab(view, label, testId);

    const buttons = view.getAllByTestId('header-emergency');
    expect(buttons.length).toBeGreaterThan(0);
    // And it says what it does NOT do: the tap opens guidance, it does
    // not place a call (audit R-6).
    expect(String(buttons[0]?.props.accessibilityHint)).toContain('does not place a call');
  });
});

/**
 * A host subtree as plain data — element type and every non-function
 * prop, children included — so two renders can be compared exactly.
 */
interface HostNode {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
  readonly children: readonly (HostNode | string)[];
}
function describeHost(node: unknown): HostNode | string {
  if (typeof node === 'string') return node;
  const element = node as {
    type: unknown;
    props: Record<string, unknown>;
    children: readonly unknown[];
  };
  const props = Object.fromEntries(
    Object.entries(element.props).filter(
      ([key, value]) => key !== 'children' && typeof value !== 'function',
    ),
  );
  return { type: element.type, props, children: element.children.map(describeHost) };
}

describe("Home's Emergency button is the other tabs' button (2026-12-11)", () => {
  it.each(['en', 'ar'] as const)(
    'renders the same element, with the same props, as Discover in %s',
    async (locale) => {
      // Owner, 2026-12-11: Home must reuse the shared header button, not
      // draw a look-alike. Home's header and Discover's are compared
      // node for node — type, label, hint, hit slop, style and children.
      const view = renderTabs({ locale });
      await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), {
        timeout: 10_000,
      });
      const [onHome] = view.getAllByTestId('header-emergency');
      const home = describeHost(onHome);

      await openTab(view, locale === 'en' ? 'Discover' : 'استكشاف', 'discover-screen');
      // Home stays mounted behind Discover, so pick the button that is
      // not Home's — never compare Home's with itself.
      const onDiscover = view.getAllByTestId('header-emergency').find((node) => node !== onHome);
      expect(onDiscover).toBeDefined();
      const discover = describeHost(onDiscover);

      expect(discover).toEqual(home);
    },
  );
});

describe('the floating tab bar (2026-12-11)', () => {
  it('marks exactly one tab selected, and moves the selection on a tap', async () => {
    const view = renderTabs();
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });

    expect(view.getByTestId('tab-HomeTab').props.accessibilityState).toEqual({ selected: true });
    expect(view.getByTestId('tab-DiscoverTab').props.accessibilityState).toEqual({
      selected: false,
    });

    await openTab(view, 'Discover', 'discover-screen');

    expect(view.getByTestId('tab-DiscoverTab').props.accessibilityState).toEqual({
      selected: true,
    });
    expect(view.getByTestId('tab-HomeTab').props.accessibilityState).toEqual({ selected: false });
  });

  it('is a transparent overlay that lets touches beside the pill through', async () => {
    const view = renderTabs();
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });

    const bar = view.getByTestId('floating-tab-bar');
    expect(bar.props.pointerEvents).toBe('box-none');
    expect(bar.props.style).toBeTruthy();
  });

  it.each([
    [1, 52],
    [1.6, 58],
  ])('is a compact, fully rounded pill at %sx text, with 44dp tabs', async (scale, height) => {
    const fontScale = jest.spyOn(PixelRatio, 'getFontScale').mockReturnValue(scale);
    try {
      const view = renderTabs();
      await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), {
        timeout: 10_000,
      });

      const pill = within(view.getByTestId('floating-tab-bar')).UNSAFE_getByProps({
        accessibilityRole: 'tablist',
      });
      const pillStyle = StyleSheet.flatten(pill.props.style);
      expect(pillStyle.height).toBe(height);
      const [background] = pill.findAll(
        (node: { props: ViewProps }) =>
          StyleSheet.flatten(node.props.style)?.borderRadius === height / 2,
      );
      expect(background).toBeDefined();

      for (const name of ['Home', 'Discover', 'Appointments', 'Messages', 'Profile']) {
        const tab = StyleSheet.flatten(view.getByTestId(`tab-${name}Tab`).props.style);
        expect(tab.minHeight).toBeGreaterThanOrEqual(44);
        expect(tab.minWidth).toBeGreaterThanOrEqual(44);
      }
      // The tabs fill the pill less its padding: that must clear the floor too.
      expect(height - pillStyle.padding * 2).toBeGreaterThanOrEqual(44);
    } finally {
      fontScale.mockRestore();
    }
  });

  it('follows a programmatic navigation the same way (Home → "Find a doctor")', async () => {
    // The selected state is driven by the navigator's state alone, so a
    // tab reached from a Home quick action looks exactly like a tapped one.
    const view = renderTabs({ underRootStack: true });
    await waitFor(() => expect(view.getByTestId('home-action-find')).toBeTruthy(), {
      timeout: 10_000,
    });

    await act(async () => {
      fireEvent.press(view.getByTestId('home-action-find'));
    });

    await waitFor(() => expect(view.getByTestId('discover-screen')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(view.getByTestId('tab-DiscoverTab').props.accessibilityState).toEqual({
      selected: true,
    });
  });
});

describe('the floating assistant button (2026-12-11)', () => {
  it.each([
    ['Home', 'home-screen'],
    ['Discover', 'discover-screen'],
    ['Appointments', 'appointments-screen'],
    ['Messages', 'messages-screen'],
    ['Profile', 'profile-screen'],
  ])('is on %s', async (label, testId) => {
    const view = renderTabs();
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });

    if (testId !== 'home-screen') await openTab(view, label, testId);

    expect(view.getByTestId('assistant-fab').props.accessibilityLabel).toBe('Medora AI');
  });

  it('stays on the tabs with no AI provider, and says it is not available yet', async () => {
    const assistant = jest.replaceProperty(env, 'assistantEnabled', false);
    try {
      const view = renderTabs();
      await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), {
        timeout: 10_000,
      });
      expect(view.getByTestId('assistant-fab').props.accessibilityHint).toBe(
        'Opens Medora AI, which is not available yet',
      );
      await openTab(view, 'Discover', 'discover-screen');
      expect(view.getByTestId('assistant-fab')).toBeTruthy();
    } finally {
      assistant.restore();
    }
  });

  it('opens the Medora AI chat directly, and is not shown on it', async () => {
    const view = renderTabs();
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });
    await openTab(view, 'Discover', 'discover-screen');

    await act(async () => {
      fireEvent.press(view.getByTestId('assistant-fab'));
    });

    await waitFor(() => expect(view.getByTestId('ai-chat-screen')).toBeTruthy(), {
      timeout: 10_000,
    });
    // The chat is full-screen: the tab bar is not drawn while it is open.
    await waitFor(() => expect(view.queryByTestId('floating-tab-bar')).toBeNull());
    await waitFor(() => expect(view.queryByTestId('assistant-fab')).toBeNull());
    // There is no assistant chooser to land on first.
    expect(view.queryByTestId('ai-home-screen')).toBeNull();
    expect(view.queryByTestId('ai-mode-general')).toBeNull();
    expect(view.queryByTestId('ai-mode-personal')).toBeNull();
  });

  it('re-aims the AiChat already in the Home stack instead of pushing a second one', async () => {
    const containerRef = createRef<NavigationContainerRef<ReactNavigation.RootParamList>>();
    const view = renderTabs({ containerRef });
    await waitFor(() => expect(view.getByTestId('home-screen')).toBeTruthy(), { timeout: 10_000 });
    const homeStack = () => {
      const root = containerRef.current?.getRootState();
      const home = root?.routes.find((r) => r.name === 'HomeTab');
      return (home?.state?.routes ?? []).map((r) => r.name);
    };

    // Home → chat → History, then away to another tab.
    await act(async () => {
      (containerRef.current as unknown as { navigate: (...a: unknown[]) => void }).navigate(
        'HomeTab',
        { screen: 'AiChat' },
      );
    });
    // (`ai-chat-screen` is also the resolving placeholder; History is not.)
    await waitFor(() => expect(view.getByTestId('ai-history')).toBeTruthy(), {
      timeout: 10_000,
    });
    await act(async () => {
      fireEvent.press(view.getByTestId('ai-history'));
    });
    await waitFor(() => expect(view.getByTestId('ai-conversations-screen')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(homeStack()).toEqual(['HomeRoot', 'AiChat', 'AiConversations']);
    await openTab(view, 'Discover', 'discover-screen');

    await act(async () => {
      fireEvent.press(view.getByTestId('assistant-fab'));
    });

    await waitFor(() => expect(view.getByTestId('ai-chat-screen')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(homeStack()).toEqual(['HomeRoot', 'AiChat']);
  }, 45_000);

  it("opens the Medora AI chat directly from Home's banner", async () => {
    const view = renderTabs({ underRootStack: true });
    await waitFor(() => expect(view.getByTestId('home-assistant-card')).toBeTruthy(), {
      timeout: 10_000,
    });

    await act(async () => {
      fireEvent.press(view.getByTestId('home-assistant-card'));
    });

    await waitFor(() => expect(view.getByTestId('ai-chat-screen')).toBeTruthy(), {
      timeout: 10_000,
    });
    expect(view.queryByTestId('ai-mode-general')).toBeNull();
  });
});
