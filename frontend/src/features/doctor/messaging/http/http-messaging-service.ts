import { apiClient, UPLOAD_TIMEOUT_MS } from '@/api/client';
import {
  LARGE_LIST_MAX_PAGES,
  asRecord,
  fetchAllPages,
  malformedResponse,
  notConnected,
  readArray,
  readBoolean,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';
import { registerSessionMemoryReset } from '@/api/session-memory';
import {
  ME_ID,
  type AttachmentKind,
  type ChatMessage,
  type Conversation,
  type MessageAttachment,
  type MessageKind,
  type MessageStatus,
} from '@/features/shared-domain/conversations';

import type {
  ConversationPatch,
  MessageSearchHit,
  MessagingService,
  SendMessageInput,
  ThreadPage,
} from '../model/messaging-service';

/**
 * Messaging over HTTP — API §9 (`backend/src/modules/messaging/controllers/
 * conversation.controller.ts`, `message-search.controller.ts`), all under
 * `can:messages.send`; a thread the caller is not in answers 404, never 403.
 *
 * What the server serves, and so what this adapter does:
 *
 * · `GET /conversations?folder=&page=&pageSize=` — the list, paginated. The
 *   inbox's folders and their counts are derived on the client from the
 *   per-viewer state every row carries, so the adapter reads the two folders
 *   that partition the set (`inbox` = not archived, `archived`) page by page.
 * · `GET /conversations/{id}/messages?before=&pageSize=` — the thread, newest
 *   first, cursor-paginated (`nextCursor`). Returned here oldest first.
 * · `POST /conversations/{id}/messages` — send, `@Idempotent()`: the caller's
 *   `Idempotency-Key` makes a retried send safe.
 * · `PATCH /conversations/{id}/messages/{messageId} { body }` — edit own message
 *   (author only, 5-minute window; 409 once it has passed, 403 not the author).
 * · `POST /conversations/{id}/read { messageId }` — read up to a message.
 * · `PATCH /conversations/{id}` — pin / star / archive / mute / draft.
 * · `GET /messages/search?q=` — body search inside the caller's own threads.
 * · `GET /notifications/badge-counts` — the shell's unread number (API §11).
 * · `POST /files` (multipart, `kind=message_attachment`) — an upload whose
 *   file id a send carries in `attachmentIds` (API §9.4, §17.1).
 * · `GET /attachments/{id}/download` — a short-lived signed URL; 403
 *   `scan_pending` until the malware scan clears the file (API §9.10).
 * · `POST /conversations { participantIds }` — `@Idempotent()`; creates a
 *   thread with colleagues at the caller's hospital (API §9.2). Used by
 *   `openDirectConversation` when no direct thread with that account exists.
 *
 * What it does **not** serve, so the screen disables rather than fakes:
 *
 * · the contacts directory (API §9.9 `GET /contacts` is not implemented), so
 *   there is no list of people to address a new conversation to and
 *   participant ids cannot be resolved to names — `openDirectConversation`
 *   works, but nothing live can hand it a colleague's id yet;
 * · deleting a conversation (no route; patient threads keep their history,
 *   API §9.5 — a message delete is a documented 405);
 * · "mark as unread" (`PATCH` has no `unreadCount`);
 * · realtime delivery (#133 is not built): replies arrive on the next poll.
 */

const STATUSES: readonly MessageStatus[] = ['sending', 'sent', 'delivered', 'read', 'failed'];
const KINDS: readonly MessageKind[] = ['text', 'system'];
const ATTACHMENT_KINDS: readonly AttachmentKind[] = ['file', 'image'];

/** The thread page size: the API's default for §9.3. */
const THREAD_PAGE_SIZE = 50;
/** One search page: enough hits to mark every matching conversation in a doctor's inbox. */
const SEARCH_PAGE_SIZE = 50;
/** Drafts are written once typing settles, not per keystroke. */
const DRAFT_FLUSH_MS = 800;

/**
 * `authorId` as the screen spells it: the signed-in account is `me`.
 *
 * The server says which messages are the caller's (`mine`), because ids cannot:
 * the session names its account `usr_…` and messaging names it by uuid. The
 * comparison is for an API that does not send `mine`.
 */
function authorOf(
  message: Record<string, unknown>,
  viewerId: string | null,
  what: string,
): string {
  const authorId = readOptionalString(message, 'authorId', what);
  if (authorId === null) return '';
  const mine =
    message['mine'] === undefined ? authorId === viewerId : readBoolean(message, 'mine', what);
  return mine ? ME_ID : authorId;
}

/** The *other* people in a thread; `participants[].self` marks the caller, as `mine` does. */
function otherParticipants(
  record: Record<string, unknown>,
  viewerId: string | null,
  what: string,
): readonly string[] {
  if (record['participants'] !== undefined) {
    return readArray(record, 'participants', what)
      .map((value) => asRecord(value, `${what}.participants[]`))
      .filter((participant) => !readBoolean(participant, 'self', `${what}.participants[]`))
      .map((participant) => readString(participant, 'userId', `${what}.participants[]`));
  }
  return readArray(record, 'participantIds', what)
    .map((id) => {
      if (typeof id !== 'string') throw malformedResponse(`${what}.participantIds`);
      return id;
    })
    .filter((id) => id !== viewerId);
}

function sizeLabel(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function toAttachment(value: unknown): MessageAttachment {
  const what = 'message.attachments[]';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    kind: readEnum(record, 'kind', ATTACHMENT_KINDS, what),
    name: readString(record, 'name', what),
    sizeLabel: sizeLabel(readNumber(record, 'sizeBytes', what)),
  };
}

/** A `MessageView` (API §9.3). */
export function toChatMessage(value: unknown, viewerId: string | null): ChatMessage {
  const what = 'message';
  const record = asRecord(value, what);
  const attachments = readArray(record, 'attachments', what).map(toAttachment);
  const editedAt = readOptionalString(record, 'editedAt', what);
  return {
    id: readString(record, 'id', what),
    authorId: authorOf(record, viewerId, what),
    kind: readEnum(record, 'kind', KINDS, what),
    body: readString(record, 'body', what),
    sentAt: readString(record, 'sentAt', what),
    status: readEnum(record, 'status', STATUSES, what),
    ...(attachments.length === 0 ? {} : { attachments }),
    ...(editedAt === null ? {} : { editedAt }),
  };
}

function readLastMessage(value: unknown, viewerId: string | null): ChatMessage[] {
  if (value === null) return [];
  const what = 'conversation.lastMessage';
  const last = asRecord(value, what);
  return [
    {
      id: readString(last, 'id', what),
      authorId: authorOf(last, viewerId, what),
      kind: 'text',
      body: readString(last, 'body', what),
      sentAt: readString(last, 'sentAt', what),
      status: 'sent',
    },
  ];
}

/**
 * A `ConversationView` (API §9.1). The list carries the latest message only
 * (`lastMessage`), which becomes the row's preview; the thread itself is
 * `fetchThread`. The viewer is dropped from `participantIds`: the screen
 * lists the *other* people in a thread.
 */
export function toConversation(value: unknown, viewerId: string | null): Conversation {
  const what = 'conversation';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    participantIds: otherParticipants(record, viewerId, what),
    topic: readOptionalString(record, 'topic', what),
    messages: readLastMessage(record['lastMessage'] ?? null, viewerId),
    unreadCount: readNumber(record, 'unreadCount', what),
    pinned: readBoolean(record, 'pinned', what),
    starred: readBoolean(record, 'starred', what),
    archived: readBoolean(record, 'archived', what),
    muted: readBoolean(record, 'muted', what),
    draft: readString(record, 'draft', what),
    lastActivityAt: readString(record, 'lastActivityAt', what),
    readOnly: readBoolean(record, 'readOnly', what),
    // An API that does not send it has no conversations with patients.
    withPatient: record['withPatient'] !== undefined && readBoolean(record, 'withPatient', what),
  };
}

