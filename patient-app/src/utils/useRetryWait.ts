import { useEffect, useState } from 'react';

/**
 * Whether a server-imposed wait (`429` `Retry-After`) is still running.
 *
 * `trigger` is the failure the wait belongs to: a new failure object
 * restarts it, `null` (no failure) ends it. `seconds` null or not
 * positive means there is no wait to honour.
 *
 * True from the very first render that carries the failure — not only
 * after an effect — so the action it disables is never pressable for a
 * frame. It never retries anything itself (issue #97: no automatic
 * retry before `Retry-After`).
 */
export function useRetryWait(trigger: unknown, seconds: number | null): boolean {
  const [elapsedFor, setElapsedFor] = useState<unknown>(null);
  const active = trigger !== null && trigger !== undefined && seconds !== null && seconds > 0;

  useEffect(() => {
    if (!active) return undefined;
    const timer = setTimeout(() => setElapsedFor(trigger), (seconds ?? 0) * 1000);
    return () => clearTimeout(timer);
  }, [active, seconds, trigger]);

  return active && elapsedFor !== trigger;
}
