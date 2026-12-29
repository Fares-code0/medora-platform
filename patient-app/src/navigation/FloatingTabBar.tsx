import { useCallback, type ComponentRef, useEffect, useMemo, useRef, useState } from 'react';

import { type BottomTabBarProps } from '@react-navigation/bottom-tabs';
import { CommonActions } from '@react-navigation/native';
import {
  Animated,
  PanResponder,
  Pressable,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { physicalLeftKey } from '@/accessibility/bidi';
import { useReducedMotion } from '@/accessibility/useReducedMotion';
import { useKeyboardVisible } from '@/components/layout/screen-content';
import { Text } from '@/components/Text';
import { useTheme } from '@/theme';
import { BRAND_GLOW } from '@/theme/ai-launcher-tokens';

import { capsuleXForFinger, indexAtX, shouldClaimDrag, withAlpha } from './tab-drag';

/**
 * The signed-in shell's tab bar: a floating pill with a sliding capsule.
 *
 * ── A floating overlay ───────────────────────────────────────────────
 * The root wrapper is `position: absolute` along the bottom edge with a
 * transparent background, so scrolled content is visible around and
 * (faintly) through the pill. Because it is no longer in flow the
 * navigator's scene is as tall as the screen; every screen reserves the
 * space the bar covers through `ScreenBottomClearanceContext`, which
 * `AppTabs` provides from `useFloatingTabBarFootprint`. The wrapper is
 * `pointerEvents="box-none"`: the transparent strips beside and above the
 * pill never swallow a tap meant for the content behind.
 *
 * ── Static and glass ─────────────────────────────────────────────────
 * At rest the pill is fairly opaque (surface at 0.92) so text scrolling
 * behind it stays unreadable. While a finger is held on it (after ~150 ms,
 * or as soon as a drag starts) it turns to "glass": a second layer fades in
 * with the website's `.medora-glass-frame` values (surface at 0.72, border
 * at 70%, inset highlight, same outer shadows) plus a top sheen, and the
 * capsule becomes a slightly enlarged lens (scale up to 1.06). One
 * `Animated.Value`, `glass` (0 to 1), drives every opacity and the scale,
 * all on the native driver. There is no real backdrop blur: that needs
 * `expo-blur`, which is not approved, so "glass" here is translucency only.
 * The hold is detected with the View's plain touch events, which are not
 * responder events and so can never steal a tap from a tab.
 *
 * ── Horizontal drag ──────────────────────────────────────────────────
 * A `PanResponder` on the track claims a gesture (in the capture phase)
 * once it moves more than 10 points horizontally and at least 1.5x more
 * horizontally than vertically (`shouldClaimDrag`). It never claims on
 * start, so taps reach the Pressables; when it does claim, the Pressable
 * is cancelled (`onPressOut` without `onPress`), so a drag is never also a
 * tap. While dragging the capsule follows the finger (clamped to the
 * track), only the tab under the finger shows as active, and responder
 * termination is refused. On release the hovered tab is activated through
 * exactly the tap path (`tabPress` with `canPreventDefault`, then
 * `navigate`) and the `state.index` effect springs the capsule into place;
 * releasing over the current tab, or a `preventDefault`ed press, springs it
 * back from the release handler.
 *
 * ── Why the capsule is driven by `state.index` only ──────────────────
 * Tap, drag release, a programmatic `navigate`, a deep link and the
 * hardware back button all end the same way: `state.index` changes. The
 * capsule springs from its current value to that tab's x and nothing else
 * (`Animated.spring`, critically damped enough not to wobble), so every
 * route to a tab looks identical. The effect does nothing while a drag is
 * in progress.
 *
 * ── Why physical x makes RTL correct ─────────────────────────────────
 * `onLayout` reports each item's x, and a gesture reports `moveX`, both in
 * physical coordinates. In an RTL layout the row is mirrored by Yoga, so
 * the first tab's x is already on the right. The capsule is pinned to the
 * physical left edge and translated by a measured x, and the finger's x is
 * hit-tested against the same measured rectangles, so the capsule lands on
 * the item whichever way the row runs. "Physical left" is the one place
 * the native direction matters: React Native swaps `left` and `right` in
 * an RTL layout by default, so a bare `left: 0` would anchor the capsule
 * to the right edge and the translate would push it off the pill.
 * `physicalLeftKey()` (`accessibility/bidi.ts`) picks the key that is
 * really the left edge. The track carries no border or padding, which
 * keeps its origin identical to the origin that key resolves against. The badge uses `end`, not `right`,
 * because that one is a position within the item rather than a measurement.
 *
 * ── Reduced motion ───────────────────────────────────────────────────
 * While the OS reduce-motion switch is on (or not yet known) the capsule
 * and the glass toggle jump with `setValue` instead of animating. Before
 * the active item has been measured no capsule is rendered, so there is no
 * flash at x = 0 on first paint.
 *
 * ── Accessibility ────────────────────────────────────────────────────
 * Screen readers use the per-tab buttons (`tablist` / `tab`, `selected`
 * from the navigator's real state, never from the drag). The drag is an
 * additional pointer gesture only; nothing is reachable solely by it.
 *
 * ── Behaviour copied from the default bar ────────────────────────────
 * Press and long-press mirror React Navigation's own `BottomTabBar`: a
 * press on the focused tab still emits `tabPress`, which is what lets
 * the navigator pop that tab's stack to its top.
 */

/**
 * Visual height of the pill itself at the default text size, without insets
 * or outer margins. Less the padding above and below, each tab is exactly
 * the 44dp touch floor, so this cannot go lower.
 */
export const FLOATING_TAB_BAR_HEIGHT = 52;

const ICON_SIZE = 22;
const LABEL_GAP = 1;
const BADGE_MIN = 18;
/** Every tab's share before its label is counted; keeps the shortest at 44dp. */
const TAB_BASE_SHARE = 8;
/** Gap between the capsule and the edges of the item it sits behind. */
const CAPSULE_INSET = 2;
/** How long a finger rests on the pill before it turns to glass. */
const GLASS_HOLD_MS = 150;
const GLASS_FADE_MS = 160;
/** Capsule scale at full glass. */
const LENS_SCALE = 1.06;
/** Spring for the capsule: a touch under critical damping, no wobble. */
const CAPSULE_SPRING = { damping: 24, stiffness: 200, mass: 1 } as const;

/**
 * The bar's vertical metrics for a given bottom safe-area inset. The pill
 * grows with the OS text size, so a large label is never clipped, and both
 * radii are half their own height, so the ends stay fully round.
 */
function useBarMetrics() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const top = theme.space[2];
  const bottom = Math.max(insets.bottom, theme.space[2]);
  const padding = theme.space[1];
  const labelHeight = theme.typography.caption.lineHeight ?? 0;
  const height = Math.max(
    FLOATING_TAB_BAR_HEIGHT,
    ICON_SIZE + LABEL_GAP + labelHeight + padding * 2,
  );
  return {
    top,
    bottom,
    padding,
    height,
    pillRadius: height / 2,
    capsuleRadius: height / 2 - padding,
    footprint: top + height + bottom,
  };
}

