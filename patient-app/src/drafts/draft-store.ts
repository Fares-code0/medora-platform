import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Unsent text, held in memory only.
 *
 * A tab stack pops back to its root when the patient leaves the tab
 * (`AppTabs`, on blur), which unmounts the screens above it and with them
 * every `useState` they held. What a patient was half way through writing
 * (a message, a reschedule note, a changed phone number) must not vanish
 * because they glanced at another tab, so those few fields are held here
 * instead.
 *
 * ── Memory, never disk ───────────────────────────────────────────────
 * A draft is PHI, and this client writes none to device storage (T-03).
 * The store is a module-level `Map`: it dies with the process, and
 * `clearPhiCache` / the link-change sweep (`api/query-client.ts`) empty it
 * early, on sign-out, a session ended by the server or a background
 * timeout, and when the linked record changes. It imports nothing but
 * React — `draft-store.test.ts` keeps it that way.
 */
const drafts = new Map<string, unknown>();

/**
 * Bumped by every `clearAllDrafts()`. A hook remembers the value it was born
 * (or last re-synced) with: one whose generation is behind has outlived a
 * sweep, and must not write anything back (see `useDraft`).
 */
let generation = 0;

/**
 * Hooks mounted over a key hear about a removal (or a restore, which
 * carries the value), so none keeps showing what is no longer there.
 */
type RemovalListener = (key: string | null, restored?: unknown) => void;
const listeners = new Set<RemovalListener>();

function notifyRemoved(key: string | null, restored?: unknown): void {
  for (const listener of [...listeners]) listener(key, restored);
}

export function getDraft<T>(key: string): T | undefined {
  return drafts.get(key) as T | undefined;
}

export function setDraft<T>(key: string, value: T): void {
  drafts.set(key, value);
}

export function clearDraft(key: string): void {
  drafts.delete(key);
  notifyRemoved(key);
}

/** The sweep counter: read it when a send starts, hand it to `restoreDraft` when it ends. */
export function draftGeneration(): number {
  return generation;
}

/**
 * Puts a draft back after a send that was handed off did not go through.
 *
 * A send takes its text out of the store when it starts, so a screen opened
 * again meanwhile cannot show a question that is already on its way. If the
 * turn then ends without the message being taken, this returns the text —
 * but only if no sweep has run since (`since`: the generation read when the
 * send started: the next session's key is not ours to write) and nothing has
 * been typed under the key in the meantime. It is a module-level call
 * because the screen that started the send may be gone, and a gone screen's
 * own `setValue` is dropped by design. Returns whether it wrote.
 */
export function restoreDraft<T>(key: string, value: T, since: number): boolean {
  if (since !== generation || drafts.has(key)) return false;
  drafts.set(key, value);
  notifyRemoved(key, value);
  return true;
}

export function clearAllDrafts(): void {
  drafts.clear();
  generation += 1;
  notifyRemoved(null);
}

/** Plain-data equality: a draft is a string or a small record of strings. */
function sameValue(a: unknown, b: unknown): boolean {
  return Object.is(a, b) || JSON.stringify(a) === JSON.stringify(b);
}

/**
 * State that survives the screen holding it unmounting.
 *
 * Initialised from the store, and every change is written through. A value
 * equal to `initial` (an emptied field) removes the key, through
 * `clearDraft`, so every other hook mounted over the key empties too. `clear`
 * puts the state back to `initial` and does the same — call it on a
 * successful send or save, and on an explicit discard.
 *
 * ── After the screen is gone, or a sweep has run ─────────────────────
 * A send or a save resolves later than the screen that started it, so the
 * callbacks of an unmounted screen still arrive. They may only REMOVE:
 *
 * - A write from an unmounted hook is dropped. Nothing may put text back
 *   after the screen that held it has gone, least of all after
 *   `clearAllDrafts()` has swept it for a sign-out or a link change.
 * - A removal from an unmounted hook removes the key only while the store
 *   still holds what that hook last held. Text the patient has typed since,
 *   in a screen opened again over the same key, is not theirs to wipe.
 * - A hook that has outlived a sweep drops its removals too: the key may now
 *   belong to the next session.
 * - A hook still mounted when a sweep runs is emptied and starts over from
 *   the new generation, so the patient can go on typing.
 *
 * The key is normally read once. If a caller changes it while mounted (the
 * assistant's "new" conversation gaining its id), the held draft moves to
 * the new key.
 */
export function useDraft<T>(
  key: string,
  initial: T,
): readonly [T, (next: T | ((previous: T) => T)) => void, () => void] {
  const initialRef = useRef(initial);
  const keyRef = useRef(key);
  const born = useRef(generation);
  const mounted = useRef(false);
  const [value, setValueState] = useState<T>(() => getDraft<T>(key) ?? initial);
  // The latest value, synchronously, so two updates in one tick compose.
  const valueRef = useRef(value);

  const reset = useCallback(() => {
    born.current = generation;
    valueRef.current = initialRef.current;
    setValueState(initialRef.current);
  }, []);

  /** Removes the key, if this hook is still entitled to. */
  const remove = useCallback(() => {
    if (born.current !== generation) return;
    const current = drafts.get(keyRef.current);
    if (!mounted.current && current !== undefined && !sameValue(current, valueRef.current)) {
      return;
    }
    valueRef.current = initialRef.current;
    clearDraft(keyRef.current);
    setValueState(initialRef.current);
  }, []);

  const setValue = useCallback(
    (next: T | ((previous: T) => T)) => {
      const resolved =
        typeof next === 'function' ? (next as (previous: T) => T)(valueRef.current) : next;
      if (sameValue(resolved, initialRef.current)) {
        remove();
        return;
      }
      if (!mounted.current || born.current !== generation) return;
      valueRef.current = resolved;
      drafts.set(keyRef.current, resolved);
      setValueState(resolved);
    },
    [remove],
  );

  // A sweep (sign-out, link change) while the screen is open must empty
  // the field too, not only the store.
  useEffect(() => {
    mounted.current = true;
    // A sweep between the first render and this effect left the state
    // holding what it has since removed from the store.
    if (born.current !== generation) reset();
    else {
      // The store can have changed between this render and now (a screen
      // that left in the same commit handed its text over); show what it
      // holds, not what it held at render.
      const held = drafts.has(keyRef.current) ? drafts.get(keyRef.current) : initialRef.current;
      if (!sameValue(held, valueRef.current)) {
        valueRef.current = held as T;
        setValueState(held as T);
      }
    }
    const onRemoved: RemovalListener = (removed, restored) => {
      if (removed !== null && removed !== keyRef.current) return;
      if (removed !== null && restored !== undefined) {
        // A send that did not go through gave the text back.
        valueRef.current = restored as T;
        setValueState(restored as T);
        return;
      }
      reset();
    };
    listeners.add(onRemoved);
    return () => {
      mounted.current = false;
      listeners.delete(onRemoved);
    };
  }, [reset]);

  // The key changed under a mounted hook: the draft goes with it.
  useEffect(() => {
    const previous = keyRef.current;
    if (previous === key) return;
    keyRef.current = key;
    drafts.delete(previous);
    if (!sameValue(valueRef.current, initialRef.current)) {
      drafts.set(key, valueRef.current);
      return;
    }
    // Nothing held: whatever the new key already has is what shows.
    const stored = drafts.get(key);
    if (stored !== undefined) {
      valueRef.current = stored as T;
      setValueState(stored as T);
    }
  }, [key]);

  return [value, setValue, remove] as const;
}
