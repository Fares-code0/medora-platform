import { forwardRef } from 'react';

import { type LucideIcon, type LucideProps } from 'lucide-react';

import { MedoraMarkIcon } from './MedoraMarkIcon';

/**
 * Medora AI — the assistant's visual identity: the official Medora `d·o`
 * symbol (`MEDORA_GLYPHS.ligature`, via `MedoraMarkIcon`).
 *
 * Every place that names the assistant draws it through this component — the
 * welcome card, the chat avatar, the page header, the "Ask AI" actions, AI
 * notifications — so the assistant carries the brand's own mark rather than
 * a generic AI glyph. It used to be the lucide `Sparkles` icon; before that a
 * 16 KB WebP of a heart/ECG artwork.
 *
 * A vector filled with `currentColor`, so it follows the theme and the
 * colour of the control it sits in. Shaped like a lucide icon (`LucideIcon`:
 * forwardRef to an `<svg>`, same props) so it drops into every `icon` /
 * `leadingIcon` slot, sized by the slot's own `className`; the wide symbol
 * is letterboxed inside that square box, keeping its proportions.
 *
 * Decorative by default (`aria-hidden`), like the icons it sits beside: the
 * control carries the name. Pass `aria-label` to expose it as an image on its
 * own. Marked `data-brand="medora-ai"` so the assistant's uses stay findable
 * apart from the plain brand mark (`data-brand="medora-mark"`).
 */
export const MedoraAiLogo: LucideIcon = forwardRef<SVGSVGElement, Omit<LucideProps, 'ref'>>(
  function MedoraAiLogo(props, ref) {
    return <MedoraMarkIcon ref={ref} {...props} data-brand="medora-ai" />;
  },
);
MedoraAiLogo.displayName = 'MedoraAiLogo';
