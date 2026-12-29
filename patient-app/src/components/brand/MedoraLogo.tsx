import { Image, StyleSheet, View } from 'react-native';

import { decorative } from '@/accessibility/a11y';
import { useTheme } from '@/theme';
import { BRAND_GLOW } from '@/theme/ai-launcher-tokens';

import medoraMark from '../../../assets/brand/medora-mark.png';
import splashLit from '../../../assets/splash-lit.png';

/**
 * The halo's diameter against the mark's width. Twice, on a screen, stays
 * inside Welcome's top padding, where a scroll view would cut it off.
 */
const HALO_RATIO = 2;

/**
 * The Medora logo lit by the AI launcher's glow.
 *
 * The artwork is the approved mark, untouched: only its tint follows the
 * theme's `primary`, which is a stop of the launcher's own gradient in both
 * modes (`#1268ad` light, `#5aa6ea` dark). The halo is out of the layout, so
 * the mark takes exactly the room it did without one.
 *
 * Decorative: the name "Medora" is always written beside it.
 */
export function MedoraLogo({ size }: { readonly size: number }) {
  const theme = useTheme();
  const halo = size * HALO_RATIO;
  return (
    <View testID="medora-logo" style={[styles.center, { width: size, height: size }]} {...decorative}>
      <View
        pointerEvents="none"
        style={[styles.halo, { width: halo, height: halo, backgroundImage: BRAND_GLOW.halo }]}
      />
      <Image
        source={medoraMark}
        resizeMode="contain"
        testID="icon-medora"
        style={{ width: size, height: size, tintColor: theme.colors.primary }}
      />
    </View>
  );
}

/** `app.json`: the splash draws its image 200dp wide. */
export const SPLASH_IMAGE_SIZE = 200;

/**
 * The platform splash's own image, glow included, at the same size: the
 * hand-over from one to the other changes nothing on screen.
 */
export function LaunchLogo() {
  return (
    <Image testID="launch-logo" source={splashLit} style={styles.splash} {...decorative} />
  );
}

const styles = StyleSheet.create({
  center: { alignItems: 'center', justifyContent: 'center' },
  halo: { borderRadius: 9999, position: 'absolute' },
  splash: { height: SPLASH_IMAGE_SIZE, width: SPLASH_IMAGE_SIZE },
});
