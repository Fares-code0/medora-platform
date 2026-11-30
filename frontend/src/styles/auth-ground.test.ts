import { describe, expect, it } from 'vitest';

import { declared, resolveToken, TOKENS_CSS, type Theme } from '@/test/tokens';

/**
 * The sign-in ground — a multi-stop medical gradient (AuthBackdrop.css) built
 * from the `--auth-ground-*` / `--auth-glow-*` / `--auth-pattern` tokens.
 *
 * These names sit outside `--color-*`, so the palette suite's
 * built-from-primitives check does not reach them; this holds them to the
 * same rule, proves the two themes are designed separately rather than one
 * flat colour, and measures the text that sits on the ground directly (the
 * header controls' labels and the footer line) against every opaque stop.
 */

const STOPS = ['auth-ground-base', 'auth-ground-1', 'auth-ground-2', 'auth-ground-3', 'auth-ground-4'];
const GLOWS = ['auth-glow-1', 'auth-glow-2', 'auth-glow-3', 'auth-pattern'];
const PRIMITIVE = String.raw`var\(--palette-[a-z]+-\d+\)`;
const BUILT = new RegExp(
  String.raw`^(?:${PRIMITIVE}|color-mix\(in srgb, ${PRIMITIVE} \d+%, (?:${PRIMITIVE}|transparent)\))$`,
);

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}

/**
 * A translucent glow (`color-mix(in srgb, var(--palette-x) N%, transparent)`)
 * laid at full strength over an opaque ground — the most it can shift the
 * colour text is read against.
 */
function composite(glow: string, ground: string, theme: Theme): string {
  const m = /^color-mix\(in srgb, var\(--(palette-[a-z]+-\d+)\) (\d+)%, transparent\)$/.exec(
    declared(glow, theme),
  );
  if (!m) throw new Error(`--${glow} is not a translucent palette mix`);
  const [top, bottom] = [resolveToken(m[1]!, theme), ground];
  const alpha = Number(m[2]) / 100;
  const channel = (hex: string, i: number) => Number.parseInt(hex.slice(i, i + 2), 16);
  return `#${[1, 3, 5]
    .map((i) =>
      Math.round(channel(top, i) * alpha + channel(bottom, i) * (1 - alpha))
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;
}

describe.each(['light', 'dark'] as const)('auth ground — %s', (theme: Theme) => {
  it('declares every stop and glow, each built from the palette primitives', () => {
    for (const name of [...STOPS, ...GLOWS]) {
      expect(declared(name, theme), `--${name}`).toMatch(BUILT);
    }
  });

  it('is a gradient of distinct tones, not one flat colour', () => {
    const tones = new Set(STOPS.slice(1).map((name) => resolveToken(name, theme)));
    expect(tones.size).toBeGreaterThanOrEqual(3);
  });

  it('holds body-text contrast for every ink on every bare stop', () => {
    for (const stop of STOPS) {
      const ground = resolveToken(stop, theme);
      for (const ink of ['color-text-primary', 'color-text-secondary', 'color-text-tertiary']) {
        expect(contrast(resolveToken(ink, theme), ground), `${ink} on ${stop}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  /*
   * The glows are where the ground is darkest (light) or brightest (dark), so
   * they are measured at full strength over every stop. Where text actually
   * sits decides which ink each must carry: the footer caption (secondary ink)
   * sits in the lower glow (glow-3); the header's language select and theme
   * switch sit under the upper glows but on their own opaque fills, so only
   * primary ink — headings, the wordmark — is held against glow-1 and glow-2.
   */
  it('holds primary-ink contrast under every glow, and secondary under the footer glow', () => {
    for (const stop of STOPS) {
      const bare = resolveToken(stop, theme);
      for (const glow of ['auth-glow-1', 'auth-glow-2', 'auth-glow-3']) {
        const ground = composite(glow, bare, theme);
        expect(
          contrast(resolveToken('color-text-primary', theme), ground),
          `primary on ${glow} over ${stop}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
      const footer = composite('auth-glow-3', bare, theme);
      for (const ink of ['color-text-secondary', 'color-text-tertiary']) {
        expect(contrast(resolveToken(ink, theme), footer), `${ink} on glow-3 over ${stop}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps the card distinguishable from the ground — its fill or its border at 1.1:1 or more', () => {
    const surface = resolveToken('color-surface', theme);
    const border = resolveToken('color-border', theme);
    for (const stop of STOPS) {
      const ground = resolveToken(stop, theme);
      const edge = Math.max(contrast(surface, ground), contrast(border, ground));
      expect(edge, stop).toBeGreaterThanOrEqual(1.1);
    }
  });
});

describe('auth ground — dark is designed, not inverted', () => {
  it('redeclares every stop under .dark with its own values', () => {
    const dark = TOKENS_CSS.slice(TOKENS_CSS.indexOf('.dark {'));
    for (const name of [...STOPS, ...GLOWS]) expect(dark).toMatch(new RegExp(`--${name}:`));
    expect(STOPS.map((n) => resolveToken(n, 'dark'))).not.toEqual(
      STOPS.map((n) => resolveToken(n, 'light')),
    );
  });
});
