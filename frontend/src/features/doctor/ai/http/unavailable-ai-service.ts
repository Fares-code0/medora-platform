import { isDemoAiMockAllowed } from '@/configs/demo-isolation';

import { AI_UNAVAILABLE, type AiService } from '../model/ai-service';

/**
 * The assistant in a build with no assistant (D-09) — what `selectService`
 * answers where the mock is not allowed. Every call fails with the typed
 * `AI_UNAVAILABLE` error: no fabricated text, no silent fallback to the mock.
 * It is replaced by a real HTTP adapter once D8 / WEB-9 are decided.
 */
export class AiUnavailableError extends Error {
  readonly code = AI_UNAVAILABLE;
  constructor() {
    super(AI_UNAVAILABLE);
    this.name = 'AiUnavailableError';
  }
}

export function isAiUnavailable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { readonly code?: unknown }).code === AI_UNAVAILABLE
  );
}

const unavailable = (): never => {
  throw new AiUnavailableError();
};
const unavailableAsync = (): Promise<never> => Promise.reject(new AiUnavailableError());

export const unavailableAiService: AiService = {
  listConversations: unavailableAsync,
  createConversation: unavailable,
  updateConversation: unavailableAsync,
  deleteConversation: unavailableAsync,
  generateReply: unavailableAsync,
};

/**
 * M1: the mock answers only in the designated demo. `selectService` already
 * keeps it out of a production build; this makes the same true of a build where
 * mocks are on but the demo is not fully stated (e.g. `VITE_APP_ENV` missing):
 * each call is checked when made and falls to the unavailable error — never to
 * the mock.
 */
export function onlyInDemo(mock: AiService): AiService {
  return {
    listConversations: (...a) =>
      isDemoAiMockAllowed() ? mock.listConversations(...a) : unavailableAsync(),
    createConversation: (...a) =>
      isDemoAiMockAllowed() ? mock.createConversation(...a) : unavailable(),
    updateConversation: (...a) =>
      isDemoAiMockAllowed() ? mock.updateConversation(...a) : unavailableAsync(),
    deleteConversation: (...a) =>
      isDemoAiMockAllowed() ? mock.deleteConversation(...a) : unavailableAsync(),
    generateReply: (...a) =>
      isDemoAiMockAllowed() ? mock.generateReply(...a) : unavailableAsync(),
  };
}