function conversationPath(id: string): string {
  return `/conversations/${encodeURIComponent(id)}`;
}

function readFolder(folder: 'inbox' | 'archived'): Promise<readonly unknown[]> {
  return fetchAllPages(
    (page, pageSize) => apiClient.get('/conversations', { folder, page, pageSize }),
    'conversations',
    LARGE_LIST_MAX_PAGES,
  );
}

async function fetchThread(
  conversationId: string,
  viewerId: string | null,
  before?: string,
): Promise<ThreadPage> {
  const data = asRecord(
    readData(
      await apiClient.get(`${conversationPath(conversationId)}/messages`, {
        pageSize: THREAD_PAGE_SIZE,
        ...(before === undefined ? {} : { before }),
      }),
      'thread',
    ),
    'thread',
  );
  const newestFirst = readArray(data, 'items', 'thread').map((item) =>
    toChatMessage(item, viewerId),
  );
  return {
    messages: [...newestFirst].reverse(),
    nextCursor: readOptionalString(data, 'nextCursor', 'thread'),
  };
}

/* ── Drafts: a local write, coalesced into one PATCH per pause ─── */

const draftTimers = new Map<string, ReturnType<typeof setTimeout>>();
/** Threads this session saved a non-empty draft on, so a send knows to clear it. */
const draftsWritten = new Set<string>();

