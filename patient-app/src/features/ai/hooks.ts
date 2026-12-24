import { useEffect, useState } from 'react';

import { useMutation, useMutationState, useQuery, useQueryClient } from '@tanstack/react-query';

import { createKeyFactory } from '@/api/query-keys';

import type { AiConversationMode, AiConversationSummary } from './model/types';
import { aiService } from './service';

/**
 * The assistant's query surface.
 *
 * `ai-conversations` is a PHI domain (`PHI_QUERY_DOMAINS`): what a patient
 * asks an assistant about their own body or their own appointments is
 * health information, so `clearPhiCache` sweeps it on logout, session
 * loss and a background timeout. It is also never written to disk by this
 * client — the transcript lives on the server (K-07) and in this cache.
 */
export const aiKeys = createKeyFactory('ai-conversations');

/** When a conversation was last used, as a sortable number (0 when unreadable). */
function lastUsed(conversation: AiConversationSummary): number {
  const at = Date.parse(conversation.updatedAt);
  if (!Number.isNaN(at)) return at;
  const created = Date.parse(conversation.createdAt);
  return Number.isNaN(created) ? 0 : created;
}

/**
 * Most recently used first (`updatedAt`, falling back to `createdAt`).
 * The server's order is not relied on, and both modes share one list.
 */
export function mostRecentFirst(
  conversations: readonly AiConversationSummary[],
): readonly AiConversationSummary[] {
  return [...conversations].sort((a, b) => lastUsed(b) - lastUsed(a));
}

/** All of the caller's conversations, general and personal, most recently used first. */
export function useAiConversations() {
  return useQuery({
    queryKey: aiKeys.list({}),
    queryFn: async () => mostRecentFirst(await aiService.listConversations()),
  });
}

/**
 * Which conversation opening Medora AI should resume: the one used most
 * recently, of either mode — or none, and then an empty general chat opens.
 *
 * It answers once, when the list has been read (or has failed — a 503 or
 * an unlinked account is met where a message is sent, not here), and then
 * keeps that answer: a later refetch of the list, such as the one a first
 * message triggers, must not move a patient who is mid-conversation.
 * `retry: false` because this blocks the first paint of the chat; a failed
 * look-up opens an empty chat rather than making the patient wait.
 */
export function useResumeConversation(enabled: boolean): {
  readonly ready: boolean;
  readonly conversationId: string | undefined;
  /** The resumed conversation's mode, known from the list before its detail loads. */
  readonly mode: AiConversationMode | undefined;
} {
  const query = useQuery({
    queryKey: aiKeys.list({}),
    queryFn: async () => mostRecentFirst(await aiService.listConversations()),
    enabled,
    retry: false,
    refetchOnMount: 'always',
  });
  const [resolved, setResolved] = useState<{
    readonly id: string | undefined;
    readonly mode: AiConversationMode | undefined;
  } | null>(null);
  const settled = enabled && query.status !== 'pending' && !query.isFetching;
  const newest = query.data?.[0]?.id;
  const newestMode = query.data?.[0]?.mode;

  useEffect(() => {
    if (!enabled) {
      // The answer belongs to one request to open the assistant. A later
      // request (another tab's button, after a chat was used) asks again.
      setResolved(null);
      return;
    }
    if (settled) setResolved((current) => current ?? { id: newest, mode: newestMode });
  }, [enabled, settled, newest, newestMode]);

  if (!enabled) return { ready: true, conversationId: undefined, mode: undefined };
  return { ready: resolved !== null, conversationId: resolved?.id, mode: resolved?.mode };
}

export function useAiConversation(id: string | undefined) {
  return useQuery({
    queryKey: aiKeys.detail(id ?? ''),
    queryFn: () => aiService.getConversation(id ?? ''),
    enabled: id !== undefined,
  });
}

const deleteKey = [...aiKeys.all, 'delete'] as const;

export function useDeleteAiConversation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: deleteKey,
    mutationFn: (id: string) => aiService.deleteConversation(id),
    onSuccess: (_result, id) => {
      // The transcript goes with the conversation, not only its row.
      queryClient.removeQueries({ queryKey: aiKeys.detail(id) });
      return queryClient.invalidateQueries({ queryKey: aiKeys.lists() });
    },
  });
}

/**
 * Whether this conversation was deleted here. History opens over the chat,
 * so the chat underneath can be showing the very thread that was deleted.
 */
export function useWasDeleted(id: string | undefined): boolean {
  const deleted = useMutationState({
    filters: { mutationKey: deleteKey, status: 'success' },
    select: (mutation) => mutation.state.variables,
  });
  return id !== undefined && deleted.includes(id);
}
