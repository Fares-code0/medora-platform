import { forwardRef, useId } from 'react';

import { type LucideIcon, type LucideProps } from 'lucide-react';

import { cn } from '@/utils/cn';

import { MEDORA_GLYPHS, MEDORA_MARK_VIEWBOX } from './medoraLogoPaths';

import './MedoraAiLauncher.css';

const [VB_X, VB_Y, VB_W, VB_H] = MEDORA_MARK_VIEWBOX.split(' ').map(Number) as [
  number,
  number,
  number,
  number,
];
const CX = VB_X + VB_W / 2;
const CY = VB_Y + VB_H / 2;

/**
 * The Medora `d·o` ligature drawn as frosted glass, for the AI launcher.
 *
 * Same geometry as `<Logo variant="mark" />` (`MEDORA_GLYPHS.ligature`), so
 * the symbol and its proportions are the approved artwork, not a redraw.
 *
 * - The glyph is a translucent white gradient with an inner rim, not a solid
 *   fill, so the ocean-blue button reads through it.
 * - A diagonal light band travels from the upper right to the lower left and
 *   fades out on the left. It sits inside an SVG `<mask>` cut from the glyph,
 *   so it lights the logo only — never the circle behind it.
 * - The whole mark bobs gently (`.mal-float`); both motions are CSS
 *   transform/opacity keyframes in `MedoraAiLauncher.css`, and both stop
 *   under reduced motion.
 *
 * LucideIcon-shaped so it fits an `IconButton`'s `icon` slot. Decorative:
 * the button carries the accessible name.
 */
export const MedoraAiLauncherMark: LucideIcon = forwardRef<
  SVGSVGElement,
  Omit<LucideProps, 'ref'>
>(function MedoraAiLauncherMark(
  // `size`, `strokeWidth`, `color` and `absoluteStrokeWidth` are lucide knobs
  // with no meaning for a filled artwork; they are taken out so they never
  // reach the <svg>.
  /* eslint-disable @typescript-eslint/no-unused-vars */
  { className, size, strokeWidth, color, absoluteStrokeWidth, ...rest },
  /* eslint-enable @typescript-eslint/no-unused-vars */
  ref,
) {
  const uid = useId().replace(/:/g, '');
  const maskId = `mal-mask-${uid}`;
  const glassId = `mal-glass-${uid}`;
  const bandId = `mal-band-${uid}`;

  return (
    <svg
      ref={ref}
      viewBox={MEDORA_MARK_VIEWBOX}
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      focusable="false"
      data-brand="medora-ai"
      className={cn('mal-float', className)}
      {...rest}
    >
      <defs>
        <mask
          id={maskId}
          maskUnits="userSpaceOnUse"
          x={VB_X}
          y={VB_Y}
          width={VB_W}
          height={VB_H}
        >
          <path d={MEDORA_GLYPHS.ligature} fill="#ffffff" fillRule="evenodd" />
        </mask>
        <linearGradient id={glassId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#ffffff" stopOpacity="0.5" />
          <stop offset="0.55" stopColor="#e8f2fc" stopOpacity="0.24" />
          <stop offset="1" stopColor="#d8eafb" stopOpacity="0.16" />
        </linearGradient>
        {/* Bright-blue shoulders around a white core: the sweep reads as
            light passing through blue glass, not a flat white bar. */}
        <linearGradient id={bandId} x1="0" y1="0" x2="1" y2="0">
          <stop offset="0" stopColor="#5aa6ea" stopOpacity="0" />
          <stop offset="0.28" stopColor="#5aa6ea" stopOpacity="0.75" />
          <stop offset="0.5" stopColor="#ffffff" stopOpacity="1" />
          <stop offset="0.72" stopColor="#5aa6ea" stopOpacity="0.75" />
          <stop offset="1" stopColor="#5aa6ea" stopOpacity="0" />
        </linearGradient>
      </defs>

      <g mask={`url(#${maskId})`}>
        {/* Frosted body: translucent fill, then an inner rim (the stroke is
            masked by its own shape, so only its inside half shows). */}
        <path d={MEDORA_GLYPHS.ligature} fill={`url(#${glassId})`} fillRule="evenodd" />
        <path
          d={MEDORA_GLYPHS.ligature}
          fill="none"
          stroke="#ffffff"
          strokeOpacity="0.55"
          strokeWidth="36"
          strokeLinejoin="round"
        />
        {/* Light sweep: a soft band laid along the down-right diagonal; the
            CSS moves it across the mark toward the lower left. */}
        <g className="mal-sweep" data-testid="medora-ai-sweep">
          <rect
            x={-190}
            y={-700}
            width={380}
            height={1400}
            fill={`url(#${bandId})`}
            transform={`translate(${CX} ${CY}) rotate(-45)`}
          />
        </g>
      </g>
    </svg>
  );
});
MedoraAiLauncherMark.displayName = 'MedoraAiLauncherMark';
