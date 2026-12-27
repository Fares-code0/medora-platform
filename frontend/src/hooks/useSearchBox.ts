import { useCallback, useEffect, useRef, useState } from 'react';

import { SEARCH_DEBOUNCE_MS } from '@/constants';

/**
 * The text of a search box whose applied search lives elsewhere (the URL).
 *
 * The box follows the applied search when it changes from outside: a link,
 * Back, "Clear search & filters". It does not follow its own search arriving,
 * because by then the user may have cleared the box or typed on, and copying
 * the older text back would undo that (#448).
 *
 * The debounce lives here, next to the text, and only `setText` starts it.
 * Debouncing the displayed text in the SearchBar instead loses edits: text that
 * came from a link and was cleared at once looks like no change, and a SearchBar
 * that unmounts (a tab switch) takes the pending search with it. So give the
 * SearchBar `text` and `setText`, and no `onDebouncedChange`.
 */
export function useSearchBox(applied: string, apply: (query: string) => void) {
  const [text, setTextState] = useState(applied);
  /** The applied search the box already accounts for. */
  const known = useRef(applied);
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The latest `apply`: a filter may have changed while the search was pending.
  const applyRef = useRef(apply);
  applyRef.current = apply;

  useEffect(() => {
    if (known.current === applied) return;
    known.current = applied;
    clearTimeout(pending.current);
    setTextState(applied);
  }, [applied]);

  useEffect(() => () => clearTimeout(pending.current), []);

  const setText = useCallback((next: string) => {
    setTextState(next);
    clearTimeout(pending.current);
    pending.current = setTimeout(() => {
      if (known.current === next) return;
      known.current = next;
      applyRef.current(next);
    }, SEARCH_DEBOUNCE_MS);
  }, []);

  return { text, setText };
}
