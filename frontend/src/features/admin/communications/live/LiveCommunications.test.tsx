import type { ReactNode } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { clearSessionMemory } from '@/api/session-memory';
import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveCommunicationsSection } from './LiveCommunicationsSection';
import { LiveConversationViewerPage } from './LiveConversationViewerPage';

/**
 * Communication Monitoring live (API §9.11): metadata table, flags queue with
 * a mandatory note, the second-admin approval, and the viewer's grant flow —
 * loading, empty, error with retry, refusals, success feedback.
 */

const toast = vi.fn();
let adminId = 'admin-1';
vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: adminId, name: 'Admin', email: 'a@medora.health' } }),
  useCan: () => () => true,
  useToast: () => ({ toast }),
}));

const CV = '33333333-3333-4333-8333-333333333333';
const REQ = '66666666-6666-4666-8666-666666666666';
const LOAD = { timeout: 5_000 };

const row = {
  id: CV,
  kind: 'DIRECT',
  topic: null,
  patientMrn: 'MRN-•••42',
  participantCount: 2,
  messageCount: 7,
  readOnly: false,
  lastActivityAt: '2026-12-01T10:00:00.000Z',
};

const openFlag = {
  id: 'f1',
  messageId: 'm1',
  category: 'emergency_language',
  source: 'auto',
  excerpt: 'chest pain since this morning',
  status: 'open',
  resolution: null,
  resolutionNote: null,
  createdAt: '2026-12-01T10:00:00.000Z',
  resolvedAt: null,
};

function renderAt(path: string, element: ReactNode, route: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path={route} element={element} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const renderSection = () =>
  renderAt('/admin/communications', <LiveCommunicationsSection />, '/admin/communications');
const renderViewer = () =>
  renderAt(
    `/admin/communications/${CV}`,
    <LiveConversationViewerPage />,
    '/admin/communications/:conversationId',
  );

beforeAll(() => {
  // jsdom has no <dialog> modal API; the Modal primitive needs one.
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  vi.unstubAllGlobals();
  toast.mockReset();
  adminId = 'admin-1';
  window.sessionStorage.clear();
});

describe('LiveCommunicationsSection', () => {
  it('lists conversation metadata — masked MRN, counts, a link to the viewer', async () => {
    stubApi({
      'GET /admin/conversations': () => pageOf([row]),
      'GET /admin/message-flags': () => pageOf([]),
    });
    renderSection();
    expect(await screen.findByText('MRN-•••42', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Direct conversation')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open conversation 33333333/ })).toHaveAttribute(
      'href',
      `/admin/communications/${CV}`,
    );
    expect(await screen.findByText('No flags in this view')).toBeInTheDocument();
  });

  it('says when there are no conversations, and offers Retry on a failed load', async () => {
    let calls = 0;
    stubApi({
      'GET /admin/conversations': () => {
        calls += 1;
        return calls === 1
          ? json({ message: 'boom', code: 'internal', ref: 'r' }, 500)
          : pageOf([]);
      },
      'GET /admin/message-flags': () => pageOf([]),
    });
    const user = userEvent.setup();
    renderSection();
    await user.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('No conversations', undefined, LOAD)).toBeInTheDocument();
  });

  it('resolves a flag only with a note, then refreshes the queue', async () => {
    let resolved = false;
    const { requests } = stubApi({
      'GET /admin/conversations': () => pageOf([]),
      'GET /admin/message-flags': () => pageOf(resolved ? [] : [openFlag]),
      'POST /admin/message-flags/f1/resolve': () => {
        resolved = true;
        return json(envelope({ id: 'f1', status: 'resolved', resolution: 'dismissed' }), 201);
      },
    });
    const user = userEvent.setup();
    renderSection();

    expect(await screen.findByText('chest pain since this morning', undefined, LOAD)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Resolve flag' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve flag' }));
    expect(await within(dialog).findByText('Write at least 5 characters.')).toBeInTheDocument();
    expect(requests.some((request) => request.method === 'POST')).toBe(false);

    await user.type(within(dialog).getByRole('textbox', { name: 'Note' }), 'False positive');
    await user.click(within(dialog).getByRole('button', { name: 'Resolve flag' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'Flag resolved' })),
    );
    expect(requests.find((request) => request.method === 'POST')?.body).toEqual({
      resolution: 'dismissed',
      note: 'False positive',
    });
    expect(await screen.findByText('No flags in this view', undefined, LOAD)).toBeInTheDocument();
  });

  it('explains a refused self-approval', async () => {
    stubApi({
      'GET /admin/conversations': () => pageOf([]),
      'GET /admin/message-flags': () => pageOf([]),
      [`POST /admin/conversations/access-requests/${REQ}/approve`]: () =>
        json(
          { message: 'An access request cannot be approved by its requester', code: 'forbidden' },
          403,
        ),
    });
    const user = userEvent.setup();
    renderSection();
    await user.type(await screen.findByRole('textbox', { name: 'Request ID' }, LOAD), REQ);
    await user.click(screen.getByRole('button', { name: 'Approve request' }));
    expect(
      await screen.findByText(
        /cannot be approved by the administrator who made it/,
        undefined,
        LOAD,
      ),
    ).toBeInTheDocument();
  });
});

