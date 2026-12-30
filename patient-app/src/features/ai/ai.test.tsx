import { useState, type ComponentProps } from 'react';

import fs from 'node:fs';
import path from 'node:path';

import { act, fireEvent, screen, waitFor } from '@testing-library/react-native';
import { Linking } from 'react-native';

import { abortAllAiTurns } from '@/api/ai-turns';
import { apiClient } from '@/api/client';
import { patientAiEndpoints } from '@/api/endpoints/patient-ai';
import { clearPhiCache } from '@/api/query-client';
import { env } from '@/configs/env';
import { clearAllDrafts, getDraft } from '@/drafts/draft-store';
import * as consent from '@/features/auth/consent';
import { patientLinkService } from '@/features/patient-link/service';
import { ar, en } from '@/i18n/messages';
import { renderWithProviders } from '@/test/render';

import { mostRecentFirst } from './hooks';
import { httpAiService } from './http-ai-service';
import type { AiConversation, AiConversationSummary, AiTurnEvent } from './model/types';
import { AiChatScreen } from './screens/AiChatScreen';
import { AiConversationsScreen } from './screens/AiConversationsScreen';
import { aiService } from './service';

const mockNavigate = jest.fn();
const mockPopTo = jest.fn();
let applyParams: (next: object) => void = () => undefined;
const mockSetParams = jest.fn((next: object) => applyParams(next));
jest.mock('@react-navigation/native', () => ({
  ...jest.requireActual('@react-navigation/native'),
  useNavigation: () => ({
    navigate: mockNavigate,
    popTo: mockPopTo,
    setParams: mockSetParams,
  }),
}));

type ChatParams =
  { conversationId?: string; mode?: string; fresh?: boolean; nonce?: number } | undefined;

/**
 * The chat with a route whose params the screen itself can change
 * (`setParams`, as New chat and the personal opt-in do) — without a
 * navigator. `history-navigation.test.tsx` holds the real-navigator cases.
 */
function Harness({ initial }: { readonly initial: ChatParams }) {
  const [params, setParams] = useState<ChatParams>(initial);
  applyParams = (next) => setParams((current) => ({ ...current, ...next }));
  return (
    <AiChatScreen {...({ route: { params } } as unknown as ComponentProps<typeof AiChatScreen>)} />
  );
}

/** An empty chat; nothing is resumed. */
const FRESH: ChatParams = { fresh: true, nonce: 1 };
const chat = (params: ChatParams = FRESH) => <Harness initial={params} />;

const unavailable503 = () =>
  Object.assign(new Error('x'), {
    kind: 'server',
    status: 503,
    code: 'service_unavailable',
    ref: 'r',
  });

const notLinked409 = () =>
  Object.assign(new Error('x'), { kind: 'conflict', code: 'patient_not_linked', detail: '' });

async function* stream(events: AiTurnEvent[]): AsyncGenerator<AiTurnEvent> {
  for (const e of events) yield e;
}
const done = (escalated = false): AiTurnEvent => ({
  type: 'done',
  messageId: 'm1',
  status: 'COMPLETE',
  error: null,
  escalated,
});

const NOW = '2026-11-01T00:00:00Z';
const summary = (
  id: string,
  mode: 'general' | 'personal' = 'general',
  over: Partial<AiConversationSummary> = {},
): AiConversationSummary => ({
  id,
  mode,
  title: null,
  createdAt: NOW,
  updatedAt: NOW,
  ...over,
});
const detail = (
  id: string,
  mode: 'general' | 'personal',
  messages: AiConversation['messages'],
  over: Partial<AiConversationSummary> = {},
): AiConversation => ({ ...summary(id, mode, over), messages });
const asked = (id: string, body: string) =>
  ({ id: `${id}-q`, author: 'patient', body, at: NOW }) as const;

const linkedTo = (id: string) => ({ linked: true, patient: { id, fullName: 'Rana' } });

const typeAndSend = (text: string) => {
  fireEvent.changeText(screen.getByTestId('ai-composer-input'), text);
  fireEvent.press(screen.getByTestId('ai-composer-send'));
};

afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  mockNavigate.mockClear();
  mockPopTo.mockClear();
  mockSetParams.mockClear();
  applyParams = () => undefined;
});

describe('one assistant: Medora AI', () => {
  it('has no chooser screen, no mode cards and no AiHome route', () => {
    expect(fs.existsSync(path.join(__dirname, 'screens', 'AiHomeScreen.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(__dirname, 'components', 'AiModeCard.tsx'))).toBe(false);
    const routes = fs.readFileSync(
      path.join(__dirname, '..', '..', 'navigation', 'routes.ts'),
      'utf8',
    );
    expect(routes).not.toMatch(/\bAiHome\b/);
  });

  it('names the assistant "Medora AI" in the chat header, in English and Arabic', () => {
    // The chat draws no heading of its own; its stack header carries the name.
    const tabs = fs.readFileSync(
      path.join(__dirname, '..', '..', 'navigation', 'AppTabs.tsx'),
      'utf8',
    );
    expect(tabs).toMatch(
      /name="AiChat"\s+component=\{AiChatScreen\}\s+options=\{\{ title: t\('nav\.title\.assistant'\) \}\}/,
    );
    expect(en['nav.title.assistant']).toBe('Medora AI');
    expect(ar['nav.title.assistant']).toBe('مساعد ميدورا الذكي');
  });

  it('keeps the old two-assistant vocabulary out of both catalogues', () => {
    const legacyEn =
      /health assistant|care assistant|two assistants|two separate|separate assistants|choose the one|medora assistant/i;
    const legacyAr = /المساعد الصحي|مساعد رعايتي|مساعدان|المساعدَين|منفصلان|مساعد ميدورا(?! الذكي)/;
    const stale = (catalogue: Record<string, string>, pattern: RegExp) =>
      Object.entries(catalogue)
        .filter(([, value]) => pattern.test(value))
        .map(([key]) => key);
    expect(stale(en, legacyEn)).toEqual([]);
    expect(stale(ar, legacyAr)).toEqual([]);
    for (const key of Object.keys(en)) {
      expect(key).not.toMatch(
        /^ai\.mode\.|^ai\.home\.subtitle$|^ai\.home\.safety$|^nav\.title\.assistant(General|Personal)$|^ai\.chat\.title\./,
      );
    }
  });

  it('has every new string in both languages, and the Arabic is Arabic', () => {
    const keys = Object.keys(en).filter(
      (key) =>
        key.startsWith('ai.personal.') ||
        key.startsWith('ai.conversations.personal') ||
        ['ai.chat.new', 'ai.chat.history', 'ai.conversations.title'].some((own) =>
          key.startsWith(own),
        ),
    );
    expect(keys.length).toBeGreaterThanOrEqual(12);
    expect(Object.keys(ar).sort()).toEqual(Object.keys(en).sort());
    for (const key of keys) {
      expect((ar as Record<string, string>)[key]).toMatch(/[؀-ۿ]/);
    }
  });
});

describe('opening Medora AI resumes the most recently used conversation', () => {
  it('picks the newest updatedAt of either mode, not the newest createdAt', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([
      summary('older-general', 'general', {
        createdAt: '2026-11-01T00:00:00Z',
        updatedAt: '2026-11-01T00:00:00Z',
      }),
      summary('p-active', 'personal', {
        createdAt: '2026-10-01T00:00:00Z',
        updatedAt: '2026-11-05T00:00:00Z',
      }),
      summary('newest-created', 'general', {
        createdAt: '2026-11-03T00:00:00Z',
        updatedAt: '2026-11-03T00:00:00Z',
      }),
    ]);
    const get = jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('p-active', 'personal', [asked('p', 'Question P')]));
    renderWithProviders(chat({}));
    expect(await screen.findByText('Question P')).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(1);
    expect(get).toHaveBeenCalledWith('p-active');
    // A resumed personal conversation says so.
    expect(screen.getByTestId('ai-personal-indicator')).toBeTruthy();
  });

  it('falls back to createdAt when a conversation has no usable updatedAt', () => {
    const rows = mostRecentFirst([
      summary('a', 'general', { createdAt: '2026-11-01T00:00:00Z', updatedAt: 'not a date' }),
      summary('b', 'general', { createdAt: '2026-11-02T00:00:00Z', updatedAt: 'not a date' }),
    ]);
    expect(rows.map((r) => r.id)).toEqual(['b', 'a']);
  });

  it('fills a missing updatedAt from createdAt when it reads the list', async () => {
    jest.spyOn(apiClient, 'get').mockResolvedValue({
      data: [
        { id: 'x', mode: 'general', createdAt: '2026-11-02T00:00:00Z', title: null },
        { id: 'y', mode: 'personal', createdAt: '2026-11-03T00:00:00Z', title: null },
      ],
    });
    const rows = await httpAiService.listConversations();
    expect(rows.map((r) => [r.id, r.updatedAt])).toEqual([
      ['x', '2026-11-02T00:00:00Z'],
      ['y', '2026-11-03T00:00:00Z'],
    ]);
  });

  it('opens an empty general chat when there is none, and creates nothing', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    const create = jest.spyOn(aiService, 'createConversation');
    renderWithProviders(chat({}));
    expect(await screen.findByTestId('ai-chat-empty')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(screen.getByTestId('ai-personal-optin')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });

  it('opens an empty chat, not a skeleton, when the list is refused (503)', async () => {
    jest.spyOn(aiService, 'listConversations').mockRejectedValue(unavailable503());
    renderWithProviders(chat({}));
    expect(await screen.findByTestId('ai-chat-empty')).toBeTruthy();
    expect(screen.queryByTestId('ai-chat-resolving')).toBeNull();
  });

  it('sends into the resumed conversation without creating another', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([summary('g1', 'general', { title: 'About sleep' })]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('g1', 'general', [asked('g', 'Earlier question')]));
    const create = jest.spyOn(aiService, 'createConversation');
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'More.' }, done()]));
    renderWithProviders(chat({}));
    expect(await screen.findByText('Earlier question')).toBeTruthy();
    typeAndSend('And now?');
    await waitFor(() => expect(screen.getByText('More.')).toBeTruthy());
    expect(create).not.toHaveBeenCalled();
    expect(send.mock.calls[0]?.[0]).toBe('g1');
  });
});

