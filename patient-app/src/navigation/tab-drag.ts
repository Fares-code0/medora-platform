/**
 * Pure helpers for the floating tab bar's horizontal drag.
 *
 * Everything here works in the track's physical x axis (the same axis
 * `onLayout` and a gesture's `moveX` report), so a mirrored RTL row needs
 * no special case: item 0 simply has the largest x.
 */

/** A finger must travel further than this, horizontally, to be a drag. */
export const DRAG_CLAIM_DISTANCE = 10;
/** ...and be at least this many times more horizontal than vertical. */
export const DRAG_CLAIM_RATIO = 1.5;

export interface ItemLayout {
  readonly x: number;
  readonly width: number;
}

/**
 * Whether a move is a deliberate horizontal drag rather than a tap that
 * wobbled or a vertical scroll that started on the bar. Exactly 10 does
 * not claim; the movement must exceed it.
 */
export function shouldClaimDrag(dx: number, dy: number): boolean {
  const ax = Math.abs(dx);
  return ax > DRAG_CLAIM_DISTANCE && ax > DRAG_CLAIM_RATIO * Math.abs(dy);
}

/**
 * The index of the item whose `[x, x + width)` contains `x`. Beyond either
 * end (or in a gap) the nearest item wins, so a finger that leaves the pill
 * sideways keeps the end tab selected. `null` when nothing is measured.
 * Items are looked up by distance, not by position in the array, so a
 * mirrored layout (index 0 on the right) works unchanged.
 */
export function indexAtX(x: number, layouts: readonly (ItemLayout | undefined)[]): number | null {
  let best: number | null = null;
  let bestDistance = Infinity;
  for (let i = 0; i < layouts.length; i += 1) {
    const layout = layouts[i];
    if (layout === undefined) continue;
    if (x >= layout.x && x < layout.x + layout.width) return i;
    const distance = x < layout.x ? layout.x - x : x - (layout.x + layout.width);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

/** Where the capsule's left edge goes so it is centred under the finger. */
export function capsuleXForFinger(x: number, capsuleWidth: number, trackWidth: number): number {
  const max = Math.max(trackWidth - capsuleWidth, 0);
  return Math.min(Math.max(x - capsuleWidth / 2, 0), max);
}

/**
 * `#rgb` / `#rrggbb` to `rgba(...)`. Theme colours are hex; the glass
 * layers need them translucent. Anything else is returned unchanged.
 */
export function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color);
  const hex = match?.[1];
  if (hex === undefined) return color;
  const full =
    hex.length === 3
      ? hex
          .split('')
          .map((c) => c + c)
          .join('')
      : hex;
  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}
