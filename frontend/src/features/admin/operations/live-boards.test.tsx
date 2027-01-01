import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveQueueSection } from './LiveQueueSection';
import { LiveWaitingRoomSection } from './LiveWaitingRoomSection';
import { BOARD_POLL_MS } from './useLiveBoard';

/**
 * #122: an open board stays current, says when it is not, and can be
 * searched, for the receptionist who only reads it.
 */

let role = 'reception';
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast: vi.fn() }),
  useAuth: () => ({ user: { id: 'u1', name: 'Front Desk', role } }),
}));

const LOAD = { timeout: 3_000 };

const queued = (id: string, ticket: string, patientName: string, patientMrn: string) => ({
  id,
  ticket,
  patientMrn,
  patientName,
  reason: '',
  priority: 'routine',
  enqueuedAt: '2026-12-07T09:00:00.000Z',
  waitingMinutes: 12,
  estimatedMinutes: 20,
  roomId: null,
  delayed: false,
});
const LINA = queued('q1', 'A-12', 'Lina Haddad', '••••4821');
const OMAR = queued('q2', 'A-13', 'Omar Said', '••••7730');

const seated = (id: string, patientName: string, area: string, patientMrn = '••••4821') => ({
  id,
  patientMrn,
  patientName,
  appointmentId: null,
  appointmentTime: null,
  checkedInAt: '2026-12-07T09:10:00.000Z',
  waitingMinutes: 15,
  area,
  status: 'waiting',
});

function renderBoard(board: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{board}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const poll = () => act(() => vi.advanceTimersByTimeAsync(BOARD_POLL_MS + 100));

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  act(() => onlineManager.setOnline(true));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  role = 'reception';
});

describe('an open board', () => {
  it('shows a patient who joins the queue without being reloaded', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let rows = [LINA];
    stubApi({ 'GET /administration/queue': () => envelope(rows) });
    renderBoard(<LiveQueueSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);
    expect(screen.getByText(/^Updated at /)).toBeInTheDocument();

    rows = [LINA, OMAR];
    await poll();
    expect(await screen.findByText('Omar Said', {}, LOAD)).toBeInTheDocument();
  });

  it('keeps the last rows and says they may be old when a refresh fails', async () => {
    let failing = false;
    stubApi({
      'GET /administration/waiting-room': () =>
        failing
          ? json({ code: 'server_error' }, 500)
          : envelope([seated('w1', 'Lina Haddad', 'Main')]),
    });
    const user = userEvent.setup();
    renderBoard(<LiveWaitingRoomSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);

    failing = true;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(
      await screen.findByText('This board couldn’t be refreshed', {}, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByText('Lina Haddad')).toBeInTheDocument();

    failing = false;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() =>
      expect(screen.queryByText('This board couldn’t be refreshed')).not.toBeInTheDocument(),
    );
  });

  it('takes the patients off screen and stops asking once the session is refused', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let refused = false;
    const { requests } = stubApi({
      'GET /administration/queue': () =>
        refused ? json({ code: 'insufficient_permission' }, 403) : envelope([LINA]),
    });
    renderBoard(<LiveQueueSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);

    refused = true;
    await poll();
    await waitFor(() => expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument());
    const asked = requests.length;
    await poll();
    await poll();
    expect(requests).toHaveLength(asked);
  });

  it('does not call a board empty that was never answered', async () => {
    const { requests } = stubApi({ 'GET /administration/queue': () => envelope([LINA]) });
    act(() => onlineManager.setOnline(false));
    renderBoard(<LiveQueueSection />);

    expect(await screen.findByText('You’re offline')).toBeInTheDocument();
    expect(screen.queryByText('Nobody is in the queue.')).not.toBeInTheDocument();
    expect(requests).toHaveLength(0);
  });

  it('does not let a read sent before a write bring the row back', async () => {
    role = 'admin';
    let hold = false;
    let answer: () => void = () => undefined;
    stubApi({
      'GET /administration/rooms': () => envelope([]),
      'GET /administration/queue': () =>
        hold
          ? new Promise<Response>((resolve) => {
              answer = () => resolve(json(envelope([LINA, OMAR])));
            })
          : envelope([LINA, OMAR]),
      'POST /administration/queue/q1/advance': () => new Response(null, { status: 204 }),
    });
    const user = userEvent.setup();
    renderBoard(<LiveQueueSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);

    hold = true;
    await user.click(screen.getByRole('button', { name: 'Refresh' }));
    await user.click(screen.getByRole('button', { name: 'Mark ticket A-12 as seen' }));
    await user.click(screen.getByRole('button', { name: 'Mark as seen' }));
    await waitFor(() => expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument());
    await act(async () => {
      answer();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });

    expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument();
    expect(screen.getByText('Omar Said')).toBeInTheDocument();
  });
});

describe('searching a board', () => {
  it('narrows the queue by name, ticket or MRN digits, sending nothing', async () => {
    const { requests } = stubApi({ 'GET /administration/queue': () => envelope([LINA, OMAR]) });
    const user = userEvent.setup();
    renderBoard(<LiveQueueSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);
    const search = screen.getByRole('searchbox', { name: 'Search the queue' });

    for (const typed of ['omar', 'a-13', '7730', '٧٧٣٠']) {
      await user.clear(search);
      await user.type(search, typed);
      expect(screen.getByText('Omar Said')).toBeInTheDocument();
      expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument();
    }
    await user.clear(search);
    await user.type(search, 'nobody');
    expect(screen.getByText('Nobody on this board matches your search.')).toBeInTheDocument();
    expect(requests).toHaveLength(1);
  });

  it('finds a value that is itself written with Arabic digits, typed in either kind', async () => {
    stubApi({
      'GET /administration/queue': () => envelope([LINA, { ...OMAR, patientName: 'مريض ٢٧' }]),
    });
    const user = userEvent.setup();
    renderBoard(<LiveQueueSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);
    const search = screen.getByRole('searchbox', { name: 'Search the queue' });

    for (const typed of ['٢٧', '27']) {
      await user.clear(search);
      await user.type(search, typed);
      expect(screen.getByText('مريض ٢٧')).toBeInTheDocument();
      expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument();
    }
  });

  it('narrows the waiting room by MRN digits, typed in either kind of digit', async () => {
    stubApi({
      'GET /administration/waiting-room': () =>
        envelope([
          seated('w1', 'Lina Haddad', 'Main hall'),
          seated('w2', 'Omar Said', 'Main hall', '••••7730'),
        ]),
    });
    const user = userEvent.setup();
    renderBoard(<LiveWaitingRoomSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);
    const search = screen.getByRole('searchbox', { name: 'Search the waiting room' });

    for (const typed of ['7730', '٧٧٣٠', '۷۷۳۰']) {
      await user.clear(search);
      await user.type(search, typed);
      expect(screen.getByText('Omar Said')).toBeInTheDocument();
      expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument();
    }
  });

  it('narrows the waiting room by area', async () => {
    stubApi({
      'GET /administration/waiting-room': () =>
        envelope([
          seated('w1', 'Lina Haddad', 'Main hall'),
          seated('w2', 'Omar Said', 'Paediatrics'),
        ]),
    });
    const user = userEvent.setup();
    renderBoard(<LiveWaitingRoomSection />);
    await screen.findByText('Lina Haddad', {}, LOAD);
    await user.type(screen.getByRole('searchbox', { name: 'Search the waiting room' }), 'paed');
    expect(screen.getByText('Omar Said')).toBeInTheDocument();
    expect(screen.queryByText('Lina Haddad')).not.toBeInTheDocument();
  });
});