describe('New chat always starts a general conversation', () => {
  it('leaves a resumed personal conversation behind and creates general', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([summary('p1', 'personal')]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('p1', 'personal', [asked('p', 'Earlier personal question')]));
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockResolvedValue(summary('g2', 'general'));
    jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'Hi.' }, done()]));
    renderWithProviders(chat({}));
    expect(await screen.findByText('Earlier personal question')).toBeTruthy();
    expect(screen.getByTestId('ai-personal-indicator')).toBeTruthy();

    fireEvent.press(screen.getByTestId('ai-new-chat'));

    expect(await screen.findByTestId('ai-chat-empty')).toBeTruthy();
    expect(screen.queryByText('Earlier personal question')).toBeNull();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(mockSetParams).toHaveBeenCalledWith(
      expect.objectContaining({ fresh: true, mode: undefined, nonce: expect.any(Number) }),
    );
    typeAndSend('Hello');
    await waitFor(() => expect(screen.getByText('Hi.')).toBeTruthy());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('general');
  });

  it('is in the header of every chat, with a label and a hint', () => {
    renderWithProviders(chat());
    const button = screen.getByTestId('ai-new-chat');
    expect(button.props.accessibilityLabel).toBe('New chat');
    expect(button.props.accessibilityHint).toMatch(/general chat/);
    expect(screen.getByTestId('ai-history').props.accessibilityLabel).toBe('History');
  });
});

describe('personal data is an explicit opt-in', () => {
  it('shows what is shared, creates nothing until confirmed, then creates a PERSONAL chat', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockResolvedValue(summary('p1', 'personal'));
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'Your visit is Monday.' }, done()]));
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'When is my visit?');
    fireEvent.press(screen.getByTestId('ai-personal-optin'));

    // The confirmation says what will be shared, and for which conversation.
    expect(await screen.findByTestId('ai-personal-confirm-confirm')).toBeTruthy();
    expect(screen.getByText('Share your appointments, tests and insurance?')).toBeTruthy();
    expect(
      screen.getByText(
        /your appointments \(dates, doctors, departments, hospitals\), your tests \(test names, hospitals and progress, not results\) and your insurance on file \(provider, plan, validity\)/,
      ),
    ).toBeTruthy();
    expect(screen.getByText(/does not see your test results or your medical record/)).toBeTruthy();
    expect(screen.getByText(/This applies to that chat only/)).toBeTruthy();
    expect(screen.queryByText(/provider.*(OpenAI|Anthropic|external)/i)).toBeNull();
    expect(create).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId('ai-personal-confirm-confirm'));

    // The personal chat is on screen with its indicator, the typed draft kept,
    // and (as today) the conversation is created on the first message.
    expect(await screen.findByTestId('ai-personal-indicator')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('When is my visit?');
    expect(create).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    await waitFor(() => expect(screen.getByText('Your visit is Monday.')).toBeTruthy());
    expect(create).toHaveBeenCalledTimes(1);
    expect(create).toHaveBeenCalledWith('personal');
    expect(send.mock.calls[0]?.[0]).toBe('p1');
    // And the chat stays personal after the conversation exists.
    expect(screen.getByTestId('ai-personal-indicator')).toBeTruthy();
  });

  it('creates nothing when the patient declines, and the chat stays general', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockResolvedValue(summary('g1', 'general'));
    jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'Fine.' }, done()]));
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    fireEvent.press(await screen.findByTestId('ai-personal-confirm-cancel'));

    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(screen.getByTestId('ai-personal-optin')).toBeTruthy();
    typeAndSend('Hello');
    await waitFor(() => expect(screen.getByText('Fine.')).toBeTruthy());
    expect(create).toHaveBeenCalledWith('general');
  });

  it('on an account that is not linked shows the link guidance and sends no create', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue({ linked: false, patient: null });
    const create = jest.spyOn(aiService, 'createConversation');
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    fireEvent.press(screen.getByTestId('ai-personal-optin'));

    expect(await screen.findByTestId('not-linked-notice')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-confirm-confirm')).toBeNull();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    fireEvent.press(screen.getByTestId('not-linked-action'));
    expect(mockNavigate).toHaveBeenCalledWith('Tabs', {
      screen: 'ProfileTab',
      params: { screen: 'LinkRecord', initial: false },
    });
    expect(create).not.toHaveBeenCalled();
  });

  it('meets a server 409 patient_not_linked with the same guidance, and New chat recovers', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockRejectedValueOnce(notLinked409());
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    fireEvent.press(await screen.findByTestId('ai-personal-confirm-confirm'));
    await screen.findByTestId('ai-personal-indicator');
    typeAndSend('When is my visit?');

    fireEvent.press(await screen.findByTestId('not-linked-action'));
    expect(mockNavigate).toHaveBeenCalledWith('Tabs', {
      screen: 'ProfileTab',
      params: { screen: 'LinkRecord', initial: false },
    });
    expect(create).toHaveBeenCalledWith('personal');

    fireEvent.press(screen.getByTestId('ai-new-chat'));
    await waitFor(() => expect(screen.queryByTestId('not-linked-notice')).toBeNull());
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
  });

  it('cannot turn a general conversation personal: the control starts a NEW chat', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([summary('g1', 'general')]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('g1', 'general', [asked('g', 'A general question')]));
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockResolvedValue(summary('p9', 'personal'));
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'Ok.' }, done()]));
    const view = renderWithProviders(chat({}));
    expect(await screen.findByText('A general question')).toBeTruthy();
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    fireEvent.press(await screen.findByTestId('ai-personal-confirm-confirm'));

    // The general thread is left behind, untouched; the new chat is empty.
    expect(await screen.findByTestId('ai-chat-empty')).toBeTruthy();
    expect(screen.queryByText('A general question')).toBeNull();
    typeAndSend('When is my visit?');
    await waitFor(() => expect(screen.getByText('Ok.')).toBeTruthy());
    expect(create).toHaveBeenCalledWith('personal');
    expect(send.mock.calls[0]?.[0]).toBe('p9');
  });

  it('is a labelled button with a hint, and the indicator is plain text, not a dimmed button', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    const control = screen.getByTestId('ai-personal-optin');
    expect(control.props.accessibilityRole).toBe('button');
    expect(control.props.accessibilityLabel).toBe('Use my appointments, tests & insurance');
    expect(control.props.accessibilityHint).toMatch(/confirm/);
    expect(control.props.accessibilityState).toEqual({
      disabled: false,
      busy: false,
      selected: undefined,
    });

    fireEvent.press(control);
    fireEvent.press(await screen.findByTestId('ai-personal-confirm-confirm'));
    // No banner is drawn for a personal chat; the opt-in is gone.
    await screen.findByTestId('ai-personal-indicator');
    expect(screen.queryByText('This chat uses your appointments, tests & insurance')).toBeNull();
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
  });

  it('reads in Arabic', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const view = renderWithProviders(chat(), { locale: 'ar' });
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    expect(screen.getByLabelText('استخدم مواعيدي وفحوصاتي وتأميني')).toBeTruthy();
    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    expect(await screen.findByText('هل تريد مشاركة مواعيدك وفحوصاتك وتأمينك؟')).toBeTruthy();
    fireEvent.press(screen.getByTestId('ai-personal-confirm-confirm'));
    await screen.findByTestId('ai-personal-indicator');
    expect(screen.queryByText('تستخدم هذه المحادثة مواعيدك وفحوصاتك وتأمينك')).toBeNull();
  });
});