describe('LiveConversationViewerPage', () => {
  it('asks for a justified, password-proven request when no grant exists, then waits for approval', async () => {
    const { requests } = stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        json({ message: 'needs a grant', code: 'grant_required' }, 403),
      [`POST /admin/conversations/${CV}/access-request`]: () =>
        json(
          envelope({
            id: REQ,
            conversationId: CV,
            justificationCategory: 'complaint',
            status: 'pending',
            accessRef: 'CAR-ABC-123',
            grantedAt: null,
            expiresAt: null,
          }),
          201,
        ),
    });
    const user = userEvent.setup();
    renderViewer();

    expect(
      await screen.findByText('Request access to this conversation', undefined, LOAD),
    ).toBeInTheDocument();
    // No message text anywhere before a grant.
    expect(screen.queryByText('Conversation content')).not.toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Reason' }), 'short');
    await user.type(screen.getByLabelText('Your password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Request access' }));
    expect(await screen.findByText('Write at least 10 characters.')).toBeInTheDocument();

    await user.type(screen.getByRole('textbox', { name: 'Reason' }), ' — complaint #412 follow-up');
    await user.click(screen.getByRole('button', { name: 'Request access' }));

    expect(
      await screen.findByText('Waiting for a second administrator', undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText(REQ)).toBeInTheDocument();
    expect(requests.find((request) => request.method === 'POST')?.body).toEqual({
      justificationCategory: 'complaint',
      reason: 'short — complaint #412 follow-up',
      password: 'secret',
    });
  });

  it('keeps a request for the administrator who made it, for their session only', async () => {
    stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        json({ message: 'needs a grant', code: 'grant_required' }, 403),
      [`POST /admin/conversations/${CV}/access-request`]: () =>
        json(
          envelope({
            id: REQ,
            conversationId: CV,
            justificationCategory: 'complaint',
            status: 'pending',
            accessRef: 'CAR-ABC-123',
            grantedAt: null,
            expiresAt: null,
          }),
          201,
        ),
    });
    const user = userEvent.setup();
    const waiting = () => screen.findByText('Waiting for a second administrator', undefined, LOAD);
    const asking = () => screen.findByText('Request access to this conversation', undefined, LOAD);
    const first = renderViewer();
    await user.type(await screen.findByRole('textbox', { name: 'Reason' }, LOAD), 'Quality audit');
    await user.type(screen.getByLabelText('Your password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Request access' }));
    await waiting();
    first.unmount();

    // Opened again by the same administrator, whose permissions have changed.
    clearSessionMemory({ sameAccount: true });
    const second = renderViewer();
    await waiting();
    second.unmount();

    adminId = 'admin-2';
    const third = renderViewer();
    await asking();
    expect(screen.queryByText(REQ)).not.toBeInTheDocument();
    third.unmount();

    clearSessionMemory();
    expect(window.sessionStorage).toHaveLength(0);
    adminId = 'admin-1';
    renderViewer();
    await asking();
  });

  it('says plainly when the password was wrong, and when grants are not configured', async () => {
    let answer = 401;
    stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        json({ message: 'needs a grant', code: 'grant_required' }, 403),
      [`POST /admin/conversations/${CV}/access-request`]: () =>
        answer === 401
          ? json({ message: 'Invalid credentials', code: 'invalid_credentials' }, 401)
          : json({ message: 'not configured', code: 'service_unavailable', ref: 'r' }, 503),
    });
    const user = userEvent.setup();
    renderViewer();

    await user.type(
      await screen.findByRole('textbox', { name: 'Reason' }, LOAD),
      'Quality audit of reply times',
    );
    await user.type(screen.getByLabelText('Your password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Request access' }));
    expect(await screen.findByText(/That password is incorrect/, undefined, LOAD)).toBeVisible();

    answer = 503;
    await user.type(screen.getByLabelText('Your password'), 'right');
    await user.click(screen.getByRole('button', { name: 'Request access' }));
    expect(
      await screen.findByText(/Content-access grants are not configured/, undefined, LOAD),
    ).toBeVisible();
  });

  it('renders content under an active grant, watermarked and read-only', async () => {
    stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        envelope({
          accessRef: 'CAR-ABC-123',
          readOnly: true,
          watermark: 'Medora · CAR-ABC-123 · admin-1',
          expiresAt: '2026-12-01T11:00:00.000Z',
          messages: [
            {
              id: 'm1',
              authorId: '22222222-2222-4222-8222-222222222222',
              body: 'Please call the ward',
              sentAt: '2026-12-01T10:00:00.000Z',
              editedAt: null,
            },
          ],
        }),
    });
    renderViewer();
    expect(await screen.findByText('Please call the ward', undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByTestId('watermark')).toHaveTextContent('CAR-ABC-123');
    expect(screen.getByText('This read is audited')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('answers an unknown conversation with the not-found state', async () => {
    stubApi({
      [`GET /admin/conversations/${CV}/content`]: () =>
        json({ message: 'Conversation not found', code: 'not_found' }, 404),
    });
    renderViewer();
    expect(await screen.findByRole('button', { name: /retry/i }, LOAD)).toBeInTheDocument();
    expect(screen.queryByText('Request access to this conversation')).not.toBeInTheDocument();
  });
});