/**
 * Everything the bar covers from the bottom of the screen: the bottom
 * inset (or margin) + the pill + the gap above it. Zero is not returned
 * while the keyboard is up; callers that hide with the keyboard already
 * use `useKeyboardVisible` themselves.
 */
export function useFloatingTabBarFootprint(): number {
  return useBarMetrics().footprint;
}

interface Layout {
  readonly x: number;
  readonly width: number;
}

export function FloatingTabBar({ state, descriptors, navigation }: BottomTabBarProps) {
  const theme = useTheme();
  const { top, bottom, padding, height, pillRadius, capsuleRadius } = useBarMetrics();
  const keyboardVisible = useKeyboardVisible();
  const reducedMotion = useReducedMotion();

  const [layouts, setLayouts] = useState<Readonly<Record<string, Layout>>>({});
  const [hovered, setHovered] = useState<number | null>(null);
  const translateX = useRef(new Animated.Value(0)).current;
  const glass = useRef(new Animated.Value(0)).current;
  const positionedIndex = useRef<number | null>(null);
  const draggingRef = useRef(false);
  const hoveredRef = useRef<number | null>(null);
  const holdTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const trackPageX = useRef(0);
  const trackWidth = useRef(0);

  const onItemLayout = useCallback((key: string, event: LayoutChangeEvent) => {
    const { x, width } = event.nativeEvent.layout;
    setLayouts((prev) => {
      const current = prev[key];
      if (current !== undefined && current.x === x && current.width === width) return prev;
      return { ...prev, [key]: { x, width } };
    });
  }, []);

  const activeKey = state.routes[state.index]?.key;
  const active = activeKey === undefined ? undefined : layouts[activeKey];
  const activeX = active?.x;

  const activate = useCallback(
    (index: number): boolean => {
      const route = state.routes[index];
      if (route === undefined) return false;
      const event = navigation.emit({
        type: 'tabPress',
        target: route.key,
        canPreventDefault: true,
      });
      if (state.index === index || event.defaultPrevented) return false;
      navigation.dispatch({
        ...CommonActions.navigate(route.name, route.params),
        target: state.key,
      });
      return true;
    },
    [navigation, state.index, state.key, state.routes],
  );

  const setGlass = useCallback(
    (on: boolean) => {
      glass.stopAnimation();
      if (reducedMotion) {
        glass.setValue(on ? 1 : 0);
        return;
      }
      Animated.timing(glass, {
        toValue: on ? 1 : 0,
        duration: GLASS_FADE_MS,
        useNativeDriver: true,
      }).start();
    },
    [glass, reducedMotion],
  );

  const springTo = useCallback(
    (target: number) => {
      if (reducedMotion) {
        translateX.setValue(target);
        return;
      }
      Animated.spring(translateX, {
        toValue: target,
        ...CAPSULE_SPRING,
        useNativeDriver: true,
      }).start();
    },
    [translateX, reducedMotion],
  );

  useEffect(() => {
    if (activeX === undefined || draggingRef.current) return;
    const target = activeX + CAPSULE_INSET;
    const indexChanged =
      positionedIndex.current !== null && positionedIndex.current !== state.index;
    positionedIndex.current = state.index;
    // First placement, a relayout of the same tab (rotation, font scale)
    // and reduced motion all jump; only a change of tab slides.
    if (!indexChanged || reducedMotion) {
      translateX.setValue(target);
      return;
    }
    const animation = Animated.spring(translateX, {
      toValue: target,
      ...CAPSULE_SPRING,
      useNativeDriver: true,
    });
    animation.start();
    return () => animation.stop();
  }, [activeX, state.index, reducedMotion, translateX]);

  // The gesture handlers are created once; they read what they need from
  // here so they never act on a stale render.
  const latest = useRef({ state, layouts, activate, setGlass, springTo });
  useEffect(() => {
    latest.current = { state, layouts, activate, setGlass, springTo };
  });

  useEffect(
    () => () => {
      if (holdTimer.current !== null) clearTimeout(holdTimer.current);
    },
    [],
  );

  const clearHold = useCallback(() => {
    if (holdTimer.current !== null) {
      clearTimeout(holdTimer.current);
      holdTimer.current = null;
    }
  }, []);

  const onTouchStart = useCallback(() => {
    clearHold();
    holdTimer.current = setTimeout(() => {
      holdTimer.current = null;
      latest.current.setGlass(true);
    }, GLASS_HOLD_MS);
  }, [clearHold]);

  const onTouchEnd = useCallback(() => {
    clearHold();
    latest.current.setGlass(false);
  }, [clearHold]);

  const panResponder = useMemo(() => {
    const itemLayouts = () => {
      const { state: s, layouts: l } = latest.current;
      return s.routes.map((r) => l[r.key]);
    };
    const fingerX = (moveX: number) => moveX - trackPageX.current;
    const followFinger = (moveX: number) => {
      const { state: s, layouts: l } = latest.current;
      const x = fingerX(moveX);
      const itemWidth = l[s.routes[s.index]?.key ?? '']?.width ?? 0;
      translateX.setValue(capsuleXForFinger(x, itemWidth, trackWidth.current) + CAPSULE_INSET);
      const next = indexAtX(x, itemLayouts());
      if (next !== null && next !== hoveredRef.current) {
        hoveredRef.current = next;
        setHovered(next);
      }
    };
    const finish = () => {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      const target = hoveredRef.current;
      hoveredRef.current = null;
      setHovered(null);
      const {
        state: s,
        layouts: l,
        activate: go,
        setGlass: glassTo,
        springTo: spring,
      } = latest.current;
      glassTo(false);
      const navigated = target !== null && target !== s.index && go(target);
      if (navigated) return; // the state.index effect springs the capsule
      const home = l[s.routes[s.index]?.key ?? ''];
      if (home !== undefined) spring(home.x + CAPSULE_INSET);
    };

    return PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponderCapture: (_, g) => shouldClaimDrag(g.dx, g.dy),
      onPanResponderTerminationRequest: () => !draggingRef.current,
      onPanResponderGrant: (_, g) => {
        translateX.stopAnimation();
        draggingRef.current = true;
        clearHold();
        latest.current.setGlass(true);
        trackRef.current?.measureInWindow((pageX) => {
          trackPageX.current = pageX;
          if (draggingRef.current) followFinger(g.moveX);
        });
        followFinger(g.moveX);
      },
      onPanResponderMove: (_, g) => followFinger(g.moveX),
      onPanResponderRelease: finish,
      onPanResponderTerminate: finish,
    });
  }, [translateX, clearHold]);

  // Built once: rebuilt on every render, a node created mid-fade would
  // start from the JS-side value the native driver has left stale.
  const { staticOpacity, glassOpacity, lensScale } = useMemo(
    () => ({
      staticOpacity: glass.interpolate({
        inputRange: [0, 1],
        outputRange: [1, 0],
        extrapolate: 'clamp',
      }),
      glassOpacity: glass.interpolate({
        inputRange: [0, 1],
        outputRange: [0, 1],
        extrapolate: 'clamp',
      }),
      lensScale: glass.interpolate({
        inputRange: [0, 1],
        outputRange: [1, LENS_SCALE],
        extrapolate: 'clamp',
      }),
    }),
    [glass],
  );

  // The bar unmounts its track while the keyboard is up, so a gesture in
  // flight may never see its release: put everything back at rest.
  useEffect(() => {
    if (!keyboardVisible) return;
    clearHold();
    if (draggingRef.current) {
      draggingRef.current = false;
      hoveredRef.current = null;
      setHovered(null);
    }
    latest.current.setGlass(false);
  }, [keyboardVisible, clearHold]);

  if (keyboardVisible) return null;

  const dark = theme.scheme === 'dark';
  const staticShadow = dark
    ? '0px 2px 6px rgba(11, 13, 15, 0.4), 0px 14px 30px -10px rgba(11, 13, 15, 0.7)'
    : '0px 2px 6px rgba(6, 17, 31, 0.06), 0px 12px 28px -10px rgba(6, 17, 31, 0.28)';
  const glassShadow = dark
    ? `inset 0px 1px 0px rgba(255, 255, 255, 0.06), ${staticShadow}`
    : `inset 0px 1px 0px rgba(255, 255, 255, 0.55), ${staticShadow}`;
  const shownIndex = hovered ?? state.index;

  return (
    <View
      testID="floating-tab-bar"
      pointerEvents="box-none"
      style={[
        styles.outer,
        { paddingHorizontal: theme.space[3], paddingTop: top, paddingBottom: bottom },
      ]}
    >
      <View
        accessibilityRole="tablist"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onTouchCancel={onTouchEnd}
        style={{ height, padding }}
      >
        <Animated.View
          pointerEvents="none"
          style={[
            styles.layer,
            {
              opacity: staticOpacity,
              borderRadius: pillRadius,
              backgroundColor: withAlpha(theme.colors.surface, 0.92),
              borderColor: theme.colors.border,
              boxShadow: staticShadow,
            },
          ]}
        />
        <Animated.View
          pointerEvents="none"
          style={[
            styles.layer,
            {
              opacity: glassOpacity,
              borderRadius: pillRadius,
              backgroundColor: withAlpha(theme.colors.surface, 0.72),
              borderColor: withAlpha(theme.colors.border, 0.7),
              // `.medora-glass-frame` draws a 1px edge; the resting layer keeps a hairline.
              borderWidth: 1,
              boxShadow: glassShadow,
            },
          ]}
        />
        <Animated.View
          pointerEvents="none"
          style={[
            styles.sheen,
            {
              opacity: glassOpacity,
              borderTopStartRadius: pillRadius,
              borderTopEndRadius: pillRadius,
              backgroundImage:
                'linear-gradient(180deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0))',
            },
          ]}
        />
        <View
          ref={trackRef}
          style={styles.track}
          onLayout={(event) => {
            trackWidth.current = event.nativeEvent.layout.width;
            // Where the track sits on screen, ahead of any drag: the grant
            // re-measures too, but asynchronously, and the first frame of
            // a drag must not use a stale origin.
            trackRef.current?.measureInWindow((pageX) => {
              trackPageX.current = pageX;
            });
          }}
          {...panResponder.panHandlers}
        >
          {active === undefined ? null : (
            <Animated.View
              pointerEvents="none"
              style={[
                styles.capsule,
                {
                  // Pinned to the PHYSICAL left edge: the translate below is a
                  // measured physical x (see "Why physical x makes RTL correct").
                  [physicalLeftKey()]: 0,
                  width: Math.max(active.width - CAPSULE_INSET * 2, 0),
                  borderRadius: capsuleRadius,
                  backgroundColor: theme.colors.primarySubtle,
                  // The Medora AI launcher's own soft light.
                  boxShadow: BRAND_GLOW.soft,
                  transform: [{ translateX }, { scale: lensScale }],
                },
              ]}
            >
              <Animated.View
                pointerEvents="none"
                style={[
                  styles.lens,
                  {
                    opacity: glassOpacity,
                    borderRadius: capsuleRadius,
                    backgroundColor: dark
                      ? 'rgba(255, 255, 255, 0.10)'
                      : 'rgba(255, 255, 255, 0.35)',
                    borderColor: dark ? 'rgba(255, 255, 255, 0.12)' : 'rgba(255, 255, 255, 0.55)',
                    boxShadow: dark
                      ? 'inset 0px 1px 0px rgba(255, 255, 255, 0.06), 0px 4px 12px rgba(0, 0, 0, 0.25)'
                      : 'inset 0px 1px 0px rgba(255, 255, 255, 0.55), 0px 4px 12px rgba(6, 17, 31, 0.12)',
                  },
                ]}
              />
            </Animated.View>
          )}
          {state.routes.map((route, index) => {
            const descriptor = descriptors[route.key];
            if (descriptor === undefined) return null;
            const { options } = descriptor;
            const focused = state.index === index;
            const shown = shownIndex === index;
            const label =
              typeof options.tabBarLabel === 'string'
                ? options.tabBarLabel
                : (options.title ?? route.name);

            const onPress = () => {
              activate(index);
            };
            const onLongPress = () => {
              navigation.emit({ type: 'tabLongPress', target: route.key });
            };

            const color = shown ? theme.colors.primary : theme.colors.textTertiary;
            const badge = options.tabBarBadge;
            const badgeStyle = StyleSheet.flatten(options.tabBarBadgeStyle) as
              { backgroundColor?: unknown; color?: unknown } | undefined;
            const badgeBackground =
              typeof badgeStyle?.backgroundColor === 'string'
                ? badgeStyle.backgroundColor
                : theme.colors.error;
            const badgeColor =
              typeof badgeStyle?.color === 'string' ? badgeStyle.color : theme.colors.textInverse;

            return (
              <Pressable
                key={route.key}
                accessibilityRole="tab"
                accessibilityState={{ selected: focused }}
                accessibilityLabel={options.tabBarAccessibilityLabel ?? label}
                testID={options.tabBarButtonTestID ?? `tab-${route.name}`}
                onPress={onPress}
                onLongPress={onLongPress}
                onLayout={(event) => onItemLayout(route.key, event)}
                style={[
                  styles.item,
                  // A share by label length, not a fifth each: at 360dp
                  // "Appointments" is wider than a fifth and ran into its
                  // neighbours. Counted rather than measured, so the bold
                  // active label does not move the others.
                  {
                    flex: TAB_BASE_SHARE + label.length,
                    minHeight: theme.minTouchTarget,
                    minWidth: theme.minTouchTarget,
                  },
                ]}
              >
                {({ pressed }) => (
                  <View
                    style={[
                      styles.content,
                      { opacity: pressed ? 0.85 : 1, transform: [{ scale: pressed ? 0.94 : 1 }] },
                    ]}
                  >
                    <View>
                      {options.tabBarIcon?.({ focused: shown, color, size: ICON_SIZE })}
                      {badge === undefined || badge === null ? null : (
                        <View
                          style={[
                            styles.badge,
                            {
                              backgroundColor: badgeBackground,
                              minWidth: BADGE_MIN,
                              height: BADGE_MIN,
                            },
                          ]}
                        >
                          <Text
                            variant="caption"
                            allowFontScaling={false}
                            numberOfLines={1}
                            style={{ color: badgeColor, fontSize: 11, lineHeight: 14 }}
                          >
                            {String(badge)}
                          </Text>
                        </View>
                      )}
                    </View>
                    <Text
                      variant="caption"
                      color={shown ? 'primary' : 'textTertiary'}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.8}
                      style={{ fontWeight: shown ? '600' : '400' }}
                    >
                      {label}
                    </Text>
                  </View>
                )}
              </Pressable>
            );
          })}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: { position: 'absolute', start: 0, end: 0, bottom: 0 },
  layer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    start: 0,
    end: 0,
    borderWidth: StyleSheet.hairlineWidth,
  },
  sheen: {
    position: 'absolute',
    top: 0,
    start: 0,
    end: 0,
    height: '50%',
  },
  track: { flex: 1, flexDirection: 'row' },
  capsule: {
    position: 'absolute',
    top: 0,
    bottom: 0,
  },
  lens: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    start: 0,
    end: 0,
    borderWidth: 1,
  },
  item: { alignItems: 'center', justifyContent: 'center' },
  content: { alignItems: 'center', justifyContent: 'center', gap: LABEL_GAP, paddingHorizontal: 2 },
  badge: {
    position: 'absolute',
    top: -4,
    end: -10,
    paddingHorizontal: 4,
    borderRadius: BADGE_MIN / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
