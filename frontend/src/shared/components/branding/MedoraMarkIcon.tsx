import { forwardRef } from 'react';

import { type LucideIcon, type LucideProps } from 'lucide-react';

import { cn } from '@/utils/cn';

import { MEDORA_GLYPHS, MEDORA_MARK_VIEWBOX } from './medoraLogoPaths';

/**
 * The Medora `d·o` symbol as a navigation icon — the exact approved glyph
 * (`MEDORA_GLYPHS.ligature`), filled with `currentColor` so it takes the
 * nav item's colour (tertiary at rest, primary when active) like the lucide
 * icons beside it. Symbol only: no wordmark.
 *
 * LucideIcon-shaped so it drops into `NavigationItem.icon`. The wide symbol
 * is letterboxed inside the item's square icon box (`meet`), so it keeps its
 * proportions and lines up with its neighbours.
 */
export const MedoraMarkIcon: LucideIcon = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>(
  function MedoraMarkIcon(
    // Lucide stroke knobs mean nothing to a filled glyph; keep them off the <svg>.
    /* eslint-disable @typescript-eslint/no-unused-vars */
    { className, size = 24, strokeWidth, absoluteStrokeWidth, color, ...rest },
    /* eslint-enable @typescript-eslint/no-unused-vars */
    ref,
  ) {
    const labelled = rest['aria-label'] !== undefined;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        viewBox={MEDORA_MARK_VIEWBOX}
        width={size}
        height={size}
        preserveAspectRatio="xMidYMid meet"
        fill={color ?? 'currentColor'}
        fillRule="evenodd"
        role={labelled ? 'img' : undefined}
        aria-hidden={labelled ? undefined : true}
        focusable="false"
        data-brand="medora-mark"
        className={cn('shrink-0', className)}
        {...rest}
      >
        <path d={MEDORA_GLYPHS.ligature} />
      </svg>
    );
  },
);
MedoraMarkIcon.displayName = 'MedoraMarkIcon';
