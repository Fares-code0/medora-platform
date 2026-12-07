import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveWaitingRoomSection } from './LiveWaitingRoomSection';

/**
 * Waiting room live (API section 18, M23.4): the board, its states, and the
 * two admin moves (call, seat) behind a confirmation, including the server's
 * 409 when another operator moved the patient first.
 */

const toast = vi.fn();
let role = 'admin';
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
  useAuth: () => ({ user: { id: 'u1', name: 'Marcus Reed', role } }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function entry(overrides: Record<string, unknown> = {}) {
  return {
    id: 'w1',
    patientMrn: '••••4821',
    patientName: 'Lina Haddad',
    appointmentId: 'a1',
    appointmentTime: '2026-12-07T09:30:00.000Z',
    checkedInAt: '2026-12-07T09:10:00.000Z',
    waitingMinutes: 15,
    area: 'Main waiting area',
    status: 'waiting',
    ...overrides,
  };
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveWaitingRoomSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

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
  vi.unstubAllGlobals();
  toast.mockReset();
  role = 'admin';
});

describe('LiveWaitingRoomSection', () => {
  it('lists the checked-in patients with their server status', async () => {
    stubApi({
      'GET /administration/waiting-room': () =>
        envelope([entry(), entry({ id: 'w2', patientName: 'Omar Said', status: 'called' })]),
    });
    renderSection();

    expect(await screen.findByText('Lina Haddad', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Omar Said')).toBeInTheDocument();
    expect(screen.getAllByText('Main waiting area')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Call the patient in Main waiting area' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Seat the patient in Main waiting area in a room' })).toBeInTheDocument();
  });

  it('says so when nobody is checked in', async () => {
    stubApi({ 'GET /administration/waiting-room': () => envelope([]) });
    renderSection();
    expect(await screen.findByText('Nobody is checked in.', {}, LOAD)).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/waiting-room': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([entry()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Lina Haddad', {}, LOAD)).toBeInTheDocument();
  });

  it('explains a platform-scope refusal', async () => {
    stubApi({
      'GET /administration/waiting-room': () => json({ code: 'hospital_scope_required' }, 403),
    });
    renderSection();
    expect(
      await screen.findByText(/This is a hospital function\./, {}, LOAD),
    ).toBeInTheDocument();
  });

  it('confirms before calling, posts to the call route and shows the server status', async () => {
    const api = stubApi({
      'GET /administration/waiting-room': () => envelope([entry()]),
      'POST /administration/waiting-room/w1/call': () => envelope(entry({ status: 'called' })),
    });
    renderSection();

    await userEvent.click(
      await screen.findByRole('button', { name: 'Call the patient in Main waiting area' }, LOAD),
    );
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Call patient' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Patient called' }),
    );
    // Called now: the board offers Seat, not Call.
    expect(
      await screen.findByRole('button', { name: 'Seat the patient in Main waiting area in a room' }),
    ).toBeInTheDocument();
    expect(api.requests.filter((request) => request.method === 'POST')).toHaveLength(1);
  });

  it('confirms before seating and posts to the seat route', async () => {
    const api = stubApi({
      'GET /administration/waiting-room': () => envelope([entry({ status: 'called' })]),
      'POST /administration/waiting-room/w1/seat': () => envelope(entry({ status: 'in-room' })),
    });
    renderSection();

    await userEvent.click(
      await screen.findByRole(
        'button',
        { name: 'Seat the patient in Main waiting area in a room' },
        LOAD,
      ),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Seat in room' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Patient seated' }),
    );
    expect(api.requests.some((request) => request.path.endsWith('/w1/seat'))).toBe(true);
  });

  it('reports the server 409 and re-reads the board when another operator moved the patient', async () => {
    let reads = 0;
    const api = stubApi({
      'GET /administration/waiting-room': () => {
        reads += 1;
        return envelope([entry({ status: reads === 1 ? 'waiting' : 'called' })]);
      },
      'POST /administration/waiting-room/w1/call': () =>
        json(
          {
            code: 'invalid_status_transition',
            detail: 'This patient was moved by someone else. Reload the waiting room.',
          },
          409,
        ),
    });
    renderSection();

    await userEvent.click(
      await screen.findByRole('button', { name: 'Call the patient in Main waiting area' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Call patient' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Couldn’t update the patient',
        description: 'This patient was moved by someone else. Reload the waiting room.',
      }),
    );
    expect(
      await screen.findByRole('button', { name: 'Seat the patient in Main waiting area in a room' }),
    ).toBeInTheDocument();
    expect(api.requests.filter((request) => request.method === 'GET').length).toBeGreaterThan(1);
  });

  it('offers reception no move control', async () => {
    role = 'reception';
    stubApi({ 'GET /administration/waiting-room': () => envelope([entry()]) });
    renderSection();
    await screen.findByText('Lina Haddad', {}, LOAD);
    expect(screen.queryByRole('button', { name: /Call the patient/ })).not.toBeInTheDocument();
  });
});
