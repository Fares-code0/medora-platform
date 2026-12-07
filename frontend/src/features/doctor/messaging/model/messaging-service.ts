import type {
  ChatMessage,
  Contact,
  Conversation,
  MessageAttachment,
} from '@/features/shared-domain/conversations';

/**
 * The messaging port — `api/seam.ts`'s pattern, one feature, one port.
 *
 * **Where this file lives, and why it is not in `src/types/`.** The same
 * reasoning the laboratory and pharmacy ports record
 * (`labs/model/lab-service.ts`): `import/no-restricted-paths` forbids
 * `src/api` from importing a feature, so a port under `features/` cannot have
 * an HTTP adapter in `src/api/endpoints/`. The adapter therefore sits in the
 * feature's own `http/` folder (`http/http-messaging-service.ts`), on the
 * REST surface of API §9 (`/conversations`, `/conversations/{id}/messages`,
 * `/conversations/{id}/read`, `/messages/search`).
 */

/**
 * The mutable per-conversation flags. Every field is optional because the
 * surfaces that write them each own exactly one — the folder rail writes
 * `archived`, the row menu writes `pinned`/`starred`/`muted`, the thread
 * writes `unreadCount` — and a patch that had to carry the others would let
 * one control silently reset another's state.
 */
export interface ConversationPatch {
  readonly pinned?: boolean;
  readonly starred?: boolean;
  readonly archived?: boolean;
  readonly muted?: boolean;
  readonly unreadCount?: number;
  readonly draft?: string;
}

/** The edit window, from the message's `sentAt` (backend `EDIT_WINDOW_MS`). */
export const MESSAGE_EDIT_WINDOW_MS = 5 * 60 * 1000;
/** The longest message body the server accepts. */
export const MESSAGE_MAX_LENGTH = 16_000;

/**
 * Attachment rules, transcribed from the server's `message_attachment` policy
 * (`backend/src/shared/files/file-policy.ts`) and `sendMessageSchema`
 * (`attachmentIds` max 10). The server still decides — its 422 wording is
 * shown — these only stop an upload that could never be accepted.
 */
export const ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
export const ATTACHMENT_MAX_COUNT = 10;
export const ATTACHMENT_MIME_TYPES: readonly string[] = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'text/csv',
  'text/plain',
];

export interface SendMessageInput {
  readonly conversationId: string;
  readonly body: string;
  /**
   * Which try this is. The composer's retry re-sends the same body, and the
   * transport needs to tell a first attempt from a retry so a failed copy is
   * flipped rather than duplicated in the thread.
   */
  readonly attempt: number;
  /**
   * One key per send *intent* (API §0.5, ADR-014): reused by that intent's
   * retries, never by a different message, so a send the network lost but
   * the server executed is answered with the stored message rather than
   * posted twice. `POST /conversations/{id}/messages` is `@Idempotent()`.
   */
  readonly idempotencyKey?: string;
  /**
   * The thread had a saved draft. Sending does not clear it server-side, so
   * a transport that stores drafts clears it after a successful send.
   */
  readonly clearDraft?: boolean;
  /**
   * Uploads (`uploadAttachment`) to send with the message. A retry reuses
   * the same ids with the same key: the request must be the same request.
   */
  readonly attachmentIds?: readonly string[];
}

/** One page of a thread, oldest message first; `nextCursor` reads further back. */
export interface ThreadPage {
  readonly messages: readonly ChatMessage[];
  readonly nextCursor: string | null;
}

/** A conversation whose message bodies matched a search, and how many of them did. */
export interface MessageSearchHit {
  readonly conversationId: string;
  readonly matches: number;
}

/**
 * What this transport can do. The screen asks rather than assumes, so a
 * control the server does not offer is disabled with its reason instead of
 * failing on click — and the demo's simulated replies never appear live.
 */