describe('what the client sends', () => {
  const SSE =
    'event: delta\ndata: {"text":"ok"}\n\nevent: done\ndata: {"messageId":"m","status":"COMPLETE","error":null,"escalated":false}\n\n';

  function viaHttp() {
    let n = 0;
    const post = jest.spyOn(apiClient, 'post').mockImplementation(((
      _path: string,
      body: { mode: string },
    ) => {
      n += 1;
      return Promise.resolve({
        data: { id: `c${String(n)}`, mode: body.mode, createdAt: NOW, title: null },
      });
    }) as never);
    const open = jest
      .spyOn(apiClient, 'openStream')
      .mockImplementation(() =>
        Promise.resolve({ body: null, text: () => Promise.resolve(SSE) } as unknown as Response),
      );
    jest
      .spyOn(aiService, 'createConversation')
      .mockImplementation(httpAiService.createConversation);
    jest.spyOn(aiService, 'sendMessage').mockImplementation(httpAiService.sendMessage);
    return { post, open };
  }

  it('sends only general or personal on every POST, and never personal data of its own', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const { post, open } = viaHttp();
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    // A general chat (the default); the text even mentions appointments…
    typeAndSend('When is my appointment and what does my insurance cover?');
    await waitFor(() => expect(screen.getByText('ok')).toBeTruthy());
    // …then New chat, then the explicit opt-in.
    fireEvent.press(screen.getByTestId('ai-new-chat'));
    await screen.findByTestId('ai-chat-empty');
    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    fireEvent.press(await screen.findByTestId('ai-personal-confirm-confirm'));
    await screen.findByTestId('ai-personal-indicator');
    typeAndSend('Second question');
    await waitFor(() => expect(post).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(open).toHaveBeenCalledTimes(2));

    const bodies = post.mock.calls.map(([target, body]) => ({ target, body }));
    for (const { target, body } of bodies) {
      expect(target).toBe('me/ai/conversations');
      expect(Object.keys(body as object)).toEqual(['mode']);
      expect(['general', 'personal']).toContain((body as { mode: string }).mode);
    }
    expect(bodies.map(({ body }) => (body as { mode: string }).mode)).toEqual([
      'general',
      'personal',
    ]);
    for (const [, body] of open.mock.calls) {
      expect(Object.keys(body as object).sort()).toEqual(['content', 'locale']);
    }
  });

  it('never sends a mode this client does not know', async () => {
    const post = jest.spyOn(apiClient, 'post').mockResolvedValue({
      data: { id: 'c1', mode: 'general', createdAt: NOW, title: null },
    });
    await patientAiEndpoints.createConversation('unified' as never);
    await patientAiEndpoints.createConversation('personal');
    await patientAiEndpoints.createConversation('general');
    expect(post.mock.calls.map(([, body]) => body)).toEqual([
      { mode: 'general' },
      { mode: 'personal' },
      { mode: 'general' },
    ]);
  });

  it('keeps a general chat general: no personal create, whatever the text says', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([summary('g1', 'general', { title: 'About sleep' })]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('g1', 'general', [asked('g', 'Earlier')]));
    const create = jest.spyOn(aiService, 'createConversation');
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'ok' }, done()]));
    renderWithProviders(chat({}));
    expect(await screen.findByText('Earlier')).toBeTruthy();
    typeAndSend('When is my next appointment? What about my tests and my insurance?');
    await waitFor(() => expect(screen.getByText('ok')).toBeTruthy());
    expect(create).not.toHaveBeenCalled();
    expect(send).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
  });
});

describe('an unknown mode from the server', () => {
  it('is tolerated: listed neutrally, without crashing', async () => {
    jest.spyOn(apiClient, 'get').mockResolvedValue({
      data: [
        { id: 'u1', mode: 'unified', createdAt: NOW, updatedAt: NOW, title: 'Mystery thread' },
        { id: 'p1', mode: 'personal', createdAt: NOW, updatedAt: NOW, title: 'Visit thread' },
      ],
    });
    jest.spyOn(aiService, 'listConversations').mockImplementation(httpAiService.listConversations);
    renderWithProviders(<AiConversationsScreen />);
    expect(await screen.findByText('Mystery thread')).toBeTruthy();
    expect(screen.getByText('Visit thread')).toBeTruthy();
    // Only the real personal one carries the label.
    expect(screen.getAllByText('Uses your appointments, tests & insurance')).toHaveLength(1);
  });

  it('is opened as unknown: neutral, no opt-in, no indicator, never sent back', async () => {
    jest.spyOn(apiClient, 'get').mockResolvedValue({
      data: {
        id: 'u1',
        mode: 'something-new',
        createdAt: NOW,
        title: null,
        messages: [{ id: 'm1', role: 'user', content: 'Hello', createdAt: NOW }],
      },
    });
    jest.spyOn(aiService, 'getConversation').mockImplementation(httpAiService.getConversation);
    renderWithProviders(chat({ conversationId: 'u1' }));
    expect(await screen.findByText('Hello')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
  });
});

describe('a reply that is still being written', () => {
  const wire = (messages: object[]) => ({
    data: { id: 'c1', mode: 'general', createdAt: NOW, title: null, messages },
  });
  const user = { id: 'm0', role: 'user', content: 'Q', createdAt: NOW };
  const reply = (id: string, over: object) => ({
    id,
    role: 'assistant',
    content: '',
    createdAt: NOW,
    ...over,
  });

  it('is pending only when assistant, empty, error-free, and complete or without a status', async () => {
    jest
      .spyOn(apiClient, 'get')
      .mockResolvedValue(
        wire([
          user,
          reply('a1', { status: 'complete' }),
          reply('a2', {}),
          reply('a3', { status: 'stopped' }),
          reply('a4', { status: 'error' }),
          reply('a5', { status: 'complete', error: 'boom' }),
          reply('a6', { status: 'complete', content: 'Done.' }),
          { ...reply('a7', { status: 'complete' }), role: 'ASSISTANT' },
        ]),
      );
    const conversation = await httpAiService.getConversation('c1');
    const pending = Object.fromEntries(
      conversation.messages.map((m) => [m.id, m.pending === true]),
    );
    expect(pending).toEqual({
      m0: false,
      a1: true,
      a2: true,
      a3: false,
      a4: false,
      a5: false,
      a6: false,
      a7: true,
    });
  });

  it('shows the typing indicator, and re-reads until it is written', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    let calls = 0;
    jest.spyOn(aiService, 'getConversation').mockImplementation(() => {
      calls += 1;
      return Promise.resolve(
        calls < 3
          ? detail('c1', 'general', [
              asked('c1', 'Q'),
              { id: 'a', author: 'assistant', body: '', at: NOW, pending: true },
            ])
          : detail('c1', 'general', [
              asked('c1', 'Q'),
              { id: 'a', author: 'assistant', body: 'The answer.', at: NOW },
            ]),
      );
    });
    renderWithProviders(chat({ conversationId: 'c1' }));
    await screen.findByTestId('ai-typing');
    expect(screen.queryByTestId('ai-chat-empty')).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    await act(async () => {
      jest.advanceTimersByTime(2000);
    });
    expect(await screen.findByText('The answer.')).toBeTruthy();
    expect(screen.queryByTestId('ai-typing')).toBeNull();
  });

  it('does not wait on a stopped empty reply, and draws no empty bubble for it', async () => {
    jest.useFakeTimers({ advanceTimers: true });
    jest
      .spyOn(apiClient, 'get')
      .mockResolvedValue(wire([user, reply('a3', { status: 'stopped' })]));
    const get = jest
      .spyOn(aiService, 'getConversation')
      .mockImplementation(httpAiService.getConversation);
    renderWithProviders(chat({ conversationId: 'c1' }));
    expect(await screen.findByText('Q')).toBeTruthy();
    expect(screen.queryByTestId('ai-typing')).toBeNull();
    expect(screen.queryByText(/Medora AI said/)).toBeNull();
    await act(async () => {
      jest.advanceTimersByTime(20_000);
    });
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('ai-typing')).toBeNull();
    expect(screen.getByTestId('ai-composer-send')).toBeTruthy();
  });
});

