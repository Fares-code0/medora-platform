import {
  patientAiEndpoints,
  type WireAiConversation,
  type WireAiConversationDetail,
} from '@/api/endpoints/patient-ai';

import type { AiConversationSummary, AiMessage, AiService } from './model/types';

/**
 * The HTTP adapter: wire shapes in, domain shapes out.
 *
 * The only judgement made here is the author: the server's `role` is
 * `user`/`assistant` in either case, and anything that is not `user` is
 * rendered as the assistant's — a role this client does not recognise
 * must not be attributed to the patient.
 */
function toSummary(wire: WireAiConversation): AiConversationSummary {
  return {
    id: wire.id,
    mode: wire.mode,
    title: wire.title ?? null,
    createdAt: wire.createdAt,
    updatedAt: wire.updatedAt ?? wire.createdAt,
  };
}

/**
 * Whether the server is still writing this reply: an assistant message
 * with no content, no error, and `complete` (or no) status. `stopped` and
 * `error` are final — an empty one will never fill in — so they are never
 * pending, and nothing waits on them.
 */
export function isPendingReply(message: WireAiConversationDetail['messages'][number]): boolean {
  if (message.role === 'user') return false;
  if (message.content.trim() !== '') return false;
  if (message.error !== undefined && message.error !== null && message.error !== '') return false;
  const status = message.status?.toLowerCase();
  return status === undefined || status === '' || status === 'complete';
}

/** Whether the server recorded this reply as ended early (`stopped`, `error`). */
function isIncompleteReply(message: WireAiConversationDetail['messages'][number]): boolean {
  if (message.role === 'user') return false;
  if (message.error !== undefined && message.error !== null && message.error !== '') return true;
  const status = message.status?.toLowerCase();
  return status === 'stopped' || status === 'error';
}

export const httpAiService: AiService = {
  async createConversation(mode) {
    const { data } = await patientAiEndpoints.createConversation(mode);
    return toSummary(data);
  },

  async listConversations() {
    const { data } = await patientAiEndpoints.listConversations();
    return data.map(toSummary);
  },

  async getConversation(id) {
    const { data } = await patientAiEndpoints.getConversation(id);
    const messages: AiMessage[] = data.messages.map((message) => ({
      id: message.id,
      author: message.role === 'user' ? 'patient' : 'assistant',
      body: message.content,
      at: message.createdAt,
      ...(message.escalated ? { escalated: true } : {}),
      ...(isPendingReply(message) ? { pending: true } : {}),
      ...(isIncompleteReply(message) ? { incomplete: true } : {}),
    }));
    return { ...toSummary(data), messages };
  },

  async deleteConversation(id) {
    await patientAiEndpoints.deleteConversation(id);
  },

  sendMessage(conversationId, content, signal, locale) {
    return patientAiEndpoints.sendMessage(conversationId, content, signal, locale);
  },
};
