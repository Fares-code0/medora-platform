/**
 * Messaging wire shapes (API §9).
 *
 * `participantIds` are `users.id`. That is deliberate and matches the
 * frontend's `Conversation.participantIds`: a thread is between
 * accounts, and resolving them to names is the contacts directory's job
 * (§9.9), not this projection's. Repeating names on every thread row
 * would also mean a renamed colleague was stale in every list until the
 * next write.
 *
 * ## `mine` and `self`
 *
 * The session names its account by `users.public_id` (`usr_…`), and these
 * shapes by `users.id`, so a client cannot match one to the other. `mine`
 * (the caller wrote this message) and `self` (the caller is this
 * participant) answer that here, for the account making the request. The
 * administrator oversight views carry neither: their reader is not a party
 * to the thread.
 */

export interface MessageAttachmentView {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly sizeBytes: number;
  /** Null until scanned. The download gate reads this, not the client. */
  readonly scannedAt: string | null;
}

export interface MessageView {
  readonly id: string;
  readonly conversationId: string;
  readonly authorId: string | null;
  /** Whether the caller wrote this message. */
  readonly mine: boolean;
  readonly kind: string;
  readonly body: string;
  readonly sentAt: string;
  readonly status: string;
  /** Present and non-null is the "edited" mark UX 2.8 renders. */
  readonly editedAt: string | null;
  readonly attachments: readonly MessageAttachmentView[];
}

export interface ConversationParticipantView {
  /** `users.id`, as in `participantIds`. */
  readonly userId: string;
  /** Whether this participant is the caller. Exactly one in a listed thread. */
  readonly self: boolean;
}

export interface ConversationView {
  readonly id: string;
  readonly kind: string;
  readonly topic: string | null;
  readonly participantIds: readonly string[];
  /** The same accounts as `participantIds`, in the same order. */
  readonly participants: readonly ConversationParticipantView[];
  readonly patientId: string | null;
  /**
   * True when the patient reads and writes this thread (#203). `patientId` is
   * also set on a thread between colleagues about a patient, so a client must
   * use this field to warn the writer.
   */
  readonly withPatient: boolean;
  readonly readOnly: boolean;
  readonly lastActivityAt: string;
  readonly unreadCount: number;
  readonly pinned: boolean;
  readonly starred: boolean;
  readonly archived: boolean;
  readonly muted: boolean;
  readonly draft: string;
  readonly lastMessage: {
    readonly id: string;
    readonly authorId: string | null;
    /** Whether the caller wrote this message. */
    readonly mine: boolean;
    readonly body: string;
    readonly sentAt: string;
  } | null;
}

export interface SearchHitView {
  readonly messageId: string;
  readonly conversationId: string;
  readonly topic: string | null;
  readonly authorId: string | null;
  /** Whether the caller wrote this message. */
  readonly mine: boolean;
  readonly body: string;
  readonly sentAt: string;
}