describe('History', () => {
  it('lists general and personal conversations in one list, personal ones labelled', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockResolvedValue([
        summary('g1', 'general', { title: 'About sleep', updatedAt: '2026-11-02T00:00:00Z' }),
        summary('p1', 'personal', { title: 'My next visit', updatedAt: '2026-11-04T00:00:00Z' }),
      ]);
    renderWithProviders(<AiConversationsScreen />);
    await waitFor(() => expect(screen.getByText('My next visit')).toBeTruthy());
    expect(screen.getByText('About sleep')).toBeTruthy();
    expect(screen.getAllByText('Uses your appointments, tests & insurance')).toHaveLength(1);
    expect(screen.getByTestId('ai-conversation-p1').props.accessibilityLabel).toMatch(
      /My next visit.*Uses your appointments, tests and insurance/,
    );
    expect(screen.getByTestId('ai-conversation-g1').props.accessibilityLabel).toBe('About sleep');
    // Most recently used first.
    const ids = screen
      .getAllByTestId(/^ai-conversation-(g1|p1)$/)
      .map((node) => node.props.testID as string);
    expect(ids).toEqual(['ai-conversation-p1', 'ai-conversation-g1']);
    // No assistant is named as a separate identity.
    expect(screen.queryByText(/care assistant|health assistant/i)).toBeNull();
  });

  it('re-aims the chat: a row and "New conversation" both popTo AiChat', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([summary('g1', 'general')]);
    renderWithProviders(<AiConversationsScreen />);
    fireEvent.press(await screen.findByTestId('ai-conversation-g1'));
    expect(mockPopTo).toHaveBeenLastCalledWith('AiChat', {
      conversationId: 'g1',
      mode: 'general',
    });
    fireEvent.press(screen.getByTestId('ai-new-conversation'));
    expect(mockPopTo).toHaveBeenLastCalledWith('AiChat', {
      fresh: true,
      nonce: expect.any(Number),
    });
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('leaving the chat does not stop a reply; signing out does', () => {
  function holdReply() {
    const seen: { signal?: AbortSignal; release: () => void } = { release: () => undefined };
    const gate = new Promise<void>((resolve) => {
      seen.release = resolve;
    });
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* (_id, _c, signal) {
      if (signal !== undefined) seen.signal = signal;
      await gate;
      yield { type: 'delta', text: 'late' } as const;
      yield done();
    });
    return seen;
  }

  it('does not abort the request on unmount', async () => {
    const seen = holdReply();
    const view = renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(seen.signal).toBeDefined());
    view.unmount();
    expect(seen.signal?.aborted).toBe(false);
    // The reply finishes in the background without touching the gone screen.
    await act(async () => {
      seen.release();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(seen.signal?.aborted).toBe(false);
  });

  it('is aborted by the sign-out sweep (clearPhiCache)', async () => {
    const seen = holdReply();
    const view = renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(seen.signal).toBeDefined());
    view.unmount();
    expect(seen.signal?.aborted).toBe(false);
    clearPhiCache(view.queryClient);
    expect(seen.signal?.aborted).toBe(true);
    seen.release();
  });

  it('is aborted by abortAllAiTurns while the screen is still mounted too', async () => {
    const seen = holdReply();
    renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(seen.signal).toBeDefined());
    abortAllAiTurns();
    expect(seen.signal?.aborted).toBe(true);
    seen.release();
  });

  it('gives the composer back when a sweep ends the turn while the screen is up', async () => {
    const seen = holdReply();
    renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(seen.signal).toBeDefined());
    expect(screen.getByTestId('ai-typing')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(false);

    await act(async () => {
      abortAllAiTurns();
    });

    await waitFor(() => expect(screen.queryByTestId('ai-typing')).toBeNull());
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(true);
    // The patient's words are not lost: no stranded bubble without a reply,
    // and the text is back in the composer to send again.
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('one');
    seen.release();
  });

  it('keeps no text at all when the real sign-out sweep (abort and drafts) ends the turn', async () => {
    const seen = holdReply();
    const view = renderWithProviders(chat());
    typeAndSend('private words');
    await waitFor(() => expect(seen.signal).toBeDefined());

    await act(async () => {
      clearPhiCache(view.queryClient);
    });

    await waitFor(() => expect(screen.queryByTestId('ai-typing')).toBeNull());
    expect(screen.queryByText('private words')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('');
    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(getDraft('ai:general:c1')).toBeUndefined();
    seen.release();
  });

  it('takes the sent text out of the draft store at once', async () => {
    const seen = holdReply();
    renderWithProviders(chat());
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'in flight');
    expect(getDraft('ai:general:new')).toBe('in flight');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    expect(getDraft('ai:general:new')).toBeUndefined();
    await waitFor(() => expect(seen.signal).toBeDefined());
    seen.release();
    await waitFor(() => expect(screen.getByText('late')).toBeTruthy());

    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'unsent');
    expect(getDraft('ai:general:c1')).toBe('unsent');
  });

  it('starts New chat empty from a chat that has not sent anything', () => {
    renderWithProviders(chat());
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'half written');
    expect(getDraft('ai:general:new')).toBe('half written');

    fireEvent.press(screen.getByTestId('ai-new-chat'));

    expect(getDraft('ai:general:new')).toBeUndefined();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('');
  });

  it('can send again right after a sweep ended the turn (not swallowed as busy)', async () => {
    const seen = holdReply();
    renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(seen.signal).toBeDefined());
    await act(async () => {
      abortAllAiTurns();
    });
    await waitFor(() => expect(screen.queryByTestId('ai-typing')).toBeNull());
    const send = jest.spyOn(aiService, 'sendMessage');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    await waitFor(() => expect(send).toHaveBeenCalled());
    seen.release();
  });

  it('does the same when the sweep lands before the conversation is even created', async () => {
    let finishCreate: (value: AiConversationSummary) => void = () => undefined;
    jest
      .spyOn(aiService, 'createConversation')
      .mockImplementation(() => new Promise((resolve) => (finishCreate = resolve)));
    const send = jest.spyOn(aiService, 'sendMessage');
    renderWithProviders(chat());
    typeAndSend('one');
    await screen.findByTestId('ai-typing');
    await act(async () => {
      abortAllAiTurns();
      finishCreate(summary('c1'));
    });
    await waitFor(() => expect(screen.queryByTestId('ai-typing')).toBeNull());
    expect(send).not.toHaveBeenCalled();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(true);
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('one');
  });

  it('forgets a turn that has finished, so a later sweep has nothing to abort', async () => {
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    let signal: AbortSignal | undefined;
    jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* (_id, _c, s) {
      signal = s;
      yield { type: 'delta', text: 'ok' } as const;
      yield done();
    });
    renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(screen.getByText('ok')).toBeTruthy());
    abortAllAiTurns();
    expect(signal?.aborted).toBe(false);
  });
});

