/**
 * What this browser remembers about its session between page loads, and what
 * its tabs tell each other (FRONTEND_ARCHITECTURE.md §6.4).
 *
 * The refresh cookie is the browser's, but "locked" and "signed out" used to
 * be known only to the tab that did it. They are kept here instead: one record
 * in localStorage, which outlives a reload and a restart, and whose `storage`
 * event is how the other tabs hear of a change.
 *
 * The record is an account id and a state: no token, no name, no patient
 * data. It never opens anything. At worst it asks for a password that
 * was not needed, and the next sign-in always replaces it.
 *
 * Every function is safe where storage is unavailable: the tab then behaves
 * as it would alone.
 */

const STATE_KEY = 'medora.session-state';
const ACTIVITY_KEY = 'medora.last-activity';

const STATES = ['active', 'locked', 'signed-out'] as const;

/** `signed-out` means the server has not confirmed it yet; once it has, there is no record. */
export type SessionState = (typeof STATES)[number];

export interface SessionMarker {
  readonly state: SessionState;
  readonly userId: string;
}

function parse(raw: string | null): SessionMarker | null {
  if (raw === null) return null;
  try {
    const value = JSON.parse(raw) as Partial<SessionMarker> | null;
    const state = STATES.find((each) => each === value?.state);
    if (state === undefined || typeof value?.userId !== 'string') return null;
    return { state, userId: value.userId };
  } catch {
    return null;
  }
}

export function readSessionMarker(): SessionMarker | null {
  try {
    return parse(window.localStorage.getItem(STATE_KEY));
  } catch {
    return null;
  }
}

function remove(): void {
  try {
    window.localStorage.removeItem(STATE_KEY);
  } catch {
    // Storage unavailable: nothing was kept.
  }
}

/** The browser's session is now this account's, whatever was recorded before. */
export function claimSession(userId: string): void {
  try {
    const marker: SessionMarker = { state: 'active', userId };
    window.localStorage.setItem(STATE_KEY, JSON.stringify(marker));
  } catch {
    // A record that cannot be replaced must not outlive this sign-in.
    remove();
  }
}

/**
 * Records a change to this account's own session. An account that has since
 * signed in owns the record, so a tab still showing the previous one leaves it
 * alone. Returns whether it was recorded.
 */
export function markSession(state: SessionState, userId: string): boolean {
  const owner = readSessionMarker();
  if (owner !== null && owner.userId !== userId) return false;
  try {
    const marker: SessionMarker = { state, userId };
    window.localStorage.setItem(STATE_KEY, JSON.stringify(marker));
    return true;
  } catch {
    return false;
  }
}

/** The server has confirmed this account's sign-out: nothing is left to remember. */
export function forgetSignOut(userId: string): void {
  const marker = readSessionMarker();
  if (marker?.state === 'signed-out' && marker.userId === userId) remove();
}

/**
 * Calls back when another tab changes the record; returns the unsubscribe.
 * What the record says by now counts, not what it said then: a sign-in may
 * have replaced it since. Only where it is gone (a sign-out already
 * confirmed) is the news itself all there is.
 */
export function watchSessionMarker(onChange: (marker: SessionMarker | null) => void): () => void {
  const listener = (event: StorageEvent) => {
    // A null key is the whole storage being cleared.
    if (event.key !== STATE_KEY && event.key !== null) return;
    onChange(readSessionMarker() ?? parse(event.newValue));
  };
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

/** When the user last did something in any tab; `null` if that is not known. */
export function readLastActivity(): number | null {
  try {
    const at = Number(window.localStorage.getItem(ACTIVITY_KEY) ?? Number.NaN);
    return Number.isFinite(at) ? at : null;
  } catch {
    return null;
  }
}

export function recordActivity(at: number): void {
  try {
    window.localStorage.setItem(ACTIVITY_KEY, String(at));
  } catch {
    // Storage unavailable: this tab's own clock still counts it.
  }
}