export interface MessagingCapabilities {
  /** The demo's canned counterpart reply behind a typing indicator. */
  readonly simulatedReplies: boolean;
  /** `PATCH /conversations/{id}` has no `unreadCount` field (API §9.7). */
  readonly markUnread: boolean;
  /** No route deletes a conversation; patient threads keep their history (API §9.5). */
  readonly deleteConversation: boolean;
  /**
   * The transport keeps a failed send in the thread itself (the demo store).
   * The server keeps nothing it refused, so live the screen holds the failed
   * copy and its Retry.
   */
  readonly keepsFailedSends: boolean;
  /** The composer's "type [fail]" hint is a demo device. */
  readonly demoHints: boolean;
  /**
   * Uploading and downloading message attachments (`POST /files` kind
   * `message_attachment`, `GET /attachments/{id}/download`). The demo store
   * holds no bytes, so it has nothing to upload to or download from.
   */
  readonly attachments: boolean;
}

export interface MessagingService {
  readonly capabilities: MessagingCapabilities;

  /* ── Reads ─────────────────────────────────────────────────── */
  fetchContacts(): Promise<readonly Contact[]>;
  /**
   * Every conversation of the signed-in user, each carrying at most its
   * latest message as the list preview — the thread itself is
   * `fetchThread`. `viewerId` is the signed-in account, so the transport can
   * tell "me" from a participant id.
   */
  fetchConversations(viewerId: string | null): Promise<readonly Conversation[]>;
  /** One page of a thread, read backwards from `before` (newest page first). */
  fetchThread(
    conversationId: string,
    viewerId: string | null,
    before?: string,
  ): Promise<ThreadPage>;
  /** Full-text search over message bodies in the caller's own threads (API §9.8). */
  searchMessages(query: string): Promise<readonly MessageSearchHit[]>;
  /**
   * The shell's unread badge. Its own method rather than a count derived
   * from `fetchConversations` on the client, because the badge is polled
   * from every page in the workspace and pulling every thread's messages to
   * add up six integers is the wrong request to repeat on a timer.
   */
  fetchMessagingBadge(): Promise<{ readonly unread: number }>;

  /* ── Writes ────────────────────────────────────────────────── */
  updateConversation(id: string, patch: ConversationPatch): Promise<void>;
  deleteConversation(id: string): Promise<void>;
  sendMessage(input: SendMessageInput): Promise<void>;
  /**
   * Edits the viewer's own sent message (`PATCH /conversations/{id}/messages/
   * {messageId}`). The server decides: author only, within
   * {@link MESSAGE_EDIT_WINDOW_MS} of `sentAt`, 1–16000 characters. Resolves
   * once the server has confirmed; the screen re-reads the thread.
   */
  editMessage(conversationId: string, messageId: string, body: string): Promise<void>;
  markConversationRead(id: string): Promise<void>;
  /** Opens (or creates) the direct conversation with a contact. */
  openDirectConversation(contactId: string): Promise<string>;

  /**
   * Stores one file as a message upload and answers it as the attachment it
   * will become. Its `id` is what `SendMessageInput.attachmentIds` carries.
   */
  uploadAttachment(file: File): Promise<MessageAttachment>;
  /**
   * A short-lived signed URL for one attachment in a thread the caller is
   * in. Refused with 403 `scan_pending` until the malware scan clears it.
   */
  attachmentDownloadUrl(attachmentId: string): Promise<string>;

  /**
   * Draft autosave. **Synchronous and fire-and-forget by contract**, because
   * it fires on every debounced keystroke in the composer: a promise here
   * would put a hundred in-flight writes behind one thread and the last one
   * to resolve — not the last one typed — would win. A real transport
   * implements this as a local write plus its own coalesced flush, which is
   * why the signature returns `void` rather than `Promise<void>`.
   */
  saveDraft(id: string, draft: string): void;

  /**
   * The simulated counterpart reply, and the one method here that a real
   * transport will not implement: a colleague answering is an inbound event
   * on a realtime channel, not something this client asks for. It stays on
   * the port so the mock adapter is reachable only through the seam like
   * every other method; a live adapter answers it by doing nothing and the
   * reply arrives over the channel instead.
   */
  deliverReply(conversationId: string): Promise<void>;
}

export type { ChatMessage, Contact, Conversation, MessageAttachment };