describe('a plain chat surface', () => {
  it('draws no disclaimer banner, safety card, heading or empty-state text', async () => {
    renderWithProviders(chat());
    expect(await screen.findByTestId('ai-chat-empty')).toBeTruthy();
    expect(screen.queryByTestId('ai-disclaimer')).toBeNull();
    expect(screen.queryByTestId('ai-safety-card')).toBeNull();
    expect(screen.queryByTestId('ai-safety-emergency')).toBeNull();
    expect(screen.queryByText('Medora AI')).toBeNull();
    expect(screen.queryByText('Ask a general health question')).toBeNull();
    expect(screen.getByTestId('ai-composer-input')).toBeTruthy();
  });

  it('draws no banner for a personal conversation either', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([summary('p1', 'personal')]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('p1', 'personal', [asked('p', 'Q')]));
    renderWithProviders(chat({}));
    await screen.findByText('Q');
    expect(screen.queryByTestId('ai-disclaimer')).toBeNull();
    expect(screen.queryByText('This chat uses your appointments, tests & insurance')).toBeNull();
    expect(screen.queryByText('Ask about your care')).toBeNull();
  });
});

describe('503 service_unavailable', () => {
  it('shows the honest state and invents no reply', async () => {
    jest.spyOn(aiService, 'createConversation').mockRejectedValue(unavailable503());
    renderWithProviders(chat());
    typeAndSend('Hello');
    await waitFor(() => expect(screen.getByTestId('ai-unavailable')).toBeTruthy());
    expect(screen.getByText('The assistant is not available yet')).toBeTruthy();
    expect(screen.queryByTestId('ai-typing')).toBeNull();
    expect(screen.getByTestId('ai-composer-reason')).toBeTruthy();
    // No assistant-authored bubble of any kind.
    expect(screen.queryByText(/ said:/)).toBeNull();
  });

  describe('in a build with no provider', () => {
    let assistant: { restore: () => void };
    beforeEach(() => {
      assistant = jest.replaceProperty(env, 'assistantEnabled', false);
      jest.spyOn(aiService, 'listConversations').mockResolvedValue([]);
    });
    afterEach(() => assistant.restore());

    it.each([
      ['en', 'The assistant is not available yet', /Emergency button at the top/],
      ['ar', 'المساعد غير متاح بعد', /زر الطوارئ أعلى الشاشة/],
    ] as const)('says so before anything is typed (%s)', async (locale, title, instead) => {
      const create = jest.spyOn(aiService, 'createConversation');
      renderWithProviders(chat({}), { locale });
      expect(await screen.findByTestId('ai-unavailable')).toBeTruthy();
      expect(screen.getByText(title)).toBeTruthy();
      expect(screen.getByText(instead)).toBeTruthy();
      expect(create).not.toHaveBeenCalled();
    });

    it('still sends, so the server can answer an emergency sign, and shows one notice on 503', async () => {
      const create = jest
        .spyOn(aiService, 'createConversation')
        .mockRejectedValue(unavailable503());
      renderWithProviders(chat({}));
      await screen.findByTestId('ai-unavailable');
      typeAndSend('Hello');
      await waitFor(() => expect(screen.getByTestId('ai-composer-reason')).toBeTruthy());
      expect(create).toHaveBeenCalledTimes(1);
      expect(screen.getAllByTestId('ai-unavailable')).toHaveLength(1);
    });

    it('drops the notice once a reply has arrived', async () => {
      jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
      jest
        .spyOn(aiService, 'sendMessage')
        .mockImplementation(() => stream([{ type: 'delta', text: 'Call now.' }, done(true)]));
      renderWithProviders(chat({}));
      await screen.findByTestId('ai-unavailable');
      typeAndSend('Hello');
      expect(await screen.findByText('Call now.')).toBeTruthy();
      await waitFor(() => expect(screen.queryByTestId('ai-typing')).toBeNull());
      expect(screen.queryByTestId('ai-unavailable')).toBeNull();
    });
  });

  it('is what mock builds see too (the fixture refuses like the server)', async () => {
    renderWithProviders(<AiConversationsScreen />);
    await waitFor(() => expect(screen.getByTestId('ai-unavailable')).toBeTruthy());
    expect(screen.queryByTestId('ai-new-conversation')).toBeNull();
  });
});

describe('escalation', () => {
  it('renders the server message prominently with a route to Emergency', async () => {
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(
        stream([{ type: 'escalation', text: 'Call your local emergency number now.' }, done(true)]),
      );
    renderWithProviders(chat());
    typeAndSend('help');
    await waitFor(() => expect(screen.getByTestId('ai-escalation-body')).toBeTruthy());
    expect(screen.getByText('Call your local emergency number now.')).toBeTruthy();
    fireEvent.press(screen.getByTestId('ai-escalation-emergency'));
    expect(mockNavigate).toHaveBeenCalledWith('Emergency');
  });
});

describe('turn safety', () => {
  it('ignores a second send while a turn is running', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    const send = jest.spyOn(aiService, 'sendMessage').mockImplementation(async function* () {
      await gate;
      yield { type: 'delta', text: 'ok' } as const;
      yield done();
    });
    renderWithProviders(chat());
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'one');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    await act(async () => release());
    await waitFor(() => expect(screen.getByText('ok')).toBeTruthy());
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('limits the input to 2000 characters', () => {
    renderWithProviders(chat());
    expect(screen.getByTestId('ai-composer-input').props.maxLength).toBe(2000);
  });

  it('marks a stream that ends without done as failed, with retry', async () => {
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    jest.spyOn(aiService, 'sendMessage').mockReturnValue(stream([{ type: 'delta', text: 'Part' }]));
    renderWithProviders(chat());
    typeAndSend('one');
    await waitFor(() => expect(screen.getByTestId('ai-chat-retry')).toBeTruthy());
  });
});

describe('the UI locale travels with every turn (R-12)', () => {
  it.each(['en', 'ar'] as const)(
    'sends locale %s on the message, never on the create',
    async (locale) => {
      const create = jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
      const send = jest
        .spyOn(aiService, 'sendMessage')
        .mockReturnValue(stream([{ type: 'delta', text: 'ok' }, done()]));
      renderWithProviders(chat(), { locale });
      typeAndSend('one');
      await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
      expect(send.mock.calls[0]?.[3]).toBe(locale);
      expect(create).toHaveBeenCalledWith('general');
    },
  );

  it('puts the locale in the message body the server schema defines', async () => {
    const open = jest
      .spyOn(apiClient, 'openStream')
      .mockResolvedValue({ body: null, text: () => Promise.resolve('') } as unknown as Response);
    for await (const _ of patientAiEndpoints.sendMessage('c1', 'hi', undefined, 'ar')) void _;
    expect(open).toHaveBeenCalledWith(
      'me/ai/conversations/c1/messages',
      { content: 'hi', locale: 'ar' },
      {},
    );
  });
});

describe('endpoints', () => {
  it('uses the five patient routes and parses the SSE frames', async () => {
    const post = jest.spyOn(apiClient, 'post').mockResolvedValue({
      data: { id: 'c1', mode: 'general', createdAt: '2026-11-01T00:00:00Z', title: null },
    });
    await patientAiEndpoints.createConversation('general');
    expect(post).toHaveBeenCalledWith('me/ai/conversations', { mode: 'general' });

    const body =
      'event: delta\ndata: {"text":"A"}\n\nevent: nope\ndata: 1\n\nevent: done\ndata: {"messageId":"m","status":"COMPLETE","error":null,"escalated":true}\n\n';
    jest
      .spyOn(apiClient, 'openStream')
      .mockResolvedValue({ body: null, text: () => Promise.resolve(body) } as unknown as Response);
    const events = [];
    for await (const e of patientAiEndpoints.sendMessage('c 1', 'hi')) events.push(e);
    expect(apiClient.openStream).toHaveBeenCalledWith(
      'me/ai/conversations/c%201/messages',
      { content: 'hi' },
      {},
    );
    expect(events).toEqual([
      { type: 'delta', text: 'A' },
      { type: 'done', messageId: 'm', status: 'COMPLETE', error: null, escalated: true },
    ]);
  });
});

