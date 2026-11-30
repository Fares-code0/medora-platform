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

  it('holds body-text contrast for the ink laid on it at every stop', () => {
    for (const stop of STOPS) {
      const ground = resolveToken(stop, theme);
      for (const ink of ['color-text-primary', 'color-text-secondary', 'color-text-tertiary']) {
        expect(contrast(resolveToken(ink, theme), ground), `${ink} on ${stop}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it('keeps the card distinguishable from the ground it sits on', () => {
    // The card carries a border and shadow too; this checks the fill alone
    // still differs from every stop.
    const surface = resolveToken('color-surface', theme);
    for (const stop of STOPS) expect(resolveToken(stop, theme), stop).not.toBe(surface);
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
