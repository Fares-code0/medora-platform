/**
 * The Medora AI launcher's look, copied value for value from the website.
 *
 * ── Source of truth ──────────────────────────────────────────────────
 * The website's ACTIVE launcher styles, not its theme variables:
 *
 *  - `frontend/src/shared/components/branding/MedoraAiLauncher.css`
 *    (`button.medora-ai-launcher`, the navbar disc, and `.mal-float`);
 *  - `frontend/src/layouts/AiSphere.css` (`button.medora-ai-sphere`, the
 *    floating sphere of the mobile shell);
 *  - `frontend/src/shared/components/branding/MedoraAiLauncherMark.tsx`
 *    (the frosted glass mark and its light sweep).
 *
 * The `--color-ai-launcher*` variables in the website's theme playground
 * (`features/theme-playground/model/`) describe an older WHITE launcher
 * and are not what either button paints today. They are deliberately not
 * used here.
 *
 * Every string below is the website's own CSS value, unchanged, so a
 * reviewer can diff this file against those two stylesheets. RN 0.88
 * parses CSS `radial-gradient`, `linear-gradient` and `inset` box shadows
 * natively, which is what lets them be copied rather than approximated.
 *
 * The palette is fixed in both light and dark mode, as it is on the
 * website: it is a brand surface, not a themed one.
 *
 * ── What cannot be copied ────────────────────────────────────────────
 * The website draws its mark as SVG and clips two things to the glyph
 * with an SVG `<mask>`: the glass gradient inside the letters, and the
 * diagonal light sweep that crosses them. The patient app has no SVG or
 * masking library, and adding one is a dependency decision this file does
 * not make. So the mark here is the approved raster artwork
 * (`assets/brand/medora-mark.png`, itself rasterised from the website's
 * `medoraLogoPaths.ts`) tinted translucent white, and there is no sweep —
 * a sweep that is not clipped to the glyph would light the whole disc,
 * which is exactly what the website's mask exists to prevent.
 */

/** The palette primitives the website writes as rgba() (MedoraAiLauncher.css header). */
export const AI_LAUNCHER_INK = '#ffffff';

/** `button.medora-ai-launcher` — the navbar disc, and the surface family for cards. */
export const AI_LAUNCHER_DISC = {
  border: 'rgba(216, 234, 251, 0.3)',
  background:
    'radial-gradient(130% 130% at 30% 18%, rgba(22, 119, 200, 0.95) 0%, rgba(18, 104, 173, 0.95) 40%, rgba(14, 39, 64, 0.97) 100%)',
  /** The opaque fallback under the gradient: the gradient's middle stop. */
  fallback: 'rgb(18, 104, 173)',
  boxShadow:
    'inset 0px 1px 1px rgba(255, 255, 255, 0.35), inset 0px -5px 9px rgba(6, 17, 31, 0.45), 0px 0px 10px rgba(90, 166, 234, 0.32)',
  /** `::before` — glass sheen across the upper half. */
  sheen: 'linear-gradient(180deg, rgba(255, 255, 255, 0.22), rgba(255, 255, 255, 0))',
} as const;

/** `button.medora-ai-sphere` — the mobile shell's floating button. */
export const AI_LAUNCHER_SPHERE = {
  size: 48,
  markSize: 28,
  border: 'rgba(255, 255, 255, 0.35)',
  background:
    'radial-gradient(circle at 32% 26%, rgba(90, 166, 234, 1) 0%, rgba(22, 119, 200, 1) 34%, rgba(18, 104, 173, 1) 58%, rgba(14, 39, 64, 1) 100%)',
  fallback: 'rgb(18, 104, 173)',
  boxShadow:
    'inset 0px -6px 10px rgba(6, 17, 31, 0.45), inset 0px 2px 3px rgba(255, 255, 255, 0.45), 0px 0px 14px rgba(90, 166, 234, 0.45), 0px 10px 18px -6px rgba(6, 17, 31, 0.5)',
  /** `::before` — specular highlight: top 9%, left 20%, 46% x 26%, rotate(-24deg). */
  specular:
    'radial-gradient(ellipse at 50% 40%, rgba(255, 255, 255, 0.75), rgba(255, 255, 255, 0) 70%)',
  /** `::after` — rim light on the lower-right edge. */
  rim: 'radial-gradient(circle at 74% 84%, rgba(90, 166, 234, 0.55), rgba(90, 166, 234, 0) 42%)',
  /** `medora-sphere-float`: 0 → -3px → 0 over 4.6s, ease-in-out, infinite. */
  floatDistance: 3,
  floatPeriodMs: 4600,
  /** `:active { transform: scale(0.96) }`. */
  pressedScale: 0.96,
} as const;

/**
 * The mark (`.mal-float` + MedoraAiLauncherMark.tsx). The website's glass
 * fill runs from white at 0.5 to #d8eafb at 0.16 under a white 0.55 rim;
 * a raster cannot carry a gradient fill, so it takes the top glass stop's
 * opacity (see "What cannot be copied" above).
 */
export const AI_LAUNCHER_MARK = {
  tint: '#ffffff',
  opacity: 0.5,
  /** `.mal-float { filter: drop-shadow(0 1px 1.5px rgba(6, 17, 31, 0.45)) }`. */
  dropShadow: 'drop-shadow(0px 1px 1.5px rgba(6, 17, 31, 0.45))',
  /** `.medora-ai-launcher .mal-float` is 22px wide (navbar disc). */
  discMarkSize: 22,
} as const;

/**
 * The launcher's light, for the few other places that carry the brand: the
 * logo, the primary button and the selected tab. Nothing new is mixed here.
 * The colour is the launcher's own glow, `rgba(90, 166, 234, …)`, at the
 * strengths it already uses (0.45 on the sphere, 0.32 on the disc).
 *
 * Not for cards, rows or anything clinical: a glow on everything points at
 * nothing, and an emergency control must never look like a brand one.
 */
export const BRAND_GLOW = {
  /**
   * The logo's halo. A gradient behind the mark and not a `drop-shadow` on
   * it: React Native's iOS renderer ignores that filter.
   */
  halo: 'radial-gradient(circle at 50% 50%, rgba(90, 166, 234, 0.45) 0%, rgba(90, 166, 234, 0.32) 28%, rgba(90, 166, 234, 0) 70%)',
  /** The disc's outer glow alone, for a surface that keeps its own fill. */
  soft: '0px 0px 10px rgba(90, 166, 234, 0.32)',
} as const;
