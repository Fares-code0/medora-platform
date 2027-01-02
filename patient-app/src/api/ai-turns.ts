/**
 * The patient assistant's turns that are in flight right now.
 *
 * A chat screen that is left while a reply is streaming does NOT cancel
 * it: the reply finishes on the server and is there when the patient
 * comes back. That means a turn can outlive the screen that started it,
 * so something outside the screen has to be able to end it — and the one
 * moment that must is the end of the session. `clearPhiCache` and
 * `resetPhiCache` (the sign-out / session-loss / background-timeout sweeps)
 * call `abortAllAiTurns()`, so no assistant stream keeps reading, and nothing
 * keeps feeding a cache that was just emptied, after the patient has
 * signed out.
 *
 * It lives in `api/` beside the query cache it is swept with, and it
 * holds only `AbortController`s: no message text, nothing to persist.
 */
const inFlight = new Set<AbortController>();

/** Registers a turn's controller; the returned function removes it. */
export function trackAiTurn(controller: AbortController): () => void {
  inFlight.add(controller);
  return () => {
    inFlight.delete(controller);
  };
}

/** Aborts every assistant turn that is still streaming. Safe to call at any time. */
export function abortAllAiTurns(): void {
  const turns = [...inFlight];
  inFlight.clear();
  for (const turn of turns) turn.abort();
}
