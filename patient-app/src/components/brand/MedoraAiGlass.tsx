import { useEffect, useRef } from 'react';

import { Animated, Easing, Image, Pressable, StyleSheet, View } from 'react-native';

import { decorative, pressableA11y } from '@/accessibility/a11y';
import { physicalLeftKey } from '@/accessibility/bidi';
import { useReducedMotion } from '@/accessibility/useReducedMotion';
import { AI_LAUNCHER_DISC, AI_LAUNCHER_MARK, AI_LAUNCHER_SPHERE } from '@/theme/ai-launcher-tokens';

import medoraMark from '../../../assets/brand/medora-mark.png';

/**
 * The website's Medora AI launcher, drawn for the patient app.
 *
 * ── Where it comes from ──────────────────────────────────────────────
 * `frontend/src/shared/components/branding/MedoraAiLauncher.css` (the
 * navbar disc, `button.medora-ai-launcher`), `frontend/src/layouts/
 * AiSphere.css` (the mobile shell's floating sphere, `button.medora-ai-
 * sphere`) and `MedoraAiLauncherMark.tsx` (the frosted mark). Every
 * colour, gradient, shadow, size and timing is read from
 * `ai-launcher-tokens.ts`, which holds the website's own strings
 * unchanged. The palette is fixed in light and dark, as on the website.
 *
 * ── What is copied exactly ───────────────────────────────────────────
 * The radial gradients, the inset and outer shadows, the 1px border, the
 * glass sheen (disc), the specular highlight and rim light (sphere), the
 * 4.6s ease-in-out float and the 0.96 pressed scale.
 *
 * ── The honest gap ───────────────────────────────────────────────────
 * The website clips the mark's glass gradient and a diagonal light sweep
 * to the letters with an SVG `<mask>`. The patient app has no SVG
 * library, so there is no glass gradient inside the letters and no sweep
 * (an unmasked sweep would light the whole disc). The mark here is the
 * approved raster tinted translucent white. The sheen's bottom corners
 * use plain circular radii: React Native has no elliptical `a / b` radius.
 */

/** The mark: the approved Medora artwork, translucent white, decorative. */
export function MedoraAiMark({ size }: { readonly size: number }) {
  return (
    <Image
      source={medoraMark}
      resizeMode="contain"
      style={{
        width: size,
        height: size,
        tintColor: AI_LAUNCHER_MARK.tint,
        opacity: AI_LAUNCHER_MARK.opacity,
        filter: AI_LAUNCHER_MARK.dropShadow,
      }}
      {...decorative}
    />
  );
}

/** The navbar launcher disc. Decorative: whatever wraps it carries the label. */
export function AiLauncherDisc({
  size,
  markSize,
}: {
  readonly size: number;
  /** Defaults to the website's 22px-in-32px ratio. */
  readonly markSize?: number;
}) {
  const mark = markSize ?? Math.round((size * AI_LAUNCHER_MARK.discMarkSize) / 32);
  return (
    <View
      {...decorative}
      style={[
        styles.disc,
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderColor: AI_LAUNCHER_DISC.border,
          backgroundColor: AI_LAUNCHER_DISC.fallback,
          backgroundImage: AI_LAUNCHER_DISC.background,
          boxShadow: AI_LAUNCHER_DISC.boxShadow,
        },
      ]}
    >
      <View
        pointerEvents="none"
        style={[styles.sheen, { backgroundImage: AI_LAUNCHER_DISC.sheen }]}
      />
      <MedoraAiMark size={mark} />
    </View>
  );
}

/** The mobile shell's floating sphere, as a button. */
export function AiLauncherSphere({
  onPress,
  accessibilityLabel,
  accessibilityHint,
  testID,
}: {
  readonly onPress: () => void;
  readonly accessibilityLabel: string;
  readonly accessibilityHint?: string;
  readonly testID?: string;
}) {
  const reduceMotion = useReducedMotion();
  const float = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (reduceMotion) {
      float.setValue(0);
      return;
    }
    const half = AI_LAUNCHER_SPHERE.floatPeriodMs / 2;
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(float, {
          toValue: -AI_LAUNCHER_SPHERE.floatDistance,
          duration: half,
          easing: Easing.bezier(0.42, 0, 0.58, 1),
          useNativeDriver: true,
        }),
        Animated.timing(float, {
          toValue: 0,
          duration: half,
          easing: Easing.bezier(0.42, 0, 0.58, 1),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [reduceMotion, float]);

  return (
    <Animated.View style={{ transform: [{ translateY: float }] }}>
      <Pressable
        {...(testID === undefined ? {} : { testID })}
        onPress={onPress}
        {...pressableA11y({
          label: accessibilityLabel,
          ...(accessibilityHint === undefined ? {} : { hint: accessibilityHint }),
        })}
        style={({ pressed }) => [
          styles.sphere,
          {
            width: AI_LAUNCHER_SPHERE.size,
            height: AI_LAUNCHER_SPHERE.size,
            borderRadius: AI_LAUNCHER_SPHERE.size / 2,
            borderColor: AI_LAUNCHER_SPHERE.border,
            backgroundColor: AI_LAUNCHER_SPHERE.fallback,
            backgroundImage: AI_LAUNCHER_SPHERE.background,
            boxShadow: AI_LAUNCHER_SPHERE.boxShadow,
            transform: [{ scale: pressed ? AI_LAUNCHER_SPHERE.pressedScale : 1 }],
          },
        ]}
      >
        {/* `::before` — specular highlight. The PHYSICAL left, not `start`: it
            is where the light falls, so it must not mirror in right-to-left,
            and a bare `left` would (React Native swaps it in RTL). */}
        <View
          pointerEvents="none"
          style={[
            styles.specular,
            { [physicalLeftKey()]: '20%', backgroundImage: AI_LAUNCHER_SPHERE.specular },
          ]}
        />
        {/* `::after` — rim light on the lower-right edge. */}
        <View
          pointerEvents="none"
          style={[styles.rim, { backgroundImage: AI_LAUNCHER_SPHERE.rim }]}
        />
        <MedoraAiMark size={AI_LAUNCHER_SPHERE.markSize} />
      </Pressable>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  disc: {
    alignItems: 'center',
    borderWidth: 1,
    justifyContent: 'center',
  },
  rim: {
    borderRadius: 9999,
    bottom: 0,
    end: 0,
    position: 'absolute',
    start: 0,
    top: 0,
  },
  sheen: {
    borderBottomEndRadius: '40%',
    borderBottomStartRadius: '40%',
    borderTopEndRadius: 9999,
    borderTopStartRadius: 9999,
    bottom: '50%',
    end: 3,
    position: 'absolute',
    start: 3,
    top: 1,
  },
  specular: {
    borderRadius: 9999,
    height: '26%',
    position: 'absolute',
    top: '9%',
    transform: [{ rotate: '-24deg' }],
    width: '46%',
  },
  sphere: {
    alignItems: 'center',
    borderWidth: 1,
    justifyContent: 'center',
  },
});
