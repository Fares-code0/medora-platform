import { useCallback, useState } from 'react';

import { useAuth } from '@/app/providers';
import { getPreference, setPreference, type DashboardSelectionKey } from '@/services/preferences';

/**
 * A user's widget selection on a customizable dashboard: which widgets are on
 * their Overview, in the order they arranged them. The only place a dashboard
 * knows storage exists. Each role's Overview binds it to its own preference
 * key, its own catalogue's id guard and its role's default widgets.
 *
 * A user who has never saved a layout sees their role's defaults (five per
 * role, pinned by each catalogue's tests). Nothing is written for them until
 * they change something, so a later build that revises the defaults reaches
 * every user who never customized, and a user who did keeps their own. A user
 * who removed every widget stored an empty list, which is respected: their
 * Overview stays empty rather than refilling itself with the defaults.
 *
 * Reads are not trusted wholesale. A missing or unreadable value yields the
 * defaults (getPreference returns null for corrupt JSON); anything else that
 * is not an array yields the empty list; an id this build no longer ships is
 * dropped rather than rendered as a hole, and a duplicate collapses to its
 * first position — so a value written by an older or newer build still
 * produces a valid selection.
 *
 * Namespaced per user through `user?.id`, so one account never reads
 * another's selection. It survives logout (`clearUserPreferences` keeps it),
 * a refresh and a browser restart, and a returning user's Overview opens on
 * the widgets they left. The read is synchronous and storage is written only
 * by a user's own change, so the defaults shown before anything is read can
 * never overwrite a saved selection. Persistence is this browser only;
 * following a user across devices needs a server-side preference, which does
 * not exist yet (`user_interface_preferences` has no column for it).
 *
 * The selection holds layout only — widget ids and their order — never the
 * business data a widget shows. Removing a widget removes nothing else.
 */
function sanitize<TId extends string>(
  stored: unknown,
  isId: (value: unknown) => value is TId,
): readonly TId[] {
  if (!Array.isArray(stored)) return [];
  const seen = new Set<TId>();
  for (const value of stored as readonly unknown[]) {
    if (isId(value)) seen.add(value);
  }
  return [...seen];
}

function read<TId extends string>(
  key: DashboardSelectionKey,
  userId: string | undefined,
  isId: (value: unknown) => value is TId,
  defaults: readonly TId[],
): readonly TId[] {
  const stored = getPreference(key, userId);
  // Never saved: the role's defaults, as a fresh array so the selection
  // never aliases the catalogue's constant.
  return stored === null ? sanitize(defaults, isId) : sanitize(stored, isId);
}

export interface DashboardWidgetSelection<TId extends string> {
  /** Active widgets, in display order. */
  readonly activeIds: readonly TId[];
  readonly isActive: (id: TId) => boolean;
  /** Appends to the end — a new widget lands last, nothing else moves. */
  readonly add: (id: TId) => void;
  readonly remove: (id: TId) => void;
  /** Puts a removed widget back where it was (the Undo on a removal). */
  readonly restore: (id: TId, index: number) => void;
  readonly clear: () => void;
  /**
   * Replaces the whole selection at once — the customize drawer's Done.
   * The ids are sanitised like a read (unknown ids dropped, duplicates
   * collapsed, order kept) and written to storage before the dashboard
   * re-renders from them. Returns whether the write reached storage, so a
   * failed save is never reported as a saved one.
   */
  readonly replace: (ids: readonly TId[]) => boolean;
  /** The role's default widgets, in their default order. */
  readonly defaults: readonly TId[];
}

/** One shared empty list, so an omitted `defaults` is stable across renders. */
const NO_DEFAULTS: readonly never[] = [];

export function useDashboardWidgetSelection<TId extends string>(
  key: DashboardSelectionKey,
  isId: (value: unknown) => value is TId,
  defaults: readonly TId[] = NO_DEFAULTS,
): DashboardWidgetSelection<TId> {
  const { user } = useAuth();
  const userId = user?.id;

  /*
   * Keyed on the user, and re-read when the user changes, rather than read
   * once on mount. The Overview mounts behind the auth guard so the user is
   * normally known by then, but if it were ever rendered during the boot
   * restore, a mount-only read would pin the anonymous slot's (empty) value
   * for the whole visit. Adjusting state during render is React's documented
   * pattern for this and costs no extra commit.
   */
  const [state, setState] = useState(() => ({
    userId,
    ids: read(key, userId, isId, defaults),
  }));
  if (state.userId !== userId) {
    setState({ userId, ids: read(key, userId, isId, defaults) });
  }

  const update = useCallback(
    (change: (previous: readonly TId[]) => readonly TId[]) => {
      setState((previous) => {
        const ids = change(previous.ids);
        if (ids === previous.ids) return previous;
        setPreference(key, ids, previous.userId);
        return { ...previous, ids };
      });
    },
    [key],
  );

  const add = useCallback(
    (id: TId) => {
      update((ids) => (ids.includes(id) ? ids : [...ids, id]));
    },
    [update],
  );

  const remove = useCallback(
    (id: TId) => {
      update((ids) => (ids.includes(id) ? ids.filter((entry) => entry !== id) : ids));
    },
    [update],
  );

  const restore = useCallback(
    (id: TId, index: number) => {
      update((ids) => {
        if (ids.includes(id)) return ids;
        const at = Math.min(Math.max(index, 0), ids.length);
        return [...ids.slice(0, at), id, ...ids.slice(at)];
      });
    },
    [update],
  );

  const clear = useCallback(() => {
    update((ids) => (ids.length === 0 ? ids : []));
  }, [update]);

  const replace = useCallback(
    (ids: readonly TId[]): boolean => {
      // A fresh array, so the committed selection never aliases the caller's.
      const next = sanitize(ids, isId);
      const saved = setPreference(key, next, userId);
      setState((previous) => ({ ...previous, ids: next }));
      return saved;
    },
    [isId, key, userId],
  );

  const activeIds = state.ids;
  const isActive = useCallback((id: TId) => activeIds.includes(id), [activeIds]);

  return { activeIds, isActive, add, remove, restore, clear, replace, defaults };
}