// A pending draft belongs to the session that typed it: sent after sign-out
// it would be a request with no session behind it.
registerSessionMemoryReset((sameAccount) => {
  if (sameAccount) return;
  draftTimers.forEach((timer) => {
    clearTimeout(timer);
  });
  draftTimers.clear();
  draftsWritten.clear();
});

function patchConversation(id: string, body: Record<string, unknown>): Promise<void> {
  return apiClient.patch<undefined>(conversationPath(id), body);
}

function cancelDraft(id: string): void {
  const timer = draftTimers.get(id);
  if (timer !== undefined) clearTimeout(timer);
  draftTimers.delete(id);
}

function saveDraft(id: string, draft: string): void {
  cancelDraft(id);
  draftTimers.set(
    id,
    setTimeout(() => {
      draftTimers.delete(id);
      if (draft === '') draftsWritten.delete(id);
      else draftsWritten.add(id);
      // Fire-and-forget by the port's contract: the composer still holds
      // what was typed, so a lost draft write costs nothing on screen, and
      // the next pause writes again.
      patchConversation(id, { draft }).catch(() => undefined);
    }, DRAFT_FLUSH_MS),
  );
}

async function sendMessage(input: SendMessageInput): Promise<void> {
  cancelDraft(input.conversationId);
  const attachmentIds = input.attachmentIds ?? [];
  await apiClient.post(
    `${conversationPath(input.conversationId)}/messages`,
    attachmentIds.length === 0 ? { body: input.body } : { body: input.body, attachmentIds },
    input.idempotencyKey === undefined ? {} : { idempotencyKey: input.idempotencyKey },
  );
  // Sending does not clear a stored draft server-side, and a stale "Draft:"
  // on the row after the message went would misstate the thread.
  if (input.clearDraft === true || draftsWritten.has(input.conversationId)) {
    draftsWritten.delete(input.conversationId);
    await patchConversation(input.conversationId, { draft: '' }).catch(() => undefined);
  }
}

async function editMessage(
  conversationId: string,
  messageId: string,
  body: string,
): Promise<void> {
  const data = await apiClient.patch<unknown>(
    `${conversationPath(conversationId)}/messages/${encodeURIComponent(messageId)}`,
    { body },
  );
  // Strict parse of the confirmed message; the thread re-read shows it.
  toChatMessage(readData(data, 'edited message'), null);
}

/**
 * The signed URL is followed by an anchor click in this origin, so its scheme
 * decides what that click does: a `javascript:`, `data:` or `blob:` URL from a
 * misconfigured API must never become "Download". Object stores sign `https:`;
 * plain `http:` only in a development build (the compose stack's MinIO).
 */
function isFollowableUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  return url.protocol === 'https:' || (import.meta.env.DEV && url.protocol === 'http:');
}

async function uploadAttachment(file: File): Promise<MessageAttachment> {
  const form = new FormData();
  // The kind first: the server reads text parts that precede the file.
  form.append('kind', 'message_attachment');
  form.append('file', file, file.name);
  const what = 'uploaded attachment';
  const record = asRecord(
    readData(await apiClient.post('/files', form, { timeoutMs: UPLOAD_TIMEOUT_MS }), what),
    what,
  );
  return {
    id: readString(record, 'id', what),
    kind: readString(record, 'mimeType', what).startsWith('image/') ? 'image' : 'file',
    name: readString(record, 'name', what),
    sizeLabel: sizeLabel(file.size),
  };
}