describe('honesty', () => {
  const dir = __dirname;
  const sources: { file: string; code: string }[] = [];
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const f = path.join(d, e.name);
      if (e.isDirectory()) walk(f);
      else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name))
        sources.push({
          file: path.relative(dir, f),
          code: fs
            .readFileSync(f, 'utf8')
            .replace(/\/\*[\s\S]*?\*\//g, '')
            .replace(/^\s*\/\/.*$/gm, ''),
        });
    }
  };
  walk(dir);

  it('makes no network call outside the service layer, and persists nothing', () => {
    const offenders = sources.filter(({ code }) =>
      /\bfetch\s*\(|XMLHttpRequest|EventSource|WebSocket|apiClient|AsyncStorage|SecureStore|MMKV|localStorage|FileSystem/.test(
        code,
      ),
    );
    expect(offenders.map((o) => o.file)).toEqual([]);
  });

  it('stores no assistant prose and runs no client-side red-flag matching', () => {
    const prose = sources.filter(({ code }) => /'([^'\\\n]{80,})'/.test(code));
    expect(prose.map((o) => o.file)).toEqual([]);
    const matcher = sources.filter(({ code }) =>
      /RED_FLAG|isEmergencySymptom|triage|classif/i.test(code),
    );
    expect(matcher.map((o) => o.file)).toEqual([]);
  });

  it('has no automatic routing from what a patient types to personal data', () => {
    const routing = sources.filter(({ code }) => /intent|detectPersonal|needsPersonal/i.test(code));
    expect(routing.map((o) => o.file)).toEqual([]);
  });

  it('has no symptom-checker or image screen', () => {
    expect(fs.existsSync(path.join(dir, 'screens', 'AiSymptomsScreen.tsx'))).toBe(false);
    expect(fs.existsSync(path.join(dir, 'screens', 'AiImageScreen.tsx'))).toBe(false);
  });
});

describe('429 rate_limited', () => {
  const limited = (seconds: number) =>
    Object.assign(new Error('API error: rate_limited'), {
      kind: 'rate_limited' as const,
      code: 'rate_limited',
      retryAfterSeconds: seconds,
    });
  // eslint-disable-next-line require-yield
  async function* refused(error: unknown): AsyncGenerator<AiTurnEvent> {
    throw error;
  }

  it('says how long to wait, and Retry is disabled until then', async () => {
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValueOnce(refused(limited(1)))
      .mockReturnValueOnce(stream([{ type: 'delta', text: 'Here you go.' }, done()]));
    renderWithProviders(chat());
    typeAndSend('one');

    expect(await screen.findByTestId('ai-chat-rate-limited')).toBeTruthy();
    expect(screen.queryByTestId('ai-chat-failed')).toBeNull();
    expect(screen.getByText('Too many messages just now. You can try again in 1s.')).toBeTruthy();
    expect(screen.getByTestId('ai-chat-retry').props.accessibilityState?.disabled).toBe(true);
    fireEvent.press(screen.getByTestId('ai-chat-retry'));
    expect(send).toHaveBeenCalledTimes(1);
    // A NEW message cannot be sent during the wait either.
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(false);
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'two');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    expect(send).toHaveBeenCalledTimes(1);

    await waitFor(
      () =>
        expect(screen.getByTestId('ai-chat-retry').props.accessibilityState?.disabled).toBe(false),
      { timeout: 3000 },
    );
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(true);
    fireEvent.press(screen.getByTestId('ai-chat-retry'));
    await waitFor(() => expect(screen.getByText('Here you go.')).toBeTruthy());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it('reads in Arabic', async () => {
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    jest.spyOn(aiService, 'sendMessage').mockReturnValueOnce(refused(limited(30)));
    renderWithProviders(chat(), { locale: 'ar' });
    typeAndSend('one');
    expect(
      await screen.findByText('رسائل كثيرة في وقت قصير. يمكنك المحاولة مرة أخرى بعد 30 ثانية.'),
    ).toBeTruthy();
  });
});

describe('a link change while a conversation is open', () => {
  it('drops the old thread from the screen and does not reopen it', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const get = jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('old', 'personal', [asked('m1', 'When is my visit?')]));
    const view = renderWithProviders(chat({ conversationId: 'old' }));
    expect(await screen.findByText('When is my visit?')).toBeTruthy();
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());
    // Let the screen observe P-1 first: TanStack delivers cache updates on
    // a later tick, and two updates in one tick would reach the screen as
    // one first answer (P-2), which is not a change.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await act(async () => {
      view.queryClient.setQueryData(['patient-link'], linkedTo('P-2'));
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    await waitFor(() => expect(screen.queryByText('When is my visit?')).toBeNull());
    expect(screen.getByTestId('ai-chat-empty')).toBeTruthy();
    expect(get).toHaveBeenCalledTimes(1);
  });

  it('keeps the thread when a re-read reports the same record', async () => {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('old', 'personal', [asked('m1', 'When is my visit?')]));
    const view = renderWithProviders(chat({ conversationId: 'old' }));
    expect(await screen.findByText('When is my visit?')).toBeTruthy();
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());

    act(() => {
      view.queryClient.setQueryData(['patient-link'], linkedTo('P-1'));
    });

    expect(screen.getByText('When is my visit?')).toBeTruthy();
  });
});

describe('the privacy policy from the personal opt-in confirmation', () => {
  const URL = 'https://clinic.example/privacy';
  const publish = (url: string | null) =>
    jest.spyOn(consent, 'consentDocuments').mockReturnValue([
      { id: 'terms', url: null },
      { id: 'privacy', url },
    ]);
  async function openConfirmation() {
    jest.spyOn(patientLinkService, 'getState').mockResolvedValue(linkedTo('P-1'));
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockResolvedValue(summary('p1', 'personal'));
    const view = renderWithProviders(chat());
    await waitFor(() => expect(view.queryClient.getQueryData(['patient-link'])).toBeTruthy());
    fireEvent.press(screen.getByTestId('ai-personal-optin'));
    await screen.findByTestId('ai-personal-confirm-confirm');
    return create;
  }

  it('offers a link-role "Privacy policy" that opens the https URL and leaves the sheet open', async () => {
    publish(URL);
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const create = await openConfirmation();
    const link = screen.getByTestId('ai-privacy-link');
    expect(link.props.accessibilityRole).toBe('link');
    expect(link.props.accessibilityLabel).toBe('Privacy policy');

    fireEvent.press(link);

    await waitFor(() => expect(open).toHaveBeenCalledWith(URL));
    expect(screen.getByTestId('ai-personal-confirm-confirm')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    // The shared-data explanation is unchanged and still the only claim made.
    expect(screen.getByText(/This applies to that chat only/)).toBeTruthy();
  });

  it('says so when no policy is published, with no dead link', async () => {
    publish(null);
    const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    await openConfirmation();
    expect(screen.queryByTestId('ai-privacy-link')).toBeNull();
    expect(screen.getByTestId('ai-privacy-unpublished')).toBeTruthy();
    expect(screen.getByText(en['consent.unpublished'])).toBeTruthy();
    expect(open).not.toHaveBeenCalled();
  });

  it('says so when the page cannot be opened, and the sheet stays open', async () => {
    publish(URL);
    jest.spyOn(Linking, 'openURL').mockRejectedValue(new Error('no browser'));
    await openConfirmation();
    fireEvent.press(screen.getByTestId('ai-privacy-link'));
    expect(await screen.findByText(en['consent.openFailed'])).toBeTruthy();
    expect(screen.getByTestId('ai-personal-confirm-confirm')).toBeTruthy();
  });

  it('still creates a personal chat on confirm, and reads in Arabic', async () => {
    publish(URL);
    jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const create = await openConfirmation();
    fireEvent.press(screen.getByTestId('ai-privacy-link'));
    fireEvent.press(screen.getByTestId('ai-personal-confirm-confirm'));
    await screen.findByTestId('ai-personal-indicator');
    typeAndSend('hi');
    await waitFor(() => expect(create).toHaveBeenCalledWith('personal'));
    expect(ar['consent.privacy.title']).toBe('سياسة الخصوصية');
  });

  it('is not part of a general chat, which never creates a personal conversation', async () => {
    publish(URL);
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockResolvedValue(summary('g1', 'general'));
    jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([{ type: 'delta', text: 'ok' }, done()]));
    renderWithProviders(chat());
    expect(screen.queryByTestId('ai-privacy-link')).toBeNull();
    typeAndSend('hi');
    await waitFor(() => expect(create).toHaveBeenCalledWith('general'));
    expect(create).not.toHaveBeenCalledWith('personal');
  });
});

