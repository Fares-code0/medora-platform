import { apiClient } from '@/api/client';
import {
  asRecord,
  readArray,
  readBoolean,
  readData,
  readEnum,
  readNumber,
  readOptionalString,
  readPage,
  readString,
} from '@/api/http';

/**
 * Communication oversight over HTTP — API §9.11, RM M20.7, ADR-006
 * (`backend/src/modules/messaging/controllers/oversight.controller.ts`).
 *
 * Read-only oversight in three separately-guarded layers, kept apart here:
 *
 * · **metadata** (`communications.viewMetadata`) — `GET /admin/conversations`:
 *   no message body, the patient's MRN masked;
 * · **content** — `GET /admin/conversations/{id}/content`, only with an active
 *   grant (403 `grant_required` otherwise). A grant is asked for with a
 *   justification, a reason and the administrator's password
 *   (`POST …/access-request`), and is issued only when a *different*
 *   administrator approves it (`POST …/access-requests/{id}/approve`); either
 *   may end it (`…/revoke`). Every content read is audited with the grant's
 *   `accessRef`, which the watermark carries;
 * · **safety flags** (`communications.resolveFlags`) — `GET /admin/message-flags`
 *   and `POST …/{flagId}/resolve` with a mandatory note (P4).
 *
 * The server serves no list of pending access requests, so an approver
 * cannot discover one from this client; the requester passes its request id
 * on, and the approver enters it.
 */

export type ConversationKind = 'DIRECT' | 'GROUP' | 'ANNOUNCEMENT' | 'SYSTEM';

export interface OversightConversation {
  readonly id: string;
  readonly kind: ConversationKind;
  readonly topic: string | null;
  /** Masked by the server (`maskMrn`); null for a thread about no patient. */
  readonly patientMrn: string | null;
  readonly participantCount: number;
  readonly messageCount: number;
  readonly readOnly: boolean;
  readonly lastActivityAt: string;
}

export interface OversightPage<T> {
  readonly items: readonly T[];
  readonly page: number;
  readonly pageSize: number;
  readonly totalItems: number;
}

export const JUSTIFICATIONS = ['complaint', 'safety', 'legal', 'audit'] as const;
export type Justification = (typeof JUSTIFICATIONS)[number];

/** `pending` until a second administrator approves; read as served, since the vocabulary is the server's. */
export type GrantStatus = string;

export interface AccessGrant {
  readonly id: string;
  readonly conversationId: string;
  readonly justificationCategory: string;
  readonly status: GrantStatus;
  readonly accessRef: string;
  readonly grantedAt: string | null;
  readonly expiresAt: string | null;
}

export interface ContentMessage {
  readonly id: string;
  readonly authorId: string | null;
  readonly body: string;
  readonly sentAt: string;
  readonly editedAt: string | null;
}

export interface ConversationContent {
  readonly accessRef: string;
  readonly watermark: string;
  readonly expiresAt: string | null;
  readonly messages: readonly ContentMessage[];
}

export const FLAG_STATUSES = ['open', 'under_review', 'resolved'] as const;
export type FlagStatus = (typeof FLAG_STATUSES)[number];

export const FLAG_RESOLUTIONS = ['dismissed', 'warned', 'escalated'] as const;
export type FlagResolution = (typeof FLAG_RESOLUTIONS)[number];

export interface MessageFlag {
  readonly id: string;
  readonly messageId: string;
  readonly category: string;
  readonly source: string;
  /** Stored on the flag by whoever raised it — never a read of the message. */
  readonly excerpt: string;
  readonly status: string;
  readonly resolution: string | null;
  readonly resolutionNote: string | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

const KINDS: readonly ConversationKind[] = ['DIRECT', 'GROUP', 'ANNOUNCEMENT', 'SYSTEM'];

export function toOversightConversation(value: unknown): OversightConversation {
  const what = 'oversight conversation';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    kind: readEnum(record, 'kind', KINDS, what),
    topic: readOptionalString(record, 'topic', what),
    patientMrn: readOptionalString(record, 'patientMrn', what),
    participantCount: readNumber(record, 'participantCount', what),
    messageCount: readNumber(record, 'messageCount', what),
    readOnly: readBoolean(record, 'readOnly', what),
    lastActivityAt: readString(record, 'lastActivityAt', what),
  };
}

export function toAccessGrant(body: unknown): AccessGrant {
  const what = 'access request';
  const record = asRecord(readData(body, what), what);
  return {
    id: readString(record, 'id', what),
    conversationId: readString(record, 'conversationId', what),
    justificationCategory: readString(record, 'justificationCategory', what),
    status: readString(record, 'status', what),
    accessRef: readString(record, 'accessRef', what),
    grantedAt: readOptionalString(record, 'grantedAt', what),
    expiresAt: readOptionalString(record, 'expiresAt', what),
  };
}

