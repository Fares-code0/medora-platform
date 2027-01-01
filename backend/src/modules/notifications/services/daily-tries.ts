/**
 * A notice that is due once a day gets another try that day, but only when an
 * event of it has ended and told nobody: it failed for good, or whoever it was
 * for had left. The tries have keys of their own, so a second run or replica
 * still publishes nothing twice.
 */

/** In all, the first one included. */
const TRIES = 3;

export interface PublishedEvent {
  /** Somebody has a notice from it. */
  readonly told: boolean;
  /** It is over, and nobody has one. */
  readonly toldNobody: boolean;
}

/** The day's key, and those of the tries after one that told nobody. */
export function keysOf(dedupeKey: string): string[] {
  return Array.from({ length: TRIES }, (_, n) => (n === 0 ? dedupeKey : `${dedupeKey}:${String(n + 1)}`));
}

/** The key to publish now; none while a try waits or has told somebody, or when all are spent. */
export function keyToPublish(dedupeKey: string, earlier: ReadonlyMap<string, PublishedEvent>): string | undefined {
  const next = keysOf(dedupeKey).find((key) => earlier.get(key)?.toldNobody !== true);
  return next === undefined || earlier.has(next) ? undefined : next;
}
