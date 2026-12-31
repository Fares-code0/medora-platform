import { onlineManager } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearSessionMemory } from '@/api/session-memory';
import type * as Providers from '@/app/providers';
import { AppProviders } from '@/app/providers';
import { useInternalLinkNavigation } from '@/hooks/useInternalLinkNavigation';
import { routes } from '@/routes';
import { envelope, json, pageOf, stubApi, type StubbedRequest } from '@/test/api-stub';

import { MessagesPage } from './MessagesPage';

/**
 * #126: what a doctor typed is never lost, moved to another conversation or
 * sent twice by a poll, a failed refresh, a lost connection or a switch of
 * conversation, over the live adapter.
 */

// The live adapter in the demo's place. Not `vi.mock('../service')`: the query
// layer imports that module dynamically per request, and concurrent imports of
// a mocked module can answer with the original.
vi.mock('../mock/mock-messaging-service', async () => {
  const { httpMessagingService } = await import('../http/http-messaging-service');
  return { mockMessagingService: httpMessagingService };
});

/** The session names the account by its public id; the messaging API by its uuid (`ME`). */
const SESSION_ID = 'usr_4f1c2a9b7d3e';
const ME = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const A = '33333333-3333-4333-8333-333333333333';
const B = '44444444-4444-4444-8444-444444444444';

vi.mock('@/app/providers', async (importOriginal) => {
  const actual: typeof Providers = await importOriginal();
  return {
    ...actual,
    useAuth: () => ({ user: { id: SESSION_ID, name: 'Dr. Me', email: 'me@medora.health' } }),
  };
});

const LOAD = { timeout: 3_000 };
const TEST_BUDGET = { timeout: 15_000 };

function conversation(id: string, topic: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    kind: 'direct',
    topic,
    participantIds: [ME, DOC],
    participants: [
      { userId: ME, self: true },
      { userId: DOC, self: false },
    ],
    patientId: null,
    readOnly: false,
    lastActivityAt: '2026-12-01T10:05:00.000Z',
    unreadCount: 0,
    pinned: false,
    starred: false,
    archived: false,
    muted: false,
    draft: '',
    lastMessage: null,
    ...overrides,
  };
}

function message(id: string, authorId: string, body: string) {
  return {
    id,
    conversationId: A,
    authorId,
    mine: authorId === ME,
    kind: 'text',
    body,
    sentAt: '2026-12-01T10:05:00.000Z',
    status: 'read',
    editedAt: null,
    attachments: [],
  };
}

const emptyThread = () => envelope({ items: [], nextCursor: null });
const badge = () => envelope({ notifications: 0, messages: 0 });
const serverError = () =>
  json({ message: 'Upstream failed', code: 'server_error', ref: 'r1' }, 500);

function twoConversations(extra: Parameters<typeof stubApi>[0] = {}) {
  return stubApi({
    'GET /conversations': (request) =>
      request.query.get('folder') === 'archived'
        ? pageOf([])
        : pageOf([conversation(A, 'Ward A'), conversation(B, 'Ward B')]),
    [`GET /conversations/${A}/messages`]: emptyThread,
    [`GET /conversations/${B}/messages`]: emptyThread,
    [`PATCH /conversations/${A}`]: () => new Response(null, { status: 204 }),
    [`PATCH /conversations/${B}`]: () => new Response(null, { status: 204 }),
    'GET /notifications/badge-counts': badge,
    ...extra,
  });
}

/** The shell's in-app link handling, which turns a row's `href` into a route change. */
function LinkNavigation() {
  useInternalLinkNavigation();
  return null;
}

function open(id: string) {
  return render(
    <MemoryRouter initialEntries={[routes.doctor.conversation(id)]}>
      <AppProviders>
        <LinkNavigation />
        <Routes>
          <Route path={`${routes.doctor.messages}/:conversationId`} element={<MessagesPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

const composer = () => screen.findByRole('textbox', { name: 'Message' }, LOAD);
const isSend = (request: StubbedRequest) =>
  request.method === 'POST' && request.path.endsWith('/messages');

async function switchTo(user: ReturnType<typeof userEvent.setup>, topic: string) {
  const row = screen.getAllByRole('listitem').find((item) => item.textContent?.includes(topic));
  if (row === undefined) throw new Error(`no conversation row for ${topic}`);
  await user.click(within(row).getByRole('link'));
  await screen.findByLabelText(`Messages with ${topic}`, undefined, LOAD);
}

/** jsdom matches no media query; the three-pane layout needs `lg`. */
function stubDesktop() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width'),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    onchange: null,
    dispatchEvent: () => false,
  }));
}

