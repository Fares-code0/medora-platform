import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { createKeyFactory } from '@/api/query-keys';
import { useAuth } from '@/app/providers';
import type { ChatMessage } from '@/features/shared-domain/conversations';
import { isApiError } from '@/types/api';

import type { ConversationPatch, SendMessageInput, ThreadPage } from '../model/messaging-service';

/**
 * Phase 19 (code splitting): the service is loaded on demand inside each
 * queryFn/mutationFn — the shell imports this file for the unread badge, so
 * a static import would pull mock conversations into the ENTRY chunk. It is
 * the seam (`../service`) that is loaded, never the adapter behind it
 * (`docs/handoff/auth-seam.md` §1, rule 3).
 */
const service = () => import('../service').then((module) => module.messagingService);

/**
 * Messaging data layer — TanStack Query over the messaging seam. The badge
 * query polls (the mock stand-in for a realtime channel) and is ALSO
 * exported through the feature's public API so the shell sidebar/tab-bar
 * unread badge shares this cache entry (`badgeSource: 'messages'`).
 */

export const messagingKeys = createKeyFactory('doctor-messaging');

const CONVERSATIONS_KEY = [...messagingKeys.all, 'conversations'] as const;
const CONTACTS_KEY = [...messagingKeys.all, 'contacts'] as const;
const BADGE_KEY = [...messagingKeys.all, 'badge'] as const;

const THREAD_KEY = [...messagingKeys.all, 'thread'] as const;
const SEARCH_KEY = [...messagingKeys.all, 'search'] as const;

const BADGE_POLL_MS = 30_000;
/*
 * No realtime channel exists yet (#133), so a colleague's reply reaches an
 * open inbox by polling: the list every 30 s, the open thread every 15 s.
 * Every write also invalidates the whole `messagingKeys.all` family.
 */
const LIST_POLL_MS = 30_000;
const THREAD_POLL_MS = 15_000;
/** `GET /messages/search` takes at least two characters (API §9.8). */
export const MIN_SEARCH_LENGTH = 2;

/**
 * The server's "this is not yours to read": 404 for a thread the caller is
 * not in (or that does not exist — the API does not say which), 403 for an
 * account without `messages.send`. Neither changes on a timer, so a refused
 * thread stops polling instead of asking again every 15 s.
 */
export function isMessagingRefusal(error: unknown): boolean {
  return isApiError(error) && (error.kind === 'not_found' || error.kind === 'forbidden');
}

/** The signed-in account, so the transport can tell "me" from a participant. */
function useViewerId(): string | null {
  return useAuth().user?.id ?? null;
}

export function useConversationsQuery() {
  const viewerId = useViewerId();
  return useQuery({
    queryKey: [...CONVERSATIONS_KEY, viewerId],
    queryFn: () => service().then((messaging) => messaging.fetchConversations(viewerId)),
    staleTime: 10_000,
    refetchInterval: (query) => (isMessagingRefusal(query.state.error) ? false : LIST_POLL_MS),
  });
}

/** One thread, newest page first; `fetchNextPage` reads further back. */
export function useThreadQuery(conversationId: string) {
  const viewerId = useViewerId();
  return useInfiniteQuery({
    queryKey: [...THREAD_KEY, conversationId, viewerId],
    queryFn: ({ pageParam }) =>
      service().then((messaging) => messaging.fetchThread(conversationId, viewerId, pageParam)),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: (query) => (isMessagingRefusal(query.state.error) ? false : THREAD_POLL_MS),
  });
}

const NO_MESSAGES: readonly ChatMessage[] = [];

/** The loaded pages as one timeline, oldest first (pages arrive newest first). */
export function threadMessages(pages: readonly ThreadPage[] | undefined): readonly ChatMessage[] {
  if (pages === undefined) return NO_MESSAGES;
  return [...pages].reverse().flatMap((page) => page.messages);
}

/** Message-body search (API §9.8); idle below the server's minimum length. */
export function useMessageSearchQuery(query: string) {
  const trimmed = query.trim();
  return useQuery({
    queryKey: [...SEARCH_KEY, trimmed],
    queryFn: () => service().then((messaging) => messaging.searchMessages(trimmed)),
    enabled: trimmed.length >= MIN_SEARCH_LENGTH,
    staleTime: 10_000,
  });
}

export function useContactsQuery() {
  return useQuery({
    queryKey: CONTACTS_KEY,
    queryFn: () => service().then((messaging) => messaging.fetchContacts()),
    staleTime: Infinity,
  });
}

/** PUBLIC (feature index): unread count for the shell messages badge. */
export function useMessagingBadgeQuery() {
  return useQuery({
    queryKey: BADGE_KEY,
    queryFn: () => service().then((messaging) => messaging.fetchMessagingBadge()),
    refetchInterval: BADGE_POLL_MS,
    refetchOnWindowFocus: true,
    staleTime: 10_000,
  });
}

function useInvalidateMessaging() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: messagingKeys.all });
  };
}

export function useUpdateConversationMutation() {
  const invalidate = useInvalidateMessaging();
  return useMutation({
    mutationFn: (input: { readonly id: string; readonly patch: ConversationPatch }) =>
      service().then((messaging) => messaging.updateConversation(input.id, input.patch)),
    onSettled: invalidate,
  });
}

export function useDeleteConversationMutation() {
  const invalidate = useInvalidateMessaging();
  return useMutation({
    mutationFn: (id: string) => service().then((messaging) => messaging.deleteConversation(id)),
    onSettled: invalidate,
  });
}

export function useSendMessageMutation() {
  const invalidate = useInvalidateMessaging();
  return useMutation({
    mutationFn: (input: SendMessageInput) =>
      service().then((messaging) => messaging.sendMessage(input)),
    onSettled: invalidate,
  });
}

export function useEditMessageMutation() {
  const invalidate = useInvalidateMessaging();
  return useMutation({
    mutationFn: (input: {
      readonly conversationId: string;
      readonly messageId: string;
      readonly body: string;
    }) =>
      service().then((messaging) =>
        messaging.editMessage(input.conversationId, input.messageId, input.body),
      ),
    onSettled: invalidate,
  });
}

export function useDeliverReplyMutation() {
  const invalidate = useInvalidateMessaging();
  return useMutation({
    mutationFn: (conversationId: string) =>
      service().then((messaging) => messaging.deliverReply(conversationId)),
    onSettled: invalidate,
  });
}

export function useMarkConversationReadMutation() {
  const invalidate = useInvalidateMessaging();
  return useMutation({
    mutationFn: (id: string) => service().then((messaging) => messaging.markConversationRead(id)),
    onSettled: invalidate,
  });
}