describe('the kind of a conversation is known before anything can be sent into it', () => {
  const never = () => new Promise<never>(() => undefined);

  it('lets the detail win when the History hint says personal and the detail says general', async () => {
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('c1', 'general', [asked('m1', 'hello')]));
    renderWithProviders(chat({ conversationId: 'c1', mode: 'personal' }));
    expect(await screen.findByText('hello')).toBeTruthy();
    expect(screen.getByTestId('ai-personal-optin')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
  });

  it('lets the detail win when the hint says general and the detail says personal', async () => {
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('c1', 'personal', [asked('m1', 'hello')]));
    renderWithProviders(chat({ conversationId: 'c1', mode: 'general' }));
    expect(await screen.findByText('hello')).toBeTruthy();
    expect(screen.getByTestId('ai-personal-indicator')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
  });

  it('a resumed personal conversation shows the personal indicator at once, with the composer held', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([summary('p1', 'personal')]);
    jest.spyOn(aiService, 'getConversation').mockImplementation(never);
    const send = jest.spyOn(aiService, 'sendMessage');
    renderWithProviders(chat({}));
    expect(await screen.findByTestId('ai-personal-indicator')).toBeTruthy();
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
    expect(screen.getByTestId('ai-chat-loading')).toBeTruthy();
    expect(screen.queryByTestId('ai-chat-empty')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(false);
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'too early');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    expect(send).not.toHaveBeenCalled();
  });

  it('claims nothing while the kind is unknown: no opt-in, no indicator', async () => {
    jest.spyOn(aiService, 'getConversation').mockImplementation(never);
    renderWithProviders(chat({ conversationId: 'x1' }));
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
    expect(screen.queryByTestId('ai-personal-indicator')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(false);
  });

  it('holds the composer, and offers retry, when the conversation cannot be read', async () => {
    jest
      .spyOn(aiService, 'getConversation')
      .mockRejectedValue(
        Object.assign(new Error('x'), { kind: 'server', status: 500, code: 'boom', ref: 'r' }),
      );
    const send = jest.spyOn(aiService, 'sendMessage');
    renderWithProviders(chat({ conversationId: 'x1' }));
    expect(await screen.findByTestId('ai-chat-history-error')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(false);
    expect(screen.queryByTestId('ai-personal-optin')).toBeNull();
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), 'nope');
    fireEvent.press(screen.getByTestId('ai-composer-send'));
    expect(send).not.toHaveBeenCalled();
  });

  it('uses the kind History passed along before the detail arrives', async () => {
    jest.spyOn(aiService, 'getConversation').mockImplementation(never);
    renderWithProviders(chat({ conversationId: 'p1', mode: 'personal' }));
    expect(await screen.findByTestId('ai-personal-indicator')).toBeTruthy();
  });

  it('frees the composer once the conversation has been read', async () => {
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('g1', 'general', [asked('g', 'Hello again')]));
    renderWithProviders(chat({ conversationId: 'g1' }));
    expect(await screen.findByText('Hello again')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(true);
    expect(screen.getByTestId('ai-personal-optin')).toBeTruthy();
  });
});

describe('opening the assistant again resolves again', () => {
  it('goes to the conversation used most recently, not the one resolved the first time', async () => {
    let rows = [summary('X', 'general', { updatedAt: '2026-11-01T00:00:00Z' })];
    jest.spyOn(aiService, 'listConversations').mockImplementation(() => Promise.resolve(rows));
    const get = jest
      .spyOn(aiService, 'getConversation')
      .mockImplementation((id) =>
        Promise.resolve(detail(id, 'general', [asked(id, `Question ${id}`)])),
      );
    jest.spyOn(aiService, 'createConversation').mockImplementation(() => {
      const created = summary('Y', 'general', { updatedAt: '2026-11-09T00:00:00Z' });
      rows = [created, ...rows];
      return Promise.resolve(created);
    });
    jest
      .spyOn(aiService, 'sendMessage')
      .mockImplementation(() => stream([{ type: 'delta', text: 'Reply Y.' }, done()]));
    renderWithProviders(chat({}));
    expect(await screen.findByText('Question X')).toBeTruthy();

    // New chat, then use it: Y now exists and is the most recent.
    fireEvent.press(screen.getByTestId('ai-new-chat'));
    await screen.findByTestId('ai-chat-empty');
    typeAndSend('Hello');
    await waitFor(() => expect(screen.getByText('Reply Y.')).toBeTruthy());

    // Another tab's button opens the assistant again, with no params.
    get.mockClear();
    act(() => {
      applyParams({ conversationId: undefined, fresh: undefined, nonce: undefined });
    });
    await waitFor(() => expect(get).toHaveBeenCalledWith('Y'));
    expect(get).not.toHaveBeenCalledWith('X');
  });
});

/**
 * What happens to the patient's words, and to a half-written reply, when a
 * turn does not end normally (issue #127, the patient's half).
 */