async function attachmentDownloadUrl(attachmentId: string): Promise<string> {
  const what = 'attachment download';
  const url = readString(
    asRecord(
      readData(
        await apiClient.get(`/attachments/${encodeURIComponent(attachmentId)}/download`),
        what,
      ),
      what,
    ),
    'url',
    what,
  );
  if (!isFollowableUrl(url)) throw malformedResponse(`${what}.url`);
  return url;
}

/**
 * The direct thread with one account if the caller already has one, else a
 * new one (`POST /conversations` creates unconditionally, so the lookup is
 * what keeps "New message" to a colleague from opening a second thread).
 */
async function openDirectConversation(contactId: string): Promise<string> {
  const [inbox, archived] = await Promise.all([readFolder('inbox'), readFolder('archived')]);
  for (const item of [...inbox, ...archived]) {
    const record = asRecord(item, 'conversation');
    const participants = readArray(record, 'participantIds', 'conversation');
    if (record['kind'] === 'direct' && participants.includes(contactId)) {
      return readString(record, 'id', 'conversation');
    }
  }
  const created = asRecord(
    readData(
      await apiClient.post(
        '/conversations',
        { participantIds: [contactId] },
        { idempotencyKey: crypto.randomUUID() },
      ),
      'created conversation',
    ),
    'created conversation',
  );
  return readString(created, 'id', 'created conversation');
}

async function updateConversation(id: string, patch: ConversationPatch): Promise<void> {
  // `unreadCount` is server state driven by read receipts; `PATCH` has no
  // field for it, so "Mark as unread" is disabled live.
  const supported = Object.fromEntries(
    Object.entries(patch).filter(([field]) => field !== 'unreadCount'),
  );
  if (Object.keys(supported).length === 0) throw notConnected('Marking a conversation unread');
  await patchConversation(id, supported);
}

async function markConversationRead(id: string): Promise<void> {
  // A read receipt names the message read up to: the thread's newest one.
  const newest = await fetchThread(id, null);
  const latest = newest.messages[newest.messages.length - 1];
  if (latest === undefined) return;
  await apiClient.post(`${conversationPath(id)}/read`, { messageId: latest.id });
}

async function searchMessages(query: string): Promise<readonly MessageSearchHit[]> {
  const page = readPage(
    await apiClient.get('/messages/search', { q: query, page: 1, pageSize: SEARCH_PAGE_SIZE }),
    'message search',
  );
  const counts = new Map<string, number>();
  for (const item of page.items) {
    const conversationId = readString(asRecord(item, 'search hit'), 'conversationId', 'search hit');
    counts.set(conversationId, (counts.get(conversationId) ?? 0) + 1);
  }
  return [...counts].map(([conversationId, matches]) => ({ conversationId, matches }));
}

export const httpMessagingService: MessagingService = {
  capabilities: {
    simulatedReplies: false,
    markUnread: false,
    deleteConversation: false,
    keepsFailedSends: false,
    demoHints: false,
    attachments: true,
  },

  // API §9.9's directory is not served: nobody to address, no names to show.
  fetchContacts: () => Promise.reject(notConnected('Messaging contacts')),

  async fetchConversations(viewerId) {
    const [inbox, archived] = await Promise.all([readFolder('inbox'), readFolder('archived')]);
    return [...inbox, ...archived].map((item) => toConversation(item, viewerId));
  },

  fetchThread,
  searchMessages,

  async fetchMessagingBadge() {
    const data = asRecord(
      readData(await apiClient.get('/notifications/badge-counts'), 'badge counts'),
      'badge counts',
    );
    return { unread: readNumber(data, 'messages', 'badge counts') };
  },

  updateConversation,
  deleteConversation: () => Promise.reject(notConnected('Deleting conversations')),
  sendMessage,
  editMessage,
  markConversationRead,
  openDirectConversation,
  uploadAttachment,
  attachmentDownloadUrl,
  saveDraft,
  // A live transport never asks for a reply; one arrives on the next poll.
  deliverReply: () => Promise.resolve(),
};
