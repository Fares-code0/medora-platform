import { useEffect, useRef, useState } from 'react';

import { SEARCH_DEBOUNCE_MS } from '@/constants';

/**
 * The text of a search box whose applied search lives elsewhere (the URL).
 *
 * **Out:** once typing pauses, the text is applied if it is not the applied
 * search already. The two are compared, rather than waiting for the text to
 * change, so a search that came from a link and is cleared at once is cleared
 * in the list too. The page owns the wait, not the SearchBar, so it survives a
 * tab that unmounts the box (#448). Leave `onDebouncedChange` unwired.
 *
 * **In:** the box follows the applied search when it changes from outside: a
 * link, Back, "Clear search & filters". It does not follow its own search
 * arriving, because by then the user may have cleared the box or typed on, and
 * copying the older text back would undo that.
 */
export function useSearchBox(applied: string, apply: (query: string) => void) {
  const [text, setText] = useState(applied);
  /** The applied search the box already accounts for. */
  const known = useRef(applied);
  const latestApply = useRef(apply);
  latestApply.current = apply;

  useEffect(() => {
    if (known.current === applied) return;
    known.current = applied;
    setText(applied);
  }, [applied]);

  useEffect(() => {
    if (text === applied) return;
    const timer = setTimeout(() => {
      known.current = text;
      latestApply.current(text);
    }, SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, applied]);

  return { text, setText };
}
