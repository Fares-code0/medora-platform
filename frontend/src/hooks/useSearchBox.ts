import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * The text of a search box whose applied search lives elsewhere (the URL).
 *
 * The box follows the applied search when it changes from outside: a link,
 * Back, "Clear search & filters". It does not follow its own search arriving,
 * because by then the user may have cleared the box or typed on, and copying
 * the older text back would undo that (#448).
 *
 * Wire `applyFromBox` to the SearchBar's `onDebouncedChange`.
 */
export function useSearchBox(applied: string, apply: (query: string) => void) {
  const [text, setText] = useState(applied);
  /** The applied search the box already accounts for. */
  const known = useRef(applied);

  useEffect(() => {
    if (known.current === applied) return;
    known.current = applied;
    setText(applied);
  }, [applied]);

  const applyFromBox = useCallback(
    (query: string) => {
      known.current = query;
      apply(query);
    },
    [apply],
  );

  return { text, setText, applyFromBox };
}
