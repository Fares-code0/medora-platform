import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { clearSessionMemory } from '@/api/session-memory';
import type * as Providers from '@/app/providers';
import { AppProviders } from '@/app/providers';
import { useInternalLinkNavigation } from '@/hooks/useInternalLinkNavigation';
import type { Locale } from '@/i18n';
import { loadCatalogue } from '@/i18n/messages';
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

/** The session names the account by its public id; the messaging API by its uuid (`ME`). */
const SESSION_ID = 'usr_4f1c2a9b7d3e';
const ME = '11111111-1111-4111-8111-111111111111';
const DOC = '22222222-2222-4222-8222-222222222222';
const CV = '33333333-3333-4333-8333-333333333333';

vi.mock('@/app/providers', async (importOriginal) => {
  const actual: typeof Providers = await importOriginal();
  return {
    ...actual,
    useAuth: () => ({ user: { id: SESSION_ID, name: 'Dr. Me', email: 'me@medora.health' } }),
  };
});

// Each wait stays well inside the per-test budget below, so a slow run fails
// on the wait that stalled, not on the test's own timeout.
const LOAD = { timeout: 3_000 };
const TEST_BUDGET = { timeout: 15_000 };

function conversation() {
  return {
    id: CV,
    kind: 'direct',
    topic: 'Cardiology referral',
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
    lastMessage: {
      id: 'm-2',
      authorId: DOC,
      mine: false,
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
    mine: authorId === ME,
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

beforeAll(() => {
  // jsdom has no <dialog> modal API; the edit dialog's Modal needs one.
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  // Drafts and unconfirmed sends are held for the session, not the page.
  clearSessionMemory();
  vi.unstubAllGlobals();
  window.localStorage.clear();
});

function renderThread(search = '') {
  return render(
    <MemoryRouter initialEntries={[`${routes.doctor.conversation(CV)}${search}`]}>
      <AppProviders>
        <Routes>
          <Route path={`${routes.doctor.messages}/:conversationId`} element={<MessagesPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

describe('MessagesPage — live', TEST_BUDGET, () => {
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

  it('knows the signed-in doctor’s own messages by the server’s word, not by their id', async () => {
    const mine = {
      ...conversation(),
      lastMessage: {
        id: 'm-1',
        authorId: ME,
        mine: true,
        body: 'ECG attached',
        sentAt: '2026-12-01T10:05:00.000Z',
      },
    };
    stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([mine]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [message('m-1', ME, 'ECG attached'), message('m-2', DOC, 'Thanks, received')],
          nextCursor: null,
        }),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    renderThread('?folder=sent');

    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    expect(await within(timeline).findByText('ECG attached', undefined, LOAD)).toBeVisible();
    // One delivery tick, and one bubble (the other person's) that names an author.
    expect(within(timeline).getAllByText('Read')).toHaveLength(1);
    expect(within(timeline).getAllByText('Unknown')).toHaveLength(1);
    // The doctor and one other person.
    expect(screen.getByText('2 participants')).toBeInTheDocument();
    // The thread is in "Sent", and its preview is the doctor's own words.
    expect(screen.getByText('You: ECG attached')).toBeInTheDocument();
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

  it('uploads a picked file and sends its id with the message, once', async () => {
    const FILE_ID = '66666666-6666-4666-8666-666666666666';
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () => envelope({ items: [], nextCursor: null }),
      'POST /files': () =>
        json(
          envelope({
            id: FILE_ID,
            name: 'ecg.pdf',
            sizeKb: 1,
            mimeType: 'application/pdf',
            kind: 'message_attachment',
            checksumSha256: 'abc',
            scanStatus: 'pending',
            uploadedAt: '2026-12-01T10:00:00.000Z',
          }),
          201,
        ),
      [`POST /conversations/${CV}/messages`]: () =>
        json(envelope(message('m-3', ME, 'ECG attached')), 201),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup();
    renderThread();

    await screen.findByRole('button', { name: 'Attach a file' }, LOAD);
    const file = new File(['%PDF-1.4'], 'ecg.pdf', { type: 'application/pdf' });
    await user.upload(screen.getByTestId('attachment-input'), file);

    const list = await screen.findByRole('list', { name: 'Attachments to send' });
    expect(await within(list).findByText('8 B', undefined, LOAD)).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'ECG attached');
    const sendButton = screen.getByRole('button', { name: 'Send message' });
    await user.dblClick(sendButton);

    await waitFor(() =>
      expect(screen.queryByRole('list', { name: 'Attachments to send' })).not.toBeInTheDocument(),
    );
    const sends = requests.filter(
      (request: StubbedRequest) => request.method === 'POST' && request.path.endsWith('/messages'),
    );
    expect(sends).toHaveLength(1);
    expect(sends[0]?.body).toEqual({ body: 'ECG attached', attachmentIds: [FILE_ID] });
    const upload = requests.find((request: StubbedRequest) => request.path === '/files');
    expect((upload?.body as FormData).get('kind')).toBe('message_attachment');
  });

  it('refuses a file type the server would refuse, and blocks the send while an upload failed', async () => {
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () => envelope({ items: [], nextCursor: null }),
      'POST /files': () => json({ message: 'Storage unavailable', code: 'service_unavailable' }, 503),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup({ applyAccept: false });
    renderThread();
    await screen.findByRole('button', { name: 'Attach a file' }, LOAD);

    await user.upload(
      screen.getByTestId('attachment-input'),
      new File(['MZ'], 'setup.exe', { type: 'application/x-msdownload' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'setup.exe isn’t a supported file type.',
    );
    expect(requests.some((request: StubbedRequest) => request.path === '/files')).toBe(false);

    await user.upload(
      screen.getByTestId('attachment-input'),
      new File(['%PDF'], 'ecg.pdf', { type: 'application/pdf' }),
    );
    expect(
      await screen.findByText(
        'File storage isn’t available right now. Try again later.',
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'ECG');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();

    await user.click(screen.getByRole('button', { name: 'Remove ecg.pdf' }));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('downloads an attachment through its signed link, and says when the scan has not cleared it', async () => {
    const ATT = '99999999-9999-4999-8999-999999999999';
    let scanned = false;
    stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({
          items: [
            {
              ...message('m-2', DOC, 'Report attached'),
              attachments: [
                { id: ATT, name: 'report.pdf', kind: 'file', sizeBytes: 2048, scannedAt: null },
              ],
            },
          ],
          nextCursor: null,
        }),
      [`GET /attachments/${ATT}/download`]: () =>
        scanned
          ? envelope({ url: 'https://store.example/report.pdf?sig=1' })
          : json({ message: 'Not yet scanned', code: 'scan_pending' }, 403),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined);
    const user = userEvent.setup();
    renderThread();

    const download = await screen.findByRole('button', { name: 'Download report.pdf' }, LOAD);
    await user.click(download);
    expect(
      await screen.findByText(/still being checked for malware/, undefined, LOAD),
    ).toBeInTheDocument();
    expect(click).not.toHaveBeenCalled();

    scanned = true;
    await user.click(screen.getByRole('button', { name: 'Download report.pdf' }));
    await waitFor(() => expect(click).toHaveBeenCalledTimes(1));
    const anchor = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(anchor.href).toBe('https://store.example/report.pdf?sig=1');
    expect(anchor.download).toBe('report.pdf');
    click.mockRestore();
  });

  it.each([
    ['en', 'With a patient', /^The patient reads this conversation/, 'Attach a file'],
    ['ar', 'مع مريض', /^المريض يقرأ هذه المحادثة/, 'إرفاق ملف'],
  ])(
    'says in words that a thread is with a patient, and offers no attachment there (%s)',
    async (locale, label, notice, attach) => {
      window.localStorage.setItem('medora.locale', JSON.stringify(locale));
      await loadCatalogue(locale as Locale);
      const careThread = { ...conversation(), withPatient: true, patientId: 'p-1' };
      stubApi({
        'GET /conversations': (request) =>
          request.query.get('folder') === 'archived'
            ? page([])
            : page([
                careThread,
                { ...conversation(), id: 'cv-colleague', topic: 'Colleague thread' },
              ]),
        [`GET /conversations/${CV}/messages`]: () =>
          envelope({ items: [message('m-2', DOC, 'Thanks, received')], nextCursor: null }),
      });

      renderThread();

      expect(await screen.findByText(notice, {}, LOAD)).toBeInTheDocument();
      // The list names it in the row's own link, and only there.
      const [careRow, colleagueRow] = screen.getAllByRole('listitem');
      expect(within(careRow!).getByRole('link', { name: new RegExp(label) })).toBeInTheDocument();
      expect(within(colleagueRow!).queryByText(label)).not.toBeInTheDocument();
      // Once in the list, once in the thread's header.
      expect(screen.getAllByText(label)).toHaveLength(2);
      expect(screen.queryByRole('button', { name: attach })).not.toBeInTheDocument();
      expect(screen.queryByTestId('attachment-input')).not.toBeInTheDocument();
    },
  );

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

/** The shell's in-app link handling, which turns a row's `href` into a route change. */
function LinkNavigation() {
  useInternalLinkNavigation();
  return null;
}

function renderInbox(path: string = routes.doctor.messages) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AppProviders>
        <LinkNavigation />
        <Routes>
          <Route path={routes.doctor.messages} element={<MessagesPage />} />
          <Route path={`${routes.doctor.messages}/:conversationId`} element={<MessagesPage />} />
        </Routes>
      </AppProviders>
    </MemoryRouter>,
  );
}

const OTHER = '66666666-6666-4666-8666-666666666666';

describe('MessagesPage — live, end to end', TEST_BUDGET, () => {
  it('lists the server’s conversations, opens one, and sends into it', async () => {
    const { requests, unmatched } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({ items: [message('m-2', DOC, 'Thanks, received')], nextCursor: null }),
      [`POST /conversations/${CV}/messages`]: () =>
        json(envelope(message('m-3', ME, 'On my way')), 201),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup();
    renderInbox();

    // Nothing is fetched for a thread before one is opened.
    const row = await screen.findByRole('listitem', undefined, LOAD);
    expect(row).toHaveTextContent('Cardiology referral');
    expect(requests.some((request) => request.path.endsWith('/messages'))).toBe(false);

    await user.click(within(row).getByRole('link'));
    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    expect(await within(timeline).findByText('Thanks, received', undefined, LOAD)).toBeVisible();

    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'On my way{Enter}');
    await waitFor(() =>
      expect(
        requests.filter(
          (request) => request.method === 'POST' && request.path.endsWith('/messages'),
        ),
      ).toHaveLength(1),
    );
    const send = requests.find((request) => request.method === 'POST');
    expect(send?.path).toBe(`/conversations/${CV}/messages`);
    expect(send?.body).toEqual({ body: 'On my way' });
    expect(send?.headers['Idempotency-Key']).toEqual(expect.any(String));
    expect(screen.queryByText('Not delivered')).not.toBeInTheDocument();
    expect(unmatched).toEqual([]);
  });

  it('shows an id outside the caller’s list as not found, without asking for its thread', async () => {
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({ items: [message('m-2', DOC, 'Thanks, received')], nextCursor: null }),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    renderInbox(routes.doctor.conversation(OTHER));

    expect(await screen.findByText('Conversation not found', undefined, LOAD)).toBeVisible();
    expect(screen.queryByLabelText(/Messages with/)).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Message' })).not.toBeInTheDocument();
    // No thread was read — neither the unknown id nor the listed one.
    expect(requests.some((request) => request.path.endsWith('/messages'))).toBe(false);
  });

  it('shows a thread the server answers 404 as not available, with no other thread’s data', async () => {
    const other = {
      ...conversation(),
      id: OTHER,
      topic: 'Ward round',
      lastMessage: null,
    };
    const { requests } = stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation(), other]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({ items: [message('m-2', DOC, 'Private thread body')], nextCursor: null }),
      [`GET /conversations/${OTHER}/messages`]: () =>
        json({ message: 'Conversation not found', code: 'not_found' }, 404),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    renderInbox(routes.doctor.conversation(OTHER));

    expect(
      await screen.findByText('This conversation isn’t available', undefined, LOAD),
    ).toBeVisible();
    const timeline = screen.getByLabelText(/Messages with/);
    expect(within(timeline).queryByText('Private thread body')).not.toBeInTheDocument();
    expect(within(timeline).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
    // Only the refused id was asked for — once; a 404 is not retried.
    const threadReads = requests.filter((request) => request.path.endsWith('/messages'));
    expect(threadReads.map((request) => request.path)).toEqual([
      `/conversations/${OTHER}/messages`,
    ]);
  });

  it('drops what a thread showed once a later read of it is refused', async () => {
    let threadReads = 0;
    stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () => {
        threadReads += 1;
        return threadReads === 1
          ? envelope({ items: [message('m-2', DOC, 'Private thread body')], nextCursor: null })
          : json({ message: 'Conversation not found', code: 'not_found' }, 404);
      },
      [`POST /conversations/${CV}/messages`]: () =>
        json(envelope(message('m-3', ME, 'On my way')), 201),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup();
    renderThread();

    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    expect(await within(timeline).findByText('Private thread body', undefined, LOAD)).toBeVisible();

    // The send's settle refetches the thread; this time the server refuses it.
    await user.type(screen.getByRole('textbox', { name: 'Message' }), 'On my way{Enter}');

    expect(
      await screen.findByText('This conversation isn’t available', undefined, LOAD),
    ).toBeVisible();
    expect(screen.queryByText('Private thread body')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Message' })).toBeDisabled();
  });

  it('says messaging is not available to an account the server answers 403', async () => {
    stubApi({
      'GET /conversations': () => json({ message: 'Forbidden', code: 'forbidden' }, 403),
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    renderInbox();

    expect(
      await screen.findByText('Messaging isn’t available for your account', undefined, LOAD),
    ).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('treats a retry the server already applied as sent, not as a second failure', async () => {
    let attempts = 0;
    stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () => envelope({ items: [], nextCursor: null }),
      [`POST /conversations/${CV}/messages`]: () => {
        attempts += 1;
        return attempts === 1
          ? json({ message: 'Upstream failed', code: 'server_error', ref: 'r1' }, 500)
          : json(
              {
                message: 'The request with this Idempotency-Key was already applied',
                code: 'idempotency_request_committed',
              },
              409,
            );
      },
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    const user = userEvent.setup();
    renderThread();

    await user.type(
      await screen.findByRole('textbox', { name: 'Message' }, LOAD),
      'Follow-up at 3{Enter}',
    );
    expect(await screen.findByText('Not delivered', undefined, LOAD)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry sending message' }));
    await waitFor(() => expect(screen.queryByText('Not delivered')).not.toBeInTheDocument());
    expect(attempts).toBe(2);
  });

  it('marks an open thread read again when the server reports a new reply in it', async () => {
    let listCalls = 0;
    const reads: string[] = [];
    stubApi({
      'GET /conversations': (request) => {
        if (request.query.get('folder') === 'archived') return page([]);
        listCalls += 1;
        // Read once → a reply lands (new activity, unread again) → read again → clear.
        const state =
          reads.length === 0
            ? { unreadCount: 1, lastActivityAt: '2026-12-01T10:05:00.000Z' }
            : reads.length === 1
              ? { unreadCount: 1, lastActivityAt: '2026-12-01T10:06:00.000Z' }
              : { unreadCount: 0, lastActivityAt: '2026-12-01T10:06:00.000Z' };
        return page([{ ...conversation(), ...state }]);
      },
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({ items: [message('m-2', DOC, 'Thanks, received')], nextCursor: null }),
      [`POST /conversations/${CV}/read`]: (request) => {
        reads.push(String((request.body as { messageId: string }).messageId));
        return envelope({ receipted: 1 });
      },
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
    renderThread();

    await waitFor(() => expect(reads).toHaveLength(2), LOAD);
    expect(reads).toEqual(['m-2', 'm-2']);
    expect(listCalls).toBeGreaterThanOrEqual(3);
  });
});

describe('MessagesPage — editing a sent message', TEST_BUDGET, () => {
  const RECENT = new Date(Date.now() - 60_000).toISOString();
  const thread = (editedBody?: string) => [
    { ...message('m-theirs', DOC, 'Thanks, received'), sentAt: RECENT },
    {
      ...message('m-mine', ME, editedBody ?? 'ECG attched'),
      sentAt: RECENT,
      editedAt: editedBody === undefined ? null : new Date().toISOString(),
    },
    { ...message('m-old', ME, 'Older note'), sentAt: '2026-12-01T10:00:00.000Z' },
  ];

  function stubThread(patch: (request: StubbedRequest) => unknown, edited: () => boolean) {
    return stubApi({
      'GET /conversations': (request) =>
        request.query.get('folder') === 'archived' ? page([]) : page([conversation()]),
      [`GET /conversations/${CV}/messages`]: () =>
        envelope({ items: edited() ? thread('ECG attached').reverse() : thread().reverse(), nextCursor: null }),
      [`PATCH /conversations/${CV}/messages/m-mine`]: patch,
      'GET /notifications/badge-counts': () => envelope({ notifications: 0, messages: 0 }),
    });
  }

  it('edits an own recent message once, then shows the new body and Edited', async () => {
    let done = false;
    const { requests } = stubThread(() => {
      done = true;
      return envelope({ ...message('m-mine', ME, 'ECG attached'), editedAt: new Date().toISOString() });
    }, () => done);
    const user = userEvent.setup();
    renderThread();

    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    expect(await within(timeline).findByText('ECG attched', undefined, LOAD)).toBeVisible();
    // Only the one own, in-window message offers Edit.
    expect(screen.getAllByRole('button', { name: 'Edit message' })).toHaveLength(1);

    await user.click(screen.getByRole('button', { name: 'Edit message' }));
    const field = await screen.findByRole('textbox', { name: 'Your message' }, LOAD);
    await user.clear(field);
    await user.type(field, 'ECG attached{Enter}');

    expect(await within(timeline).findByText('ECG attached', undefined, LOAD)).toBeVisible();
    expect(within(timeline).getByText(/Edited/)).toBeVisible();
    expect(requests.filter((r) => r.method === 'PATCH')).toHaveLength(1);
    expect(requests.find((r) => r.method === 'PATCH')?.body).toEqual({ body: 'ECG attached' });
  });

  it('says the window has passed on a 409 and keeps the original body', async () => {
    stubThread(
      () => json({ message: 'The five-minute edit window has passed', code: 'conflict' }, 409),
      () => false,
    );
    const user = userEvent.setup();
    renderThread();

    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    await within(timeline).findByText('ECG attched', undefined, LOAD);
    await user.click(screen.getByRole('button', { name: 'Edit message' }));
    const field = await screen.findByRole('textbox', { name: 'Your message' }, LOAD);
    await user.clear(field);
    await user.type(field, 'ECG attached{Enter}');

    expect(await screen.findByText(/The edit window has passed/, undefined, LOAD)).toBeVisible();
    expect(within(timeline).getByText('ECG attched')).toBeVisible();
    expect(within(timeline).queryByText('ECG attached')).not.toBeInTheDocument();
  });

  it('says the conversation is read-only when it closed during the edit', async () => {
    stubThread(
      () => json({ message: 'This conversation is closed', code: 'conversation_closed' }, 409),
      () => false,
    );
    const user = userEvent.setup();
    renderThread();

    const timeline = await screen.findByLabelText(/Messages with/, undefined, LOAD);
    await within(timeline).findByText('ECG attched', undefined, LOAD);
    await user.click(screen.getByRole('button', { name: 'Edit message' }));
    const field = await screen.findByRole('textbox', { name: 'Your message' }, LOAD);
    await user.clear(field);
    await user.type(field, 'ECG attached{Enter}');

    expect(await within(screen.getByRole('dialog')).findByText(/This conversation is read-only/, undefined, LOAD)).toBeVisible();
    expect(within(timeline).getByText('ECG attched')).toBeVisible();
    expect(within(timeline).queryByText('ECG attached')).not.toBeInTheDocument();
  });
});