afterEach(() => {
  act(() => onlineManager.setOnline(true));
  clearSessionMemory();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('MessagesPage: what was typed', TEST_BUDGET, () => {
  it('keeps the composer’s text when a refresh brings an older saved draft', async () => {
    let draft = '';
    const { requests } = twoConversations({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived'
          ? pageOf([])
          : pageOf([conversation(A, 'Ward A', { draft })]),
    });
    const user = userEvent.setup();
    open(A);
    await user.type(await composer(), 'Please review the ECG');

    draft = 'Please rev';
    const listReads = () => requests.filter((r) => r.path === '/conversations').length;
    const before = listReads();
    // Any write re-reads the list, as the 30 s poll does.
    await user.click(screen.getByRole('button', { name: 'Star conversation' }));
    await waitFor(() => expect(listReads()).toBeGreaterThanOrEqual(before + 2), LOAD);
    await screen.findByText('Draft: Please rev', undefined, LOAD);

    expect(await composer()).toHaveValue('Please review the ECG');
  });

  it('saves the last words typed before switching conversation, and shows them on return', async () => {
    stubDesktop();
    const { requests } = twoConversations();
    const user = userEvent.setup();
    open(A);
    await user.type(await composer(), 'Half a thought');
    await switchTo(user, 'Ward B');
    expect(await composer()).toHaveValue('');

    await waitFor(
      () =>
        expect(
          requests.some(
            (r) =>
              r.method === 'PATCH' &&
              r.path === `/conversations/${A}` &&
              (r.body as { draft?: string }).draft === 'Half a thought',
          ),
        ).toBe(true),
      LOAD,
    );
    await switchTo(user, 'Ward A');
    expect(await composer()).toHaveValue('Half a thought');
  });

  it('keeps the workspace and the typed text when a later refresh fails, and says so', async () => {
    let failing = false;
    twoConversations({
      'GET /conversations': (request) =>
        failing
          ? serverError()
          : request.query.get('folder') === 'archived'
            ? pageOf([])
            : pageOf([conversation(A, 'Ward A')]),
    });
    const user = userEvent.setup();
    open(A);
    await user.type(await composer(), 'Not lost');
    await screen.findByText('Beginning of the conversation', undefined, LOAD);
    failing = true;
    await user.click(screen.getByRole('button', { name: 'Star conversation' }));

    expect(await screen.findByText(/may be out of date/, undefined, LOAD)).toBeInTheDocument();
    expect(await composer()).toHaveValue('Not lost');

    failing = false;
    const refresh = screen.getByRole('button', { name: 'Refresh messages' });
    // Busy while the refresh that just failed settles.
    await waitFor(() => expect(refresh).not.toHaveAttribute('aria-busy', 'true'));
    await user.click(refresh);
    await waitFor(() => expect(screen.queryByText(/may be out of date/)).not.toBeInTheDocument());
  });
});

describe('MessagesPage: failed sends', TEST_BUDGET, () => {
  it('keeps a send that fails after switching with its own conversation', async () => {
    stubDesktop();
    let fail: () => void = () => undefined;
    const { requests } = twoConversations();
    const stubbed = globalThis.fetch;
    vi.stubGlobal('fetch', (input: URL, init: RequestInit = {}) =>
      init.method === 'POST' && String(input).endsWith(`/conversations/${A}/messages`)
        ? new Promise<Response>((resolve) => {
            fail = () => resolve(serverError());
          })
        : stubbed(input, init),
    );
    const user = userEvent.setup();
    open(A);
    await user.type(await composer(), 'For ward A only{Enter}');
    expect(await screen.findByText('Sending')).toBeInTheDocument();
    await switchTo(user, 'Ward B');
    act(() => fail());

    expect(await screen.findByText('Message not delivered', undefined, LOAD)).toBeInTheDocument();
    const timeline = screen.getByLabelText('Messages with Ward B');
    expect(within(timeline).queryByText('For ward A only')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry sending message' })).not.toBeInTheDocument();

    await switchTo(user, 'Ward A');
    expect(
      within(screen.getByLabelText('Messages with Ward A')).getByText('For ward A only'),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry sending message' })).toBeInTheDocument();
    expect(requests.some((r) => r.path === `/conversations/${B}/messages` && isSend(r))).toBe(
      false,
    );

    // Held in memory for this session only.
    act(() => clearSessionMemory());
    expect(screen.queryByText('For ward A only')).not.toBeInTheDocument();
  });

  it('outlives a change to the account’s permissions, and ends with the session', async () => {
    const user = userEvent.setup();
    twoConversations({ [`POST /conversations/${A}/messages`]: serverError });
    open(A);
    await user.type(await composer(), 'Potassium is 6.1{Enter}');
    await screen.findByRole('button', { name: /Retry/ }, LOAD);

    act(() => clearSessionMemory({ sameAccount: true }));
    expect(screen.getByRole('button', { name: /Retry/ })).toBeInTheDocument();

    act(() => clearSessionMemory());
    await waitFor(() => expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull());
  });

  it('stays in the thread when the read after it fails, until one shows it', async () => {
    const user = userEvent.setup();
    let read: () => Response | object = emptyThread;
    twoConversations({
      [`POST /conversations/${A}/messages`]: () => {
        read = serverError;
        return envelope(message('m-1', ME, 'Potassium is 6.1'));
      },
      [`GET /conversations/${A}/messages`]: () => read(),
    });
    open(A);
    await user.type(await composer(), 'Potassium is 6.1{Enter}');

    const refresh = await screen.findByRole('button', { name: 'Refresh messages' }, LOAD);
    await waitFor(() => expect(refresh).not.toHaveAttribute('aria-busy', 'true'));
    expect(screen.getByText('Potassium is 6.1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry/ })).toBeNull();
    // Its local id is not one the server can edit.
    expect(screen.queryByRole('button', { name: 'Edit message' })).toBeNull();

    read = () => envelope({ items: [message('m-1', ME, 'Potassium is 6.1')], nextCursor: null });
    await user.click(refresh);
    await waitFor(() => expect(screen.queryByText(/may be out of date/)).toBeNull());
    expect(screen.getAllByText('Potassium is 6.1')).toHaveLength(1);
  });

  it('sends once when Retry is pressed twice', async () => {
    let attempts = 0;
    const { requests } = twoConversations({
      [`POST /conversations/${A}/messages`]: () => {
        attempts += 1;
        return attempts === 1 ? serverError() : json(envelope(message('m-1', ME, 'Once')), 201);
      },
    });
    const user = userEvent.setup();
    open(A);
    await user.type(await composer(), 'Once{Enter}');
    await user.dblClick(await screen.findByRole('button', { name: 'Retry sending message' }, LOAD));
    await waitFor(() => expect(screen.queryByText('Not delivered')).not.toBeInTheDocument());
    expect(requests.filter(isSend)).toHaveLength(2);
  });

  it('fails a send at once while offline, instead of queueing it unseen', async () => {
    const { requests } = twoConversations(); // No send route: the stub rejects, as `fetch` does offline.
    const user = userEvent.setup();
    open(A);
    const box = await composer();
    await screen.findByText('Beginning of the conversation', undefined, LOAD);
    act(() => onlineManager.setOnline(false));
    await user.type(box, 'While offline{Enter}');

    expect(await screen.findByText('Not delivered', undefined, LOAD)).toBeInTheDocument();
    expect(await screen.findByText(/You’re offline/, undefined, LOAD)).toBeInTheDocument();
    expect(requests.filter(isSend)).toHaveLength(1);
  });
});

describe('MessagesPage: reading further back', TEST_BUDGET, () => {
  it('is not dropped by a page of earlier messages, which does not hold it', async () => {
    const user = userEvent.setup();
    let sent = false;
    twoConversations({
      [`POST /conversations/${A}/messages`]: () => {
        sent = true;
        return envelope(message('m-3', ME, 'Potassium is 6.1'));
      },
      [`GET /conversations/${A}/messages`]: (request) => {
        if (request.query.get('before') !== null) {
          return envelope({ items: [message('m-1', DOC, 'Oldest')], nextCursor: null });
        }
        // The re-read after the send never answers: "Load earlier" replaces it.
        return sent
          ? (new Promise<never>(() => undefined))
          : envelope({ items: [message('m-2', DOC, 'Newest')], nextCursor: 'm-2' });
      },
    });
    open(A);
    await screen.findByText('Newest', undefined, LOAD);
    await user.type(await composer(), 'Potassium is 6.1{Enter}');
    await waitFor(() => expect(sent).toBe(true), LOAD);
    await user.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    await screen.findByText('Oldest', undefined, LOAD);

    expect(screen.getByText('Potassium is 6.1')).toBeInTheDocument();
  });

  it('stays where the reader is when earlier messages load', async () => {
    let height = 1_000;
    vi.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => height);
    twoConversations({
      [`GET /conversations/${A}/messages`]: (request) => {
        if (request.query.get('before') === null) {
          return envelope({ items: [message('m-2', DOC, 'Newest')], nextCursor: 'm-2' });
        }
        height = 1_400;
        return envelope({ items: [message('m-1', DOC, 'Oldest')], nextCursor: null });
      },
    });
    const user = userEvent.setup();
    open(A);
    const timeline = await screen.findByLabelText('Messages with Ward A', undefined, LOAD);
    await within(timeline).findByText('Newest', undefined, LOAD);
    timeline.scrollTop = 0;
    await user.click(screen.getByRole('button', { name: 'Load earlier messages' }));
    await within(timeline).findByText('Oldest', undefined, LOAD);

    // Moved by the height that was added above, not thrown to the end (1400).
    expect(timeline.scrollTop).toBe(400);
  });
});
