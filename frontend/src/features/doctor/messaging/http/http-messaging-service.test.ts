import { afterEach, describe, expect, it, vi } from 'vitest';

import { clearSessionMemory } from '@/api/session-memory';
import { envelope, json, stubApi } from '@/test/api-stub';

import { httpMessagingService } from './http-messaging-service';

/**
 * Messaging over HTTP — the adapter's contract with API §9
 * (`backend/src/modules/messaging/controllers/conversation.controller.ts`,
 * `message-search.controller.ts`): method, path, body and headers out;
 * mapping and refusals in. Routes the server does not serve stay
 * `not_connected` and send nothing.
 */

/** The session names the account by its public id; the messaging API by its uuid (`ME`). */
const SESSION_ID = 'usr_4f1c2a9b7d3e';
const ME = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const CV = '33333333-3333-4333-8333-333333333333';
const MSG_NEW = '44444444-4444-4444-8444-444444444444';
const MSG_OLD = '55555555-5555-4555-8555-555555555555';

function conversationView(overrides: Record<string, unknown> = {}) {
  return {
    id: CV,
    kind: 'direct',
    topic: null,
    participantIds: [ME, DOC],
    participants: [
      { userId: ME, self: true },
      { userId: DOC, self: false },
    ],
    patientId: null,
    readOnly: false,
    lastActivityAt: '2026-12-01T10:00:00.000Z',
    unreadCount: 2,
    pinned: true,
    starred: false,
    archived: false,
    muted: false,
    draft: '',
    lastMessage: {
      id: MSG_NEW,
      authorId: ME,
      mine: true,
      body: 'See you at 3',
      sentAt: '2026-12-01T10:00:00.000Z',
    },
    ...overrides,
  };
}

function messageView(id: string, authorId: string | null, body: string, sentAt: string) {
  return {
    id,
    conversationId: CV,
    authorId,
    mine: authorId === ME,
    kind: authorId === null ? 'system' : 'text',
    body,
    sentAt,
    status: 'delivered',
    editedAt: null,
    attachments: [],
  };
}

