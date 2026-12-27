/**
 * Column rules for grids of small cards, for `className`.
 *
 * At normal text each is the plain grid it names. A column is never narrower
 * than its cards' words need, though, and that floor is in rem: when a reader
 * enlarges the text, the grid drops a column instead of splitting words or
 * pushing a card off the page.
 *
 * The `calc()` floor is the ordinary column less a little slack, which caps
 * the count: `auto-fill` can never add a column on a wide screen.
 */

/** Statistic tiles: two on a phone, four from `lg`. */
export const TILE_GRID_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(max(7.25rem,calc(50%-0.75rem)),1fr))] lg:grid-cols-[repeat(auto-fill,minmax(max(10.25rem,calc(25%-1rem)),1fr))]';

/** Count tiles: two on a phone, four from `sm`. */
export const TILE_GRID_SM_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(max(7.25rem,calc(50%-0.75rem)),1fr))] sm:grid-cols-[repeat(auto-fill,minmax(max(7.25rem,calc(25%-1rem)),1fr))]';

/** Statistic tiles: two on a phone, three from `sm`, five from `xl`. */
export const TILE_GRID_FIVE_CLASS =
  'grid grid-cols-[repeat(auto-fill,minmax(max(7.25rem,calc(50%-0.75rem)),1fr))] sm:grid-cols-[repeat(auto-fill,minmax(max(9.5rem,calc(33.333%-1rem)),1fr))] xl:grid-cols-[repeat(auto-fill,minmax(max(9.5rem,calc(20%-1rem)),1fr))]';

/** Record cards: one on a phone, two from `sm`, three from `xl`. */
export const CARD_GRID_CLASS =
  'grid grid-cols-1 sm:grid-cols-[repeat(auto-fill,minmax(max(15rem,calc(50%-0.75rem)),1fr))] xl:grid-cols-[repeat(auto-fill,minmax(max(15rem,calc(33.333%-1rem)),1fr))]';