describe('a turn that does not finish', () => {
  const text = (value: string): AiTurnEvent => ({ type: 'delta', text: value });

  /** A reply that yields `first` and then hangs until it is aborted. */
  function stalled(first: AiTurnEvent[] = []) {
    const seen: { signal?: AbortSignal } = {};
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockImplementation(async function* (_id, _content, signal) {
        seen.signal = signal;
        for (const event of first) yield event;
        await new Promise<void>((resolve) => signal?.addEventListener('abort', () => resolve()));
      });
    return { seen, send };
  }

  it('gives the typed text back when the assistant is off (503)', async () => {
    jest.spyOn(aiService, 'createConversation').mockRejectedValue(unavailable503());
    renderWithProviders(chat());
    typeAndSend('A long question');
    expect(await screen.findByTestId('ai-unavailable')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('A long question');
  });

  it('gives the typed text back on 409 patient_not_linked', async () => {
    jest.spyOn(aiService, 'createConversation').mockRejectedValue(notLinked409());
    renderWithProviders(chat());
    typeAndSend('When is my visit?');
    expect(await screen.findByTestId('not-linked-notice')).toBeTruthy();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('When is my visit?');
  });

  it('does not call a limiter outage "no assistant": it waits and can be retried', async () => {
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockRejectedValueOnce(
        Object.assign(new Error('x'), {
          kind: 'server',
          status: 503,
          code: 'rate_limit_unavailable',
          ref: 'r',
          retryAfterSeconds: 1,
        }),
      )
      .mockResolvedValue(summary('c1'));
    jest.spyOn(aiService, 'sendMessage').mockReturnValue(stream([text('Here.'), done()]));
    renderWithProviders(chat());
    typeAndSend('one');

    expect(
      await screen.findByText(
        'This cannot be done just now. Nothing was changed — try again in 1s.',
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId('ai-unavailable')).toBeNull();
    const retryDisabled = () =>
      screen.getByTestId('ai-chat-retry').props.accessibilityState?.disabled === true;
    expect(retryDisabled()).toBe(true);
    await waitFor(() => expect(retryDisabled()).toBe(false), { timeout: 3000 });
    fireEvent.press(screen.getByTestId('ai-chat-retry'));
    expect(await screen.findByText('Here.')).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(2);
  });

  it('reads a done frame it cannot parse as a failed turn, not a finished one', async () => {
    for (const bad of ['{"messageId":', '{"status":7}']) {
      jest.spyOn(apiClient, 'openStream').mockResolvedValue({
        body: null,
        text: () =>
          Promise.resolve(`event: delta\ndata: {"text":"A"}\n\nevent: done\ndata: ${bad}\n\n`),
      } as unknown as Response);
      const events: AiTurnEvent[] = [];
      for await (const e of patientAiEndpoints.sendMessage('c1', 'hi')) events.push(e);
      expect(events.at(-1)).toMatchObject({ type: 'done', status: 'ERROR' });
    }
  });

  it('marks a reply cut off half-way as unfinished, and does not call the question unsent', async () => {
    jest.spyOn(aiService, 'createConversation').mockResolvedValue(summary('c1'));
    jest.spyOn(aiService, 'sendMessage').mockReturnValue(stream([text('Take it with')]));
    renderWithProviders(chat());
    typeAndSend('one');

    expect(await screen.findByTestId('ai-chat-retry')).toBeTruthy();
    expect(screen.getByText('This reply was not finished.')).toBeTruthy();
    expect(screen.queryByTestId('ai-message-failed')).toBeNull();
  });

  it('shows a stored stopped or failed reply as unfinished when it is opened again', async () => {
    jest.spyOn(apiClient, 'get').mockResolvedValue({
      data: {
        id: 'c1',
        mode: 'general',
        createdAt: NOW,
        title: null,
        messages: [
          { id: 'm0', role: 'user', content: 'Q', createdAt: NOW },
          { id: 'm1', role: 'assistant', content: 'Take it', createdAt: NOW, status: 'stopped' },
          { id: 'm2', role: 'user', content: 'Q2', createdAt: NOW },
          { id: 'm3', role: 'assistant', content: '', createdAt: NOW, status: 'error', error: 'x' },
          { id: 'm4', role: 'user', content: 'Q3', createdAt: NOW },
          { id: 'm5', role: 'assistant', content: 'Whole.', createdAt: NOW, status: 'complete' },
        ],
      },
    });
    jest.spyOn(aiService, 'getConversation').mockImplementation(httpAiService.getConversation);
    renderWithProviders(chat({ conversationId: 'c1' }));

    expect(await screen.findByText('Take it')).toBeTruthy();
    expect(screen.getAllByText('This reply was not finished.')).toHaveLength(2);
    expect(screen.getByLabelText(/Take it.*This reply was not finished/)).toBeTruthy();
    expect(screen.queryByLabelText(/Whole.*not finished/)).toBeNull();
  });

  it('Stop ends the reply, keeps the question and what was written, and frees the composer', async () => {
    const { seen, send } = stalled([text('Part of')]);
    renderWithProviders(chat());
    expect(screen.queryByTestId('ai-chat-stop')).toBeNull();
    typeAndSend('one');
    expect(await screen.findByText('Part of')).toBeTruthy();

    const stop = screen.getByTestId('ai-chat-stop');
    expect(stop.props.accessibilityLabel).toBe('Stop reply');
    await act(async () => {
      fireEvent.press(stop);
    });

    expect(seen.signal?.aborted).toBe(true);
    expect(screen.getByText('one')).toBeTruthy();
    expect(screen.getByText('Part of')).toBeTruthy();
    expect(screen.getByText('This reply was not finished.')).toBeTruthy();
    expect(screen.queryByTestId('ai-typing')).toBeNull();
    expect(screen.queryByTestId('ai-chat-stop')).toBeNull();
    expect(screen.getByTestId('ai-composer-input').props.editable).toBe(true);
    // The question was sent, so it is not put back to be sent twice.
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('');

    send.mockReturnValueOnce(stream([text('Next.'), done()]));
    typeAndSend('two');
    expect(await screen.findByText('Next.')).toBeTruthy();
  });

  it('leaves the cached transcript stale, so opening it again shows the new turn', async () => {
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('c1', 'general', [asked('c1', 'Old')]));
    jest.spyOn(aiService, 'sendMessage').mockReturnValue(stream([text('Fresh.'), done()]));
    const view = renderWithProviders(chat({ conversationId: 'c1' }));
    await screen.findByText('Old');
    typeAndSend('new');
    expect(await screen.findByText('Fresh.')).toBeTruthy();
    await waitFor(() =>
      expect(
        view.queryClient.getQueryState(['ai-conversations', 'detail', 'c1'])?.isInvalidated,
      ).toBe(true),
    );
  });

  it('Stop before the message was sent gives the text back', async () => {
    let create: (value: AiConversationSummary) => void = () => undefined;
    jest
      .spyOn(aiService, 'createConversation')
      .mockReturnValue(new Promise((resolve) => (create = resolve)));
    const send = jest.spyOn(aiService, 'sendMessage');
    renderWithProviders(chat());
    typeAndSend('one');
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-chat-stop'));
    });
    // At once, not when the conversation that was asked for arrives.
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('one');
    await act(async () => create(summary('c1')));

    expect(send).not.toHaveBeenCalled();
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('one');
  });

  it('gives the question back when its Retry is stopped, or the assistant is off by then', async () => {
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockRejectedValueOnce(Object.assign(new Error('API error'), { kind: 'network' }));
    renderWithProviders(chat());
    typeAndSend('one');
    await screen.findByTestId('ai-chat-retry');
    fireEvent.changeText(screen.getByTestId('ai-composer-input'), '');

    create.mockReturnValueOnce(new Promise(() => undefined));
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-chat-retry'));
    });
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-chat-stop'));
    });
    expect(screen.getByTestId('ai-composer-input').props.value).toBe('one');
  });

  it('does not reuse a conversation that was asked for before a sweep', async () => {
    const create = jest
      .spyOn(aiService, 'createConversation')
      .mockReturnValueOnce(new Promise(() => undefined))
      .mockResolvedValueOnce(summary('c2'));
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([text('Answer.'), done()]));
    renderWithProviders(chat());
    typeAndSend('one');
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-chat-stop'));
    });
    act(() => clearAllDrafts());
    typeAndSend('two');

    expect(await screen.findByText('Answer.')).toBeTruthy();
    expect(create).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toBe('c2');
  });

  it('the next question uses the conversation a stopped one had asked for', async () => {
    let create: (value: AiConversationSummary) => void = () => undefined;
    const created = jest
      .spyOn(aiService, 'createConversation')
      .mockReturnValue(new Promise((resolve) => (create = resolve)));
    const send = jest
      .spyOn(aiService, 'sendMessage')
      .mockReturnValue(stream([text('Answer.'), done()]));
    renderWithProviders(chat());
    typeAndSend('one');
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-chat-stop'));
    });
    typeAndSend('two');
    await act(async () => create(summary('c1')));

    expect(await screen.findByText('Answer.')).toBeTruthy();
    expect(created).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.slice(0, 2)).toEqual(['c1', 'two']);
  });
});

describe('deleting the conversation the chat has open', () => {
  it('drops the deleted transcript from the chat under History', async () => {
    jest.spyOn(aiService, 'listConversations').mockResolvedValue([summary('c1')]);
    jest
      .spyOn(aiService, 'getConversation')
      .mockResolvedValue(detail('c1', 'general', [asked('c1', 'Private question')]));
    const remove = jest.spyOn(aiService, 'deleteConversation').mockResolvedValue();
    const view = renderWithProviders(
      <>
        {chat({ conversationId: 'c1' })}
        <AiConversationsScreen />
      </>,
    );
    expect(await screen.findByText('Private question')).toBeTruthy();

    fireEvent.press(await screen.findByTestId('ai-conversation-delete-c1'));
    await act(async () => {
      fireEvent.press(screen.getByTestId('ai-delete-confirm-confirm'));
    });

    expect(remove).toHaveBeenCalledWith('c1');
    await waitFor(() => expect(screen.queryByText('Private question')).toBeNull());
    expect(screen.getByTestId('ai-chat-empty')).toBeTruthy();
    expect(view.queryClient.getQueryData(['ai-conversations', 'detail', 'c1'])).toBeUndefined();
  });
});

describe('History that cannot be read', () => {
  it('shows one error with one Retry', async () => {
    jest
      .spyOn(aiService, 'listConversations')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'network' }));
    renderWithProviders(<AiConversationsScreen />);
    await screen.findByTestId('ai-conversations-list-error');
    expect(screen.getAllByText('Try again')).toHaveLength(1);
  });
});
