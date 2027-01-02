import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import { MOCK_PASSWORD } from '@/features/auth/mock/users';
import type { DoctorNotification } from '@/features/doctor/notifications/model/types';
import { notificationService } from '@/features/doctor/notifications/service';
import { routes } from '@/routes';

import { appRoutes } from './index';

/**
 * The notice reception gets when a doctor leaves, in the web application: every
 * appointment of it can be read, from the bell and from the Notifications page,
 * also once newer notices have pushed it out of the bell and after it was
 * archived. Through the real routes, with only the notices invented.
 */

const ROUTE_MS = 10_000;
vi.setConfig({ testTimeout: 3 * ROUTE_MS });

const LINES = Array.from(
  { length: 14 },
  (_, index) => `${String(index + 1)}. APT-${String(7001 + index)} · 4 Jan 2027, 09:00 · scheduled`,
);
const BODY = [
  'Dr Rana Idris no longer works at your hospital. 14 appointments still have this doctor.',
  'To come (14): assign another doctor to each, or cancel it.',
  ...LINES,
  'Times are in Asia/Baghdad. Search the appointments for a reference to open it.',
].join('\n');

const notice = (id: string, over: Partial<DoctorNotification>): DoctorNotification => ({
  id,
  title: `Other notice ${id}`,
  body: 'Something else.',
  category: 'appointments',
  priority: 'normal',
  kind: 'update',
  sender: 'Medora',
  createdAt: '2027-01-02T10:00:00.000Z',
  read: true,
  archived: false,
  favorite: false,
  pinned: false,
  related: {
    patientId: null,
    patientName: null,
    recordId: null,
    labId: null,
    prescriptionId: null,
    appointmentId: null,
  },
  ...over,
});
const DEPARTURE = notice('departure', {
  title: 'A doctor has left',
  body: BODY,
  priority: 'important',
  read: false,
  createdAt: '2027-01-02T08:00:00.000Z',
});

let inbox: DoctorNotification[] = [];
const active = () => inbox.filter((row) => !row.archived);

beforeEach(() => {
  vi.spyOn(notificationService, 'fetchNotifications').mockImplementation(() => Promise.resolve(inbox));
  vi.spyOn(notificationService, 'fetchRecent').mockImplementation((limit) =>
    Promise.resolve(active().slice(0, limit)),
  );
  vi.spyOn(notificationService, 'fetchBadgeCounts').mockImplementation(() =>
    Promise.resolve({ notifications: active().filter((row) => !row.read).length, messages: 0 }),
  );
  vi.spyOn(notificationService, 'updateNotifications').mockImplementation((ids, patch) => {
    inbox = inbox.map((row) => (ids.includes(row.id) ? { ...row, ...patch } : row));
    return Promise.resolve();
  });
});

beforeAll(() => {
  // As in `staff-workspaces.test.tsx`: jsdom's AbortSignal and Node's Request disagree.
  vi.stubGlobal(
    'Request',
    class {
      readonly url: string;
      readonly signal: AbortSignal | undefined;
      constructor(url: string, init?: { signal?: AbortSignal }) {
        this.url = url;
        this.signal = init?.signal;
      }
    },
  );
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

afterEach(() => {
  vi.restoreAllMocks();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

async function signInAsReception() {
  const router = createMemoryRouter([...appRoutes], { initialEntries: [routes.login] });
  render(
    <AppProviders>
      <RouterProvider router={router} />
    </AppProviders>,
  );
  const user = userEvent.setup();
  await user.type(
    await screen.findByLabelText('Email address', undefined, { timeout: ROUTE_MS }),
    'reception@medora.health',
  );
  await user.type(screen.getByLabelText('Password', { selector: 'input' }), MOCK_PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  await waitFor(() => expect(router.state.location.pathname).toBe(routes.reception.root), {
    timeout: ROUTE_MS,
  });
  return { router, user };
}

const openBell = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(
    await screen.findByRole('button', { name: /^Notifications/ }, { timeout: ROUTE_MS }),
  );
  return within(await screen.findByRole('dialog', { name: 'Notifications' }));
};

describe('reception and the notice that a doctor has left', () => {
  it('reads every appointment of it in the bell', async () => {
    inbox = [DEPARTURE];
    const { user } = await signInAsReception();
    const bell = await openBell(user);

    await user.click(await bell.findByRole('button', { name: /A doctor has left/ }, { timeout: ROUTE_MS }));
    for (const line of LINES) expect(bell.getByText(new RegExp(line))).toBeInTheDocument();
  });

  it('opens it whole from the page once newer notices have pushed it out of the bell', async () => {
    inbox = [...Array.from({ length: 8 }, (_, i) => notice(`new-${String(i)}`, {})), DEPARTURE];
    const { router, user } = await signInAsReception();
    const bell = await openBell(user);
    await bell.findByRole('button', { name: /Other notice new-0/ }, { timeout: ROUTE_MS });
    expect(bell.queryByRole('button', { name: /A doctor has left/ })).not.toBeInTheDocument();

    await user.click(bell.getByRole('link', { name: 'View all notifications' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/reception/notifications'));
    await user.click(
      await screen.findByRole('button', { name: /^A doctor has left/ }, { timeout: ROUTE_MS }),
    );
    const drawer = await screen.findByRole('dialog', { name: /notification/i });
    const body = within(drawer).getByText(/no longer works at your hospital/);
    expect(body.textContent).toBe(BODY);
    expect(body).toHaveClass('whitespace-pre-line');
  });

  it('still finds it after it was archived, and is offered nothing of the doctor area', async () => {
    inbox = [
      { ...DEPARTURE, read: true, archived: true, related: { ...DEPARTURE.related, appointmentId: 'APT-7001' } },
    ];
    const { router, user } = await signInAsReception();
    await act(() => router.navigate('/reception/notifications?status=archived'));
    await user.click(
      await screen.findByRole('button', { name: /^A doctor has left/ }, { timeout: ROUTE_MS }),
    );
    const drawer = within(await screen.findByRole('dialog', { name: /notification/i }));
    expect(drawer.getByText(/APT-7014/)).toBeInTheDocument();
    expect(drawer.queryByRole('button', { name: 'Appointments' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: /Messages/ })).not.toBeInTheDocument();
  });
});

describe('the Notifications page of the Hospital Admin', () => {
  it('has a route of its own, which the bell leads to', () => {
    const paths: string[] = [];
    const walk = (list: typeof appRoutes, base: string): void => {
      for (const route of list) {
        const path = route.path?.startsWith('/') ? route.path : [base, route.path].filter(Boolean).join('/');
        paths.push(path);
        walk(route.children ?? [], path);
      }
    };
    walk(appRoutes, '');
    expect(paths).toContain(routes.hospitalAdmin.notifications);
  });
});
