import fs from 'node:fs';
import path from 'node:path';

import { StyleSheet } from 'react-native';

import { Button, type ButtonTone } from '@/components/Button';
import { renderWithProviders } from '@/test/render';
import { AI_LAUNCHER_DISC, AI_LAUNCHER_SPHERE, BRAND_GLOW } from '@/theme/ai-launcher-tokens';
import { darkColors, lightColors } from '@/theme/tokens';

import appConfig from '../../../app.json';

import { LaunchLogo, MedoraLogo, SPLASH_IMAGE_SIZE } from './MedoraLogo';

/** `rgb()`/`rgba()`/`#rrggbb` → channels, with alpha flattened onto `under`. */
function channels(color: string, under: readonly number[] = [0, 0, 0]): number[] {
  if (color.startsWith('#')) {
    return [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16));
  }
  const [r = 0, g = 0, b = 0, a = 1] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return [r, g, b].map((value, i) => value * a + (under[i] ?? 0) * (1 - a));
}

function luminance(rgb: readonly number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((value) => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const whiteOn = (rgb: readonly number[]) => 1.05 / (luminance(rgb) + 0.05);

const stylesOf = (tone: ButtonTone, scheme: 'light' | 'dark', disabled = false) => {
  const { getByTestId, getByText, unmount } = renderWithProviders(
    <Button label="Go" tone={tone} testID="b" disabled={disabled} onPress={() => undefined} />,
    { mode: scheme },
  );
  const result = {
    button: StyleSheet.flatten(getByTestId('b').props.style) as Record<string, unknown>,
    label: StyleSheet.flatten(getByText('Go').props.style) as Record<string, unknown>,
  };
  unmount();
  return result;
};

describe('the brand light comes from the AI launcher', () => {
  it('glows in the launcher’s own colour and strengths', () => {
    expect(AI_LAUNCHER_SPHERE.boxShadow).toContain('rgba(90, 166, 234, 0.45)');
    expect(AI_LAUNCHER_DISC.boxShadow).toContain(BRAND_GLOW.soft);
    expect(BRAND_GLOW.halo).toContain('rgba(90, 166, 234, 0.45)');
  });

  it('tints the logo with stops of the launcher’s gradient', () => {
    for (const { primary } of [lightColors, darkColors]) {
      expect(AI_LAUNCHER_SPHERE.background).toContain(`rgba(${channels(primary).join(', ')}, 1)`);
    }
  });

  it('launches on the blue the platform splash used', () => {
    const options = (appConfig.expo.plugins as readonly unknown[])
      .flatMap((plugin) =>
        Array.isArray(plugin) && plugin[0] === 'expo-splash-screen' ? (plugin as unknown[]) : [],
      )
      .find((part) => typeof part === 'object') as { backgroundColor: string; imageWidth: number };
    expect(channels(options.backgroundColor)).toEqual(channels(AI_LAUNCHER_DISC.fallback));
    expect(options.imageWidth).toBe(SPLASH_IMAGE_SIZE);
  });
});

describe('the primary button', () => {
  it.each(['light', 'dark'] as const)('wears the launcher surface in %s, in white ink', (scheme) => {
    const { button, label } = stylesOf('primary', scheme);
    expect(button['backgroundImage']).toBe(AI_LAUNCHER_DISC.background);
    expect(button['boxShadow']).toBe(AI_LAUNCHER_DISC.boxShadow);
    expect(label['color']).toBe('#ffffff');
  });

  it('keeps white ink at 4.5:1 on every stop of the gradient', () => {
    const under = channels(AI_LAUNCHER_DISC.fallback);
    const stops = AI_LAUNCHER_DISC.background.match(/rgba\([^)]*\)/g) ?? [];
    expect(stops).toHaveLength(3);
    for (const stop of stops) {
      expect(whiteOn(channels(stop, under))).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('puts the light out when disabled', () => {
    const { button } = stylesOf('primary', 'light', true);
    expect(button['backgroundImage']).toBeUndefined();
    expect(button['boxShadow']).toBeUndefined();
  });

  it.each(['secondary', 'ghost', 'destructive', 'emergency'] as const)(
    'leaves %s without any of it',
    (tone) => {
      const { button } = stylesOf(tone, 'light');
      expect(button['backgroundImage']).toBeUndefined();
      expect(button['boxShadow']).toBeUndefined();
    },
  );
});

interface Raster {
  readonly width: number;
  readonly data: Buffer;
}

// The icon generator's own reader. It ships no types, hence the shape here.
const { PNG } = jest.requireActual<{ PNG: { sync: { read: (file: Buffer) => Raster } } }>('pngjs');
const read = (name: string) =>
  PNG.sync.read(fs.readFileSync(path.resolve(__dirname, '../../../assets', name)));

describe('the app icon', () => {
  it.each([
    ['icon.png', 0],
    ['adaptive-background.png', 1024 / 6],
  ])('%s wears the launcher gradient', (name, inset) => {
    // 60% of the way across the visible icon, on its bottom edge: past the
    // light, clear of the mark, between the gradient's second and third stops.
    const shown = 1024 - inset * 2;
    const at = [inset + shown * 0.6, inset + shown - 1].map(Math.round) as [number, number];
    const stops = (AI_LAUNCHER_DISC.background.match(/rgba\([^)]*\)/g) ?? []).map((stop) =>
      channels(stop, channels(AI_LAUNCHER_DISC.fallback)),
    );
    const [u, v] = at.map((value) => (value + 0.5 - inset) / shown) as [number, number];
    const t = (Math.hypot((u - 0.3) / 1.3, (v - 0.18) / 1.3) - 0.4) / 0.6;
    const image = read(name);
    const offset = (at[1] * 1024 + at[0]) * 4;
    [0, 1, 2].forEach((c) => {
      const expected = (stops[1]?.[c] ?? 0) * (1 - t) + (stops[2]?.[c] ?? 0) * t;
      expect(Math.abs((image.data[offset + c] ?? 0) - expected)).toBeLessThanOrEqual(3);
    });
  });

  it('keeps the white mark at 3:1 or better on every part of the ground', () => {
    const { data } = read('adaptive-background.png');
    let lowest = Infinity;
    for (let at = 0; at < data.length; at += 4 * 97) {
      lowest = Math.min(lowest, whiteOn([data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0]));
    }
    expect(lowest).toBeGreaterThanOrEqual(3);
  });
});

describe('the splash image', () => {
  const mark = read('splash.png');
  const lit = read('splash-lit.png');
  const pixel = (png: Raster, x: number, y: number) => [
    ...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4),
  ];

  it('keeps the logo exactly: every solid pixel of the mark is solid white', () => {
    let solid = 0;
    let changed = 0;
    for (let at = 0; at < mark.data.length; at += 4) {
      if (mark.data[at + 3] !== 255) continue;
      solid += 1;
      if (lit.data.readUInt32BE(at) !== 0xffffffff) changed += 1;
    }
    expect(solid).toBeGreaterThan(10_000);
    expect(changed).toBe(0);
  });

  it('is lit in the launcher’s glow colour, and dark again by the edge', () => {
    // Straight up from the centre, clear of the mark: 40% of the way out.
    const [r, g, b, a = 0] = pixel(lit, 512, 512 - 290);
    expect(`rgba(${[r, g, b].join(', ')}`).toBe('rgba(90, 166, 234');
    // The token's own ramp at that distance: 0.32 at 28%, 0 at 70% of the corner.
    const t = 289.5 / (1024 * Math.SQRT1_2);
    expect(a / 255).toBeCloseTo((0.32 * (0.7 - t)) / 0.42, 2);
    expect(BRAND_GLOW.halo).toContain('0.32) 28%, rgba(90, 166, 234, 0) 70%');

    for (const at of [0, 1023]) {
      expect(pixel(lit, at, 512)[3]).toBe(0);
      expect(pixel(lit, 512, at)[3]).toBe(0);
    }
  });
});

describe('the logo', () => {
  it('is silent to a screen reader and takes only its own size in the layout', () => {
    const { getByTestId } = renderWithProviders(<MedoraLogo size={64} />);
    const logo = getByTestId('medora-logo', { includeHiddenElements: true });
    expect(logo.props.importantForAccessibility).toBe('no-hide-descendants');
    expect(StyleSheet.flatten(logo.props.style)).toMatchObject({ width: 64, height: 64 });
  });

  it('is silent on the launch screen too, which has its own label', () => {
    const { getByTestId } = renderWithProviders(<LaunchLogo />);
    const logo = getByTestId('launch-logo', { includeHiddenElements: true });
    expect(logo.props.importantForAccessibility).toBe('no-hide-descendants');
  });
});