export function toConversationContent(body: unknown): ConversationContent {
  const what = 'conversation content';
  const record = asRecord(readData(body, what), what);
  return {
    accessRef: readString(record, 'accessRef', what),
    watermark: readString(record, 'watermark', what),
    expiresAt: readOptionalString(record, 'expiresAt', what),
    messages: readArray(record, 'messages', what).map((value) => {
      const message = asRecord(value, `${what}.messages[]`);
      return {
        id: readString(message, 'id', what),
        authorId: readOptionalString(message, 'authorId', what),
        body: readString(message, 'body', what),
        sentAt: readString(message, 'sentAt', what),
        editedAt: readOptionalString(message, 'editedAt', what),
      };
    }),
  };
}

export function toMessageFlag(value: unknown): MessageFlag {
  const what = 'message flag';
  const record = asRecord(value, what);
  return {
    id: readString(record, 'id', what),
    messageId: readString(record, 'messageId', what),
    category: readString(record, 'category', what),
    source: readString(record, 'source', what),
    excerpt: readString(record, 'excerpt', what),
    status: readString(record, 'status', what),
    resolution: readOptionalString(record, 'resolution', what),
    resolutionNote: readOptionalString(record, 'resolutionNote', what),
    createdAt: readString(record, 'createdAt', what),
    resolvedAt: readOptionalString(record, 'resolvedAt', what),
  };
}

function pageOf<T>(body: unknown, what: string, map: (value: unknown) => T): OversightPage<T> {
  const page = readPage(body, what);
  return {
    items: page.items.map(map),
    page: page.page,
    pageSize: page.pageSize,
    totalItems: page.totalItems,
  };
}

const conversationPath = (id: string) => `/admin/conversations/${encodeURIComponent(id)}`;
const requestPath = (id: string) =>
  `/admin/conversations/access-requests/${encodeURIComponent(id)}`;

export const PAGE_SIZE = 20;

export const oversightService = {
  async listConversations(page: number): Promise<OversightPage<OversightConversation>> {
    return pageOf(
      await apiClient.get('/admin/conversations', { page, pageSize: PAGE_SIZE }),
      'oversight conversations',
      toOversightConversation,
    );
  },

  async requestAccess(
    conversationId: string,
    input: {
      readonly justificationCategory: Justification;
      readonly reason: string;
      readonly password: string;
    },
  ): Promise<AccessGrant> {
    return toAccessGrant(
      await apiClient.post(`${conversationPath(conversationId)}/access-request`, input),
    );
  },

  async approve(requestId: string): Promise<AccessGrant> {
    return toAccessGrant(await apiClient.post(`${requestPath(requestId)}/approve`));
  },

  async revoke(requestId: string): Promise<AccessGrant> {
    return toAccessGrant(await apiClient.post(`${requestPath(requestId)}/revoke`));
  },

  async content(conversationId: string): Promise<ConversationContent> {
    return toConversationContent(
      await apiClient.get(`${conversationPath(conversationId)}/content`),
    );
  },

  async listFlags(status: FlagStatus | 'all', page: number): Promise<OversightPage<MessageFlag>> {
    return pageOf(
      await apiClient.get('/admin/message-flags', {
        page,
        pageSize: PAGE_SIZE,
        ...(status === 'all' ? {} : { status }),
      }),
      'message flags',
      toMessageFlag,
    );
  },

  async resolveFlag(
    flagId: string,
    input: { readonly resolution: FlagResolution; readonly note: string },
  ): Promise<void> {
    // Exactly the two fields the schema takes — nothing the caller carried along.
    await apiClient.post(`/admin/message-flags/${encodeURIComponent(flagId)}/resolve`, {
      resolution: input.resolution,
      note: input.note,
    });
  },
};

export const oversightKeys = {
  all: ['admin', 'communications-oversight'] as const,
  conversations: (page: number) =>
    ['admin', 'communications-oversight', 'conversations', page] as const,
  content: (id: string) => ['admin', 'communications-oversight', 'content', id] as const,
  flags: (status: string, page: number) =>
    ['admin', 'communications-oversight', 'flags', status, page] as const,
};

/** 403 `grant_required`: content needs an approved, unexpired grant. */
export function isGrantRequired(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { readonly kind?: unknown }).kind === 'forbidden' &&
    (error as { readonly code?: unknown }).code === 'grant_required'
  );
}
