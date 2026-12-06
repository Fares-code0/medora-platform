import { afterEach, describe, expect, it } from 'vitest';

import {
  SEED_CONVERSATIONS,
  readStoredConversations,
  writeStoredConversations,
  type ChatMessage,
  type Conversation,
} from '@/features/shared-domain/conversations';

import { MESSAGE_EDIT_WINDOW_MS } from '../model/messaging-service';

import { mockMessagingService } from './mock-messaging-service';

/** The mock enforces the server's edit rules, so the demo cannot promise what live refuses. */

const CV = 'cv-edit';

function message(id: string, authorId: string, ageMs: number): ChatMessage {
  return {
    id,
    authorId,
    kind: 'text',
    body: `body ${id}`,
    sentAt: new Date(Date.now() - ageMs).toISOString(),
    status: 'read',
  };
}

function seedThread(): void {
  const base = SEED_CONVERSATIONS[0] as Conversation;
  writeStoredConversations([
    {
      ...base,
      id: CV,
      messages: [
        message('mine-new', 'me', 60_000),
        message('mine-old', 'me', MESSAGE_EDIT_WINDOW_MS + 60_000),
        message('theirs', 'ct-omar-khalil', 60_000),
      ],
    },
  ]);
}

afterEach(() => {
  writeStoredConversations(SEED_CONVERSATIONS);
});

describe('mockMessagingService.editMessage', () => {
  it('edits your own recent message and marks it edited', async () => {
    seedThread();
    await mockMessagingService.editMessage(CV, 'mine-new', '  fixed  ');
    const edited = readStoredConversations()[0]?.messages.find((m) => m.id === 'mine-new');
    expect(edited?.body).toBe('fixed');
    expect(edited?.editedAt).toBeDefined();
  });

  it('refuses someone else’s message', async () => {
    seedThread();
    await expect(mockMessagingService.editMessage(CV, 'theirs', 'x')).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });

  it('refuses once five minutes have passed since sentAt', async () => {
    seedThread();
    await expect(mockMessagingService.editMessage(CV, 'mine-old', 'x')).rejects.toMatchObject({
      kind: 'conflict',
    });
    const kept = readStoredConversations()[0]?.messages.find((m) => m.id === 'mine-old');
    expect(kept?.body).toBe('body mine-old');
  });

  it('refuses an empty body and one over 16000 characters', async () => {
    seedThread();
    await expect(mockMessagingService.editMessage(CV, 'mine-new', '   ')).rejects.toMatchObject({
      kind: 'validation',
    });
    await expect(
      mockMessagingService.editMessage(CV, 'mine-new', 'a'.repeat(16_001)),
    ).rejects.toMatchObject({ kind: 'validation' });
    await expect(
      mockMessagingService.editMessage(CV, 'mine-new', 'a'.repeat(16_000)),
    ).resolves.toBeUndefined();
  });

  it('answers not_found for an unknown message', async () => {
    seedThread();
    await expect(mockMessagingService.editMessage(CV, 'nope', 'x')).rejects.toMatchObject({
      kind: 'not_found',
    });
  });
});
