/**
 * The payload of an audit event as a reader of the ledger gets it (§14.2).
 *
 * The ledger says *that* a reason or a note was given (`audit.types.ts`); what
 * it says is chart content. Rows are append-only, so a text that one of these
 * events carries is withheld when the event is read. Everything else in the
 * payload is handed out as it was written.
 */

import type { Prisma } from '../../../generated/prisma/client';

interface Withheld {
  /** The key that holds the text. */
  readonly text: string;
  /** The key the reader gets instead: whether there was one. */
  readonly given: string;
}

/** Event type → its free text about a patient. */
const WITHHELD: ReadonlyMap<string, Withheld> = new Map([
  // The text is on the prescription and in its timeline.
  ['prescription.cancel', { text: 'reason', given: 'reasonGiven' }],
  ['prescription.discontinue', { text: 'reason', given: 'reasonGiven' }],
  // Interim, with D-14.1: the note stays in the row, its only durable home.
  ['lab_order.review', { text: 'acknowledgmentNote', given: 'acknowledgmentGiven' }],
]);

export function readablePayload(eventType: string, payload: Prisma.JsonValue): NonNullable<Prisma.JsonValue> {
  if (payload === null) return {};

  const withheld = WITHHELD.get(eventType);
  if (withheld === undefined || typeof payload !== 'object' || Array.isArray(payload)) return payload;
  if (!(withheld.text in payload)) return payload;

  const { [withheld.text]: text, ...rest } = payload;
  return { ...rest, [withheld.given]: typeof text === 'string' && text.trim() !== '' };
}