function paged(items: readonly unknown[], page = 1, totalPages = items.length === 0 ? 0 : 1) {
  return envelope({ items, page, pageSize: 100, totalItems: items.length, totalPages });
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('httpMessagingService — reads', () => {
  it('lists both halves of the inbox page by page and maps each row', async () => {
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived'
          ? paged([conversationView({ id: 'cv-archived', archived: true, lastMessage: null })])
          : request.query.get('page') === '1'
            ? paged([conversationView()], 1, 2)
            : paged([conversationView({ id: 'cv-page-2', topic: 'Ward round' })], 2, 2),
    });

    const conversations = await httpMessagingService.fetchConversations(SESSION_ID);

    expect(conversations.map((entry) => entry.id)).toEqual([CV, 'cv-page-2', 'cv-archived']);
    const first = conversations[0];
    // The viewer is not listed among the *other* participants.
    expect(first?.participantIds).toEqual([DOC]);
    expect(first).toMatchObject({ unreadCount: 2, pinned: true, readOnly: false, draft: '' });
    // `lastMessage` becomes the row's preview, with the viewer spelled `me`.
    expect(first?.messages).toEqual([
      expect.objectContaining({ id: MSG_NEW, authorId: 'me', body: 'See you at 3' }),
    ]);
    expect(conversations[2]?.messages).toEqual([]);

    const listed = requests.filter((request) => request.path === '/conversations');
    expect(listed.map((request) => request.query.get('folder')).sort()).toEqual([
      'archived',
      'inbox',
      'inbox',
    ]);
    expect(listed.every((request) => request.query.get('pageSize') === '100')).toBe(true);
  });

  it('reads that a thread is with a patient; `patientId` alone does not say so', async () => {
    const answered = [
      conversationView({ withPatient: true, patientId: 'p-1' }),
      conversationView({ id: 'cv-about', withPatient: false, patientId: 'p-1' }),
      conversationView({ id: 'cv-older-api' }),
    ];
    stubApi({
      'GET /conversations': (request) =>
        paged(request.query.get('folder') === 'archived' ? [] : answered),
    });
    const conversations = await httpMessagingService.fetchConversations(SESSION_ID);
    expect(conversations.map((entry) => entry.withPatient)).toEqual([true, false, false]);
  });

  it('falls back to comparing ids with an API that sends neither `mine` nor `self`', async () => {
    // `undefined` keys are not in the JSON sent.
    const older = conversationView({
      participants: undefined,
      lastMessage: { id: MSG_NEW, authorId: ME, body: 'x', sentAt: '2026-12-01T10:00:00.000Z' },
    });
    const olderMessage = {
      ...messageView(MSG_OLD, ME, 'x', '2026-12-01T10:00:00.000Z'),
      mine: undefined,
    };
    stubApi({
      'GET /conversations': (request) =>
        paged(request.query.get('folder') === 'archived' ? [] : [older]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({ items: [olderMessage], nextCursor: null }),
    });

    const [conversation] = await httpMessagingService.fetchConversations(ME);
    expect(conversation?.participantIds).toEqual([DOC]);
    expect(conversation?.messages[0]?.authorId).toBe('me');
    const page = await httpMessagingService.fetchThread(CV, ME);
    expect(page.messages[0]?.authorId).toBe('me');
  });

  it('refuses a malformed row rather than rendering a partial inbox', async () => {
    stubApi({
      'GET /conversations': () => paged([conversationView({ unreadCount: 'two' })]),
    });
    await expect(httpMessagingService.fetchConversations(SESSION_ID)).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('reads a thread newest-first from the server and returns it oldest first, with its cursor', async () => {
    const { requests } = stubApi({
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [
            messageView(MSG_NEW, DOC, 'Thanks', '2026-12-01T10:05:00.000Z'),
            {
              ...messageView(MSG_OLD, ME, 'Report attached', '2026-12-01T10:00:00.000Z'),
              attachments: [
                { id: 'att-1', name: 'ecg.pdf', kind: 'file', sizeBytes: 2048, scannedAt: null },
              ],
            },
          ],
          nextCursor: MSG_OLD,
        }),
    });

    const page = await httpMessagingService.fetchThread(CV, SESSION_ID, 'cursor-1');

    expect(page.nextCursor).toBe(MSG_OLD);
    expect(page.messages.map((message) => message.id)).toEqual([MSG_OLD, MSG_NEW]);
    expect(page.messages[0]).toMatchObject({
      authorId: 'me',
      attachments: [{ id: 'att-1', kind: 'file', name: 'ecg.pdf', sizeLabel: '2.0 KB' }],
    });
    expect(page.messages[1]).toMatchObject({ authorId: DOC, status: 'delivered' });
    expect(requests[0]?.query.get('before')).toBe('cursor-1');
    expect(requests[0]?.query.get('pageSize')).toBe('50');
  });

  it('passes a 404 on a thread the caller is not in through as not_found', async () => {
    stubApi({
      [`GET /conversations/${CV}/messages`]: () =>
        json({ message: 'Conversation not found', code: 'not_found' }, 404),
    });
    await expect(httpMessagingService.fetchThread(CV, SESSION_ID)).rejects.toMatchObject({
      kind: 'not_found',
    });
  });

  it('reads the newest page without a cursor, and ends the thread on a null one', async () => {
    const { requests } = stubApi({
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [messageView(MSG_NEW, DOC, 'Only one', '2026-12-01T10:05:00.000Z')],
          nextCursor: null,
        }),
    });
    const page = await httpMessagingService.fetchThread(CV, SESSION_ID);
    expect(page.nextCursor).toBeNull();
    expect(requests[0]?.query.has('before')).toBe(false);
  });

  it('refuses a message status outside the API vocabulary', async () => {
    stubApi({
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [
            { ...messageView(MSG_NEW, DOC, 'x', '2026-12-01T10:05:00.000Z'), status: 'seen' },
          ],
          nextCursor: null,
        }),
    });
    await expect(httpMessagingService.fetchThread(CV, SESSION_ID)).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('passes a 403 on the list (no messages.send) through as forbidden', async () => {
    stubApi({
      'GET /conversations': () => json({ message: 'Forbidden', code: 'forbidden' }, 403),
    });
    await expect(httpMessagingService.fetchConversations(SESSION_ID)).rejects.toMatchObject({
      kind: 'forbidden',
    });
  });

  it('reports a dropped connection as a network failure', async () => {
    // No route: the stub rejects the fetch the way a lost connection does.
    stubApi({});
    await expect(httpMessagingService.fetchThread(CV, SESSION_ID)).rejects.toMatchObject({
      kind: 'network',
    });
  });

  it('groups search hits by conversation', async () => {
    const { requests } = stubApi({
      'GET /messages/search': () =>
        paged([
          {
            messageId: 'm1',
            conversationId: CV,
            topic: null,
            authorId: DOC,
            body: 'x',
            sentAt: '',
          },
          { messageId: 'm2', conversationId: CV, topic: null, authorId: ME, body: 'x', sentAt: '' },
          {
            messageId: 'm3',
            conversationId: 'cv-2',
            topic: null,
            authorId: ME,
            body: 'x',
            sentAt: '',
          },
        ]),
    });
    await expect(httpMessagingService.searchMessages('potassium')).resolves.toEqual([
      { conversationId: CV, matches: 2 },
      { conversationId: 'cv-2', matches: 1 },
    ]);
    expect(requests[0]?.query.get('q')).toBe('potassium');
  });

  it('serves the server’s unread count for the shell badge', async () => {
    stubApi({
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 5 }),
    });
    await expect(httpMessagingService.fetchMessagingBadge()).resolves.toEqual({ unread: 5 });
  });
});

