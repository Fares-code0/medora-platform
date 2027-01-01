/** The `Idempotency-Key` one body is sent under. */
export type EntryKeyFor = (body: unknown) => string;

export interface EntryKeys {
  readonly keyFor: EntryKeyFor;
  readonly forget: () => void;
}

/**
 * The keys of one opening of a form that creates something (ADR-014). The same
 * body sent again reuses its key, so the server replays what a lost answer
 * already stored; an edited one is a different request and takes a new key.
 *
 * The form holds them and forgets them when it closes: the server replays a
 * key for a day, so one that outlived its form would answer a later, identical
 * entry with the old one and store nothing. In memory only: the bodies carry
 * names, contact details and clinical text.
 */
export function createEntryKeys(): EntryKeys {
  const keys = new Map<string, string>();
  return {
    keyFor: (body) => {
      const intent = JSON.stringify(body);
      const key = keys.get(intent) ?? crypto.randomUUID();
      keys.set(intent, key);
      return key;
    },
    forget: () => keys.clear(),
  };
}
