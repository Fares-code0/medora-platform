import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type * as Providers from '@/app/providers';
import { AppProviders } from '@/app/providers';
import { routes } from '@/routes';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';

import { MessagesPage } from './MessagesPage';

/**
 * The inbox over the live adapter (API §9): the thread is the server's, a
 * send carries its intent's `Idempotency-Key` and a refused send is held on
 * screen with a Retry that reuses that key, and the controls the API does not
 * serve are disabled with their reason — never a simulated reply.
 */

vi.mock('../service', async () => {
  const { httpMessagingService } = await import('../http/http-messaging-service');
  return { messagingService: httpMessagingService };
});

const ME = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const CV = '33333333-3333-4333-8333-333333333333';

vi.mock('@/app/providers', async (importOriginal) => {
  const actual: typeof Providers = await importOriginal();
  return {
    ...actual,
    useAuth: () => ({ user: { id: ME, name: 'Dr. Me', email: 'me@medora.health' } }),
  };
});

const LOAD = { timeout: 5_000 };

function conversation() {
  return {
    id: CV,
    kind: 'direct',
    topic: 'Cardiology referral',
    participantIds: [ME, DOC],
    patientId: null,
    readOnly: false,
    lastActivityAt: '2026-12-01T10:05:00.000Z',
    unreadCount: 0,
    pinned: false,
    starred: false,
    archived: false,
    muted: false,
    draft: '',
    lastMessage: {
      id: 'm-2',
      authorId: DOC,
      body: 'Thanks, received',
      sentAt: '2026-12-01T10:05:00.000Z',
    },
  };
}

function message(id: string, authorId: string, body: string) {
  return {
    id,
    conversationId: CV,
    authorId,
    kind: 'text',
    body,
    sentAt: '2026-12-01T10:05:00.000Z',
    status: 'read',
    editedAt: null,
    attachments: [],
  };
}

function page(items: readonly unknown[]) {
  return envelope({
    items,
    page: 1,
    pageSize: 100,
    totalItems: items.length,
    totalPages: items.length === 0 ? 0 : 1,
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function renderThread() {
  return render(
    <MemoryRouter initialEntries={[routes.doctor.conversation(CV)]}>
      <AppProviders>
        <Routes>
          <Route path={`${routes.doctor.messages}/:conversationId`} element={<MessagesPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

describe('MessagesPage — live', () => {
  it('renders the server’s thread and sends with an Idempotency-Key, retrying under the same key', async () => {
    let attempts = 0;
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [message('m-2', DOC, 'Thanks, received'), message('m-1', ME, 'ECG attached')],
          nextCursor: null,
        }),
      [`POST /conversations/${CV}/messages`]: () => {
        attempts += 1;
        return attempts === 1
          ? json({ message: 'Upstream failed', code: 'server_error', ref: 'r1' }, 500)
          : json(envelope(message('m-3', ME, 'Follow-up at 3')), 201);
      },
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup();
    renderThread();

    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    expect(await within(timeline).findByText('Thanks, received', undefined, LOAD)).toBeVisible();
    expect(within(timeline).getByText('ECG attached')).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'Follow-up at 3{Enter}');

    // Refused: held on screen as "Not delivered", with Retry.
    expect(await screen.findByText('Not delivered', undefined, LOAD)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry sending message' }));
    await waitFor(() => expect(screen.queryByText('Not delivered')).not.toBeInTheDocument());

    const sends = requests.filter(
      (request: StubbedRequest) => request.method === 'POST' && request.path.endsWith('/messages'),
    );
    expect(sends).toHaveLength(2);
    expect(sends[0]?.body).toEqual({ body: 'Follow-up at 3' });
    const key = sends[0]?.headers['Idempotency-Key'];
    expect(key).toEqual(expect.any(String));
    expect(sends[1]?.headers['Idempotency-Key']).toBe(key);

    // No simulated counterpart: nobody is "typing" live.
    expect(screen.queryByText(/is typing/)).not.toBeInTheDocument();
    expect(screen.queryByText(/\[fail\]/)).not.toBeInTheDocument();
  });

  it('disables the controls the API does not serve, saying why', async () => {
    stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () => envelope({ items: [], nextCursor: null }),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup();
    renderThread();

    await user.click(await screen.findByRole('button', { name: 'Conversation actions' }, LOAD));
    expect(
      await screen.findByRole('menuitem', { name: 'Mark as unread — not supported yet' }),
    ).toBeDisabled();
    expect(
      screen.getByRole('menuitem', { name: 'Delete conversation — not supported' }),
    ).toBeDisabled();
  });

  it('says a read-only thread cannot take new messages', async () => {
    stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived'
          ? page([])
          : page([{ ...conversation(), readOnly: true }]),
      [`GET /conversations/${CV}/messages`]: () => envelope({ items: [], nextCursor: null }),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    renderThread();
    expect(
      await screen.findByText(/This conversation is read-only/, undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  });
});