describe('httpMessagingService — writes', () => {
  it('sends a message with the intent’s Idempotency-Key', async () => {
    const { requests } = stubApi({
      [`POST /conversations/${CV}/messages`]: () =>
        json(envelope(messageView(MSG_NEW, ME, 'Hello', '2026-12-01T10:00:00.000Z')), 201),
    });
    await httpMessagingService.sendMessage({
      conversationId: CV,
      body: 'Hello',
      attempt: 0,
      idempotencyKey: 'intent-1',
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'POST', body: { body: 'Hello' } });
    expect(requests[0]?.headers['Idempotency-Key']).toBe('intent-1');
  });

  it('edits a message with PATCH, parsing the confirmed message strictly', async () => {
    const { requests } = stubApi({
      [`PATCH /conversations/${CV}/messages/${MSG_NEW}`]: () =>
        envelope({
          ...messageView(MSG_NEW, ME, 'Fixed', '2026-12-01T10:00:00.000Z'),
          editedAt: '2026-12-01T10:01:00.000Z',
        }),
    });
    await expect(httpMessagingService.editMessage(CV, MSG_NEW, 'Fixed')).resolves.toBeUndefined();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ method: 'PATCH', body: { body: 'Fixed' } });
  });

  it('rejects a malformed edit response', async () => {
    stubApi({
      [`PATCH /conversations/${CV}/messages/${MSG_NEW}`]: () => envelope({ id: MSG_NEW }),
    });
    await expect(httpMessagingService.editMessage(CV, MSG_NEW, 'Fixed')).rejects.toBeDefined();
  });

  it.each([
    [409, 'conflict'],
    [403, 'forbidden'],
    [404, 'not_found'],
    [422, 'validation'],
  ] as const)('maps an edit refused with %i to %s', async (status, kind) => {
    stubApi({
      [`PATCH /conversations/${CV}/messages/${MSG_NEW}`]: () =>
        json({ message: 'refused', code: 'refused' }, status),
    });
    await expect(httpMessagingService.editMessage(CV, MSG_NEW, 'Fixed')).rejects.toMatchObject({
      kind,
    });
  });

  it('clears a stored draft once the message it was for has gone', async () => {
    const { requests } = stubApi({
      [`POST /conversations/${CV}/messages`]: () =>
        json(envelope(messageView(MSG_NEW, ME, 'Hello', '2026-12-01T10:00:00.000Z')), 201),
      [`PATCH /conversations/${CV}`]: () => new Response(null, { status: 204 }),
    });
    await httpMessagingService.sendMessage({
      conversationId: CV,
      body: 'Hello',
      attempt: 0,
      clearDraft: true,
    });
    expect(requests.map((request) => `${request.method} ${request.path}`)).toEqual([
      `POST /conversations/${CV}/messages`,
      `PATCH /conversations/${CV}`,
    ]);
    expect(requests[1]?.body).toEqual({ draft: '' });
  });

  it('surfaces a read-only thread’s 409 to the screen', async () => {
    stubApi({
      [`POST /conversations/${CV}/messages`]: () =>
        json({ message: 'This conversation is read-only', code: 'conflict' }, 409),
    });
    await expect(
      httpMessagingService.sendMessage({ conversationId: CV, body: 'Hi', attempt: 0 }),
    ).rejects.toMatchObject({ kind: 'conflict' });
  });

  it('marks a thread read up to its newest message', async () => {
    const { requests } = stubApi({
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [messageView(MSG_NEW, DOC, 'Latest', '2026-12-01T10:05:00.000Z')],
          nextCursor: null,
        }),
      [`POST /conversations/${CV}/read`]: () => envelope({ receipted: 1 }),
    });
    await httpMessagingService.markConversationRead(CV);
    expect(requests[1]).toMatchObject({ method: 'POST', body: { messageId: MSG_NEW } });
  });

  it('surfaces a refused body’s 422 as a validation error', async () => {
    stubApi({
      [`POST /conversations/${CV}/messages`]: () =>
        json(
          { message: 'Validation failed', code: 'validation', fieldErrors: { body: ['Too long'] } },
          422,
        ),
    });
    await expect(
      httpMessagingService.sendMessage({ conversationId: CV, body: 'x', attempt: 0 }),
    ).rejects.toMatchObject({ kind: 'validation' });
  });

  it('sends no read receipt for an empty thread', async () => {
    const { requests } = stubApi({
      [`GET /conversations/${CV}/messages`]: () => envelope({ items: [], nextCursor: null }),
    });
    await httpMessagingService.markConversationRead(CV);
    expect(requests.map((request) => request.method)).toEqual(['GET']);
  });

  it('patches per-viewer state, and refuses the unread count the API has no field for', async () => {
    const { requests } = stubApi({
      [`PATCH /conversations/${CV}`]: () => new Response(null, { status: 204 }),
    });
    await httpMessagingService.updateConversation(CV, { starred: true, archived: false });
    expect(requests[0]?.body).toEqual({ starred: true, archived: false });

    await expect(
      httpMessagingService.updateConversation(CV, { unreadCount: 1 }),
    ).rejects.toMatchObject({ code: 'not_connected' });
    expect(requests).toHaveLength(1);
  });

  it('coalesces draft autosaves into one PATCH per pause', async () => {
    vi.useFakeTimers();
    const { requests } = stubApi({
      [`PATCH /conversations/${CV}`]: () => new Response(null, { status: 204 }),
    });
    expect(httpMessagingService.saveDraft(CV, 'Hel')).toBeUndefined();
    httpMessagingService.saveDraft(CV, 'Hello');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(1);
    expect(requests[0]?.body).toEqual({ draft: 'Hello' });
  });

  it('drops a draft still waiting to be saved when the session ends', async () => {
    vi.useFakeTimers();
    const { requests } = stubApi({
      [`PATCH /conversations/${CV}`]: () => new Response(null, { status: 204 }),
    });
    httpMessagingService.saveDraft(CV, 'Typed before sign-out');
    clearSessionMemory();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(requests).toHaveLength(0);
  });
});

