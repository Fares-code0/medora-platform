import { useSyncExternalStore } from 'react';

import { registerSessionMemoryReset } from '@/api/session-memory';
import type { ChatMessage, MessageAttachment } from '@/features/shared-domain/conversations';

/**
 * What this tab has typed or tried to send and the server has not confirmed:
 * one unsent draft per conversation, and every send still in flight or
 * refused. Kept outside the chat pane because that pane goes away when the
 * reader opens another conversation, while the send it started does not. A
 * copy belongs to its conversation and is never shown in another.
 *
 * Patient content, so memory only: never storage, and dropped at every
 * session boundary (`clearSessionMemory`), but not when the same account's
 * permissions change: an unsent message is still its author's to retry.
 */
export interface OutboxEntry {
  readonly conversationId: string;
  /** `sending` until the server answers, then `failed` or gone. */
  readonly message: ChatMessage;
  /** The intent's `Idempotency-Key`; Retry reuses it, with the same request. */
  readonly key: string;
  readonly attachments: readonly MessageAttachment[];
}

const drafts = new Map<string, string>();
const listeners = new Set<() => void>();
let entries: readonly OutboxEntry[] = [];
let epoch = 0;

function publish(next: readonly OutboxEntry[]): void {
  entries = next;
  listeners.forEach((listener) => {
    listener();
  });
}

registerSessionMemoryReset((sameAccount) => {
  if (sameAccount) return;
  epoch += 1;
  drafts.clear();
  publish([]);
});

/**
 * Changes at every session boundary. A write that began under an earlier
 * epoch belongs to a session that has ended and must not be recorded.
 */
export function outboxEpoch(): number {
  return epoch;
}

/** The text last typed here for a conversation; `undefined` if none was. */
export function heldDraft(conversationId: string): string | undefined {
  return drafts.get(conversationId);
}

export function holdDraft(conversationId: string, draft: string): void {
  drafts.set(conversationId, draft);
}

/** Adds an entry, or replaces the one with its key (a retry, or its failure). */
export function holdSend(entry: OutboxEntry): void {
  publish(
    entries.some((held) => held.key === entry.key)
      ? entries.map((held) => (held.key === entry.key ? entry : held))
      : [...entries, entry],
  );
}

export function releaseSend(key: string): void {
  if (entries.some((held) => held.key === key)) {
    publish(entries.filter((held) => held.key !== key));
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Every unconfirmed send, oldest first; the caller picks its conversation's. */
export function useOutbox(): readonly OutboxEntry[] {
  return useSyncExternalStore(subscribe, () => entries);
}