describe('httpMessagingService — what the API does not serve', () => {
  it('answers not connected, sending nothing, for the directory and deletion', async () => {
    const { requests } = stubApi({});
    await expect(httpMessagingService.fetchContacts()).rejects.toMatchObject({
      code: 'not_connected',
    });
    await expect(httpMessagingService.deleteConversation(CV)).rejects.toMatchObject({
      code: 'not_connected',
    });
    await expect(httpMessagingService.deliverReply(CV)).resolves.toBeUndefined();
    expect(requests).toHaveLength(0);
  });

  it('declares the controls a live screen must disable', () => {
    expect(httpMessagingService.capabilities).toEqual({
      simulatedReplies: false,
      markUnread: false,
      deleteConversation: false,
      keepsFailedSends: false,
      demoHints: false,
      attachments: true,
    });
  });
});

describe('httpMessagingService — attachments', () => {
  const FILE_ID = '66666666-6666-4666-8666-666666666666';

  function fileView(overrides: Record<string, unknown> = {}) {
    return {
      id: FILE_ID,
      name: 'ecg.pdf',
      sizeKb: 2,
      mimeType: 'application/pdf',
      kind: 'message_attachment',
      checksumSha256: 'abc',
      scanStatus: 'pending',
      uploadedAt: '2026-12-01T10:00:00.000Z',
      ...overrides,
    };
  }

  it('uploads a message attachment as multipart, kind first, and answers it as an attachment', async () => {
    const { requests } = stubApi({ 'POST /files': () => json(envelope(fileView()), 201) });
    const file = new File(['%PDF-1.4 body'], 'ecg.pdf', { type: 'application/pdf' });

    const attachment = await httpMessagingService.uploadAttachment(file);

    expect(attachment).toEqual({ id: FILE_ID, kind: 'file', name: 'ecg.pdf', sizeLabel: '13 B' });
    const form = requests[0]?.body as FormData;
    expect([...form.keys()]).toEqual(['kind', 'file']);
    expect(form.get('kind')).toBe('message_attachment');
    expect((form.get('file') as File).name).toBe('ecg.pdf');
  });

  it('reads an image upload as an image attachment', async () => {
    stubApi({
      'POST /files': () => json(envelope(fileView({ name: 'x.png', mimeType: 'image/png' })), 201),
    });
    const file = new File(['png'], 'x.png', { type: 'image/png' });
    await expect(httpMessagingService.uploadAttachment(file)).resolves.toMatchObject({
      kind: 'image',
    });
  });

  it('passes a refused upload’s 422 through as a validation error', async () => {
    stubApi({
      'POST /files': () =>
        json(
          {
            message: 'This file cannot be uploaded',
            code: 'validation_failed',
            errors: { file: ['Unsupported type'] },
          },
          422,
        ),
    });
    const file = new File(['x'], 'x.pdf', { type: 'application/pdf' });
    await expect(httpMessagingService.uploadAttachment(file)).rejects.toMatchObject({
      kind: 'validation',
    });
  });

  it('sends the uploads’ ids with the message, and no field without any', async () => {
    const { requests } = stubApi({
      [`POST /conversations/${CV}/messages`]: () =>
        json(envelope(messageView(MSG_NEW, ME, 'See attached', '2026-12-01T10:00:00.000Z')), 201),
    });
    await httpMessagingService.sendMessage({
      conversationId: CV,
      body: 'See attached',
      attempt: 0,
      idempotencyKey: 'key-1',
      attachmentIds: [FILE_ID],
    });
    expect(requests[0]?.body).toEqual({ body: 'See attached', attachmentIds: [FILE_ID] });
  });

  it('answers an attachment’s signed link, and refuses one it must not follow', async () => {
    let url = 'https://store.example/ecg.pdf?sig=1';
    const { requests } = stubApi({
      [`GET /attachments/${FILE_ID}/download`]: () => envelope({ url }),
    });
    await expect(httpMessagingService.attachmentDownloadUrl(FILE_ID)).resolves.toBe(url);
    expect(requests[0]?.path).toBe(`/attachments/${FILE_ID}/download`);

    url = 'javascript:alert(1)';
    await expect(httpMessagingService.attachmentDownloadUrl(FILE_ID)).rejects.toMatchObject({
      code: 'malformed_response',
    });
  });

  it('passes the scan gate’s 403 scan_pending through', async () => {
    stubApi({
      [`GET /attachments/${FILE_ID}/download`]: () =>
        json({ message: 'Not yet scanned', code: 'scan_pending' }, 403),
    });
    await expect(httpMessagingService.attachmentDownloadUrl(FILE_ID)).rejects.toMatchObject({
      kind: 'forbidden',
      code: 'scan_pending',
    });
  });
});

describe('httpMessagingService — opening a direct conversation', () => {
  const COLLEAGUE = '77777777-7777-4777-8777-777777777777';

  it('opens the existing direct thread with that account, creating nothing', async () => {
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? paged([]) : paged([conversationView()]),
    });
    await expect(httpMessagingService.openDirectConversation(DOC)).resolves.toBe(CV);
    expect(requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('creates one with POST /conversations under an Idempotency-Key when none exists', async () => {
    const created = '88888888-8888-4888-8888-888888888888';
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived'
          ? paged([])
          : paged([
              conversationView({
                kind: 'group',
                participantIds: [ME, DOC, COLLEAGUE],
                participants: [ME, DOC, COLLEAGUE].map((userId) => ({ userId, self: userId === ME })),
              }),
            ]),
      'POST /conversations': () => json(envelope({ id: created }), 201),
    });
    await expect(httpMessagingService.openDirectConversation(COLLEAGUE)).resolves.toBe(created);
    const post = requests.find((request) => request.method === 'POST');
    expect(post?.body).toEqual({ participantIds: [COLLEAGUE] });
    expect(post?.headers['Idempotency-Key']).toEqual(expect.any(String));
  });
});
