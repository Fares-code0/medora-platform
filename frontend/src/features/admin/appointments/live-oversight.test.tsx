import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { PhiAccessProvider } from '../phi';

import { AppointmentOversightSection } from './AppointmentOversightSection';

/**
 * Appointment oversight in a live build (FE-10.10): the section over the
 * HTTP adapter, with only the network stubbed.
 */

vi.mock('./api/service', async () => {
  const { httpOversightService } = await import('./http/http-oversight-service');
  return { oversightService: httpOversightService };
});

const toasts: { variant?: string; title: string; description?: string }[] = [];

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Marcus Reed', email: 'admin@medora.health' } }),
  useCan: () => () => true,
  useToast: () => ({
    toast: (entry: { variant?: string; title: string; description?: string }) => {
      toasts.push(entry);
    },
  }),
}));

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] = function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] = function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

beforeEach(() => {
  toasts.length = 0;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const LOAD = { timeout: 5_000 };
const HOUR = 3_600_000;

function rowView(overrides: Record<string, unknown> = {}) {
  return {
    id: 'APT-10001',
    reference: 'APT-10001',
    startsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
    durationMin: 30,
    visitType: 'Consultation',
    department: 'Cardiology',
    specialty: 'Cardiology',
    doctorId: 'doc-1',
    doctorName: 'Dr. Omar Khalil',
    patientId: 'PT-1003',
    status: 'confirmed',
    stateSince: new Date(Date.now() - 2 * HOUR).toISOString(),
    ageInStateHours: 2,
    rescheduleCount: 0,
    lastNudgedAt: null,
    flags: [],
    ...overrides,
  };
}

function candidateView(doctorId: string, displayName: string, overrides: Record<string, unknown> = {}) {
  return {
    doctorId,
    displayName,
    department: { id: 'dep-1', name: 'Cardiology' },
    availability: 'active',
    ...overrides,
  };
}

const CANDIDATES = '/admin/appointments/APT-10001/reassignment-candidates';

const SUMMARY = {
  today: 4,
  pending: 1,
  upcoming: 9,
  completedThisWeek: 3,
  pendingOverDay: 0,
  cancellationRate7d: 0.125,
  noShowRate7d: 0,
  window7dTotal: 8,
};

function routes(overrides: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  return stubApi({
    'GET /admin/appointments': () => pageOf([rowView()]),
    'GET /admin/appointments/summary': () => envelope(SUMMARY),
    [`GET ${CANDIDATES}`]: () => pageOf([candidateView('doc-2', 'Dr. Salma Ibrahim')]),
    ...overrides,
  });
}

function renderPage(path = '/admin/appointments') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <PhiAccessProvider>
          <AppointmentOversightSection />
        </PhiAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('live appointment oversight', () => {
  it('lists the server’s book with the patient withheld, and the server’s KPIs', async () => {
    routes();
    renderPage();

    const table = await screen.findByRole(
      'table',
      { name: /Appointments across every doctor/ },
      LOAD,
    );
    expect(within(table).getByText('APT-10001')).toBeInTheDocument();
    expect(within(table).getByText('Withheld')).toBeInTheDocument();
    // The cancellation rate is the server's fraction, as a percent.
    expect(screen.getByText('12.5')).toBeInTheDocument();
    expect(screen.getAllByText('of 8 in the last 7 days', { exact: false })).toHaveLength(2);
  });

  it('says the history is not served instead of drawing an empty one', async () => {
    routes();
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    await user.click(screen.getByRole('menuitem', { name: 'View detail' }));
    expect(
      await screen.findByText(/does not send an appointment's event history/),
    ).toBeInTheDocument();
    expect(screen.queryByText('Event history')).not.toBeInTheDocument();
  });

  it('shows an error state, not a demo book, when the book cannot be read', async () => {
    routes({ 'GET /admin/appointments': () => json({ code: 'internal', ref: 'E' }, 500) });
    renderPage();
    expect(
      await screen.findByText("Couldn't load this section", undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.queryByText('APT-2418')).not.toBeInTheDocument();
  });

  it('says so when nothing is on the books', async () => {
    routes({ 'GET /admin/appointments': () => pageOf([]) });
    renderPage();
    expect(
      await screen.findByText('No appointments match these filters.', undefined, LOAD),
    ).toBeInTheDocument();
  });

  it('keeps the reassign dialog open on the server’s refusal, holding its words', async () => {
    const { requests } = routes({
      'POST /admin/appointments/APT-10001/reassign': () =>
        json(
          {
            code: 'conflict',
            message: 'Conflict',
            detail: 'Dr. Salma Ibrahim already has an appointment at that time',
          },
          409,
        ),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    await user.click(screen.getByRole('menuitem', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    const target = await within(dialog).findByRole('radio', { name: /Dr. Salma Ibrahim/ });
    expect(within(dialog).getByText(/Availability is checked when you confirm/)).toBeInTheDocument();
    await user.click(target);
    await user.type(
      within(dialog).getByLabelText('Why is this being moved?'),
      'Dr. Khalil is on emergency cover until Thursday.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Reassign and notify' }));

    expect(
      await within(dialog).findByText('Dr. Salma Ibrahim already has an appointment at that time.'),
    ).toBeInTheDocument();
    expect(requests.find((request) => request.method === 'POST')?.body).toEqual({
      doctorId: 'doc-2',
      reason: 'Dr. Khalil is on emergency cover until Thursday.',
    });
    await waitFor(() => expect(toasts[0]?.title).toBe('Reassignment failed'));
  });

  it('does not say nothing changed when the server’s answer was lost', async () => {
    routes({
      'POST /admin/appointments/APT-10001/reassign': () => new Response('Bad gateway', { status: 502 }),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    await user.click(screen.getByRole('menuitem', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    await user.click(await within(dialog).findByRole('radio', { name: /Dr. Salma Ibrahim/ }));
    await user.type(
      within(dialog).getByLabelText('Why is this being moved?'),
      'Dr. Khalil is on emergency cover until Thursday.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Reassign and notify' }));

    expect(await within(dialog).findByText('The outcome is not known')).toBeInTheDocument();
    expect(within(dialog).getByText(/not known whether it was saved/)).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('Nothing was changed');
    expect(toasts[0]?.title).toBe('The outcome is not known');
  });

  it('treats the API’s own 500 as unknown too: the move may have committed first', async () => {
    routes({
      'POST /admin/appointments/APT-10001/reassign': () =>
        json({ code: 'internal_error', ref: 'a1b2' }, 500),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    await user.click(screen.getByRole('menuitem', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    await user.click(await within(dialog).findByRole('radio', { name: /Dr. Salma Ibrahim/ }));
    await user.type(
      within(dialog).getByLabelText('Why is this being moved?'),
      'Dr. Khalil is on emergency cover until Thursday.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Reassign and notify' }));

    expect(await within(dialog).findByText('The outcome is not known')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/Nothing was changed/i);
  });

  it('says a reminder goes to the patient, not the doctor', async () => {
    const { requests } = routes({
      'GET /admin/appointments': () => pageOf([rowView({ status: 'pending' })]),
      'POST /admin/appointments/APT-10001/nudge': () => envelope(rowView({ status: 'pending' })),
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    expect(screen.queryByRole('menuitem', { name: 'Nudge doctor' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Send reminder' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    expect(dialog).toHaveTextContent('reminds the patient');
    expect(dialog).toHaveTextContent('The doctor is not notified');
    await user.click(within(dialog).getByRole('button', { name: 'Send reminder' }));

    await waitFor(() => expect(toasts[0]?.title).toBe('Reminder recorded for APT-10001'));
    expect(requests.some((request) => request.path.endsWith('/nudge'))).toBe(true);
  });

  it('calls a batch unknown when any answer was lost, whichever came first', async () => {
    const pending = (id: string) => rowView({ id, reference: id, status: 'pending' });
    routes({
      'GET /admin/appointments': () => pageOf([pending('APT-1'), pending('APT-2')]),
      'POST /admin/appointments/APT-1/nudge': () =>
        json({ code: 'nudge_cooldown', detail: 'Nudged less than 60 minutes ago' }, 409),
      'POST /admin/appointments/APT-2/nudge': () => new Response('Bad gateway', { status: 502 }),
    });
    const user = userEvent.setup();
    renderPage();

    for (const id of ['APT-1', 'APT-2']) {
      await user.click(
        await screen.findByRole('checkbox', { name: `Select ${id} for a reminder` }, LOAD),
      );
    }
    await user.click(screen.getByRole('button', { name: /Remind selected/ }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    await user.click(within(dialog).getByRole('button', { name: 'Send reminders' }));

    expect(await within(dialog).findByText('Not every reminder was confirmed')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent('Nothing was sent');
  });

  it('reassigns, names the receiving doctor, and re-reads the book', async () => {
    let moved = false;
    const { requests } = routes({
      'GET /admin/appointments': () =>
        pageOf([rowView(moved ? { doctorId: 'doc-2', doctorName: 'Dr. Salma Ibrahim' } : {})]),
      'POST /admin/appointments/APT-10001/reassign': () => {
        moved = true;
        return envelope(rowView({ doctorId: 'doc-2', doctorName: 'Dr. Salma Ibrahim' }));
      },
    });
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    await user.click(screen.getByRole('menuitem', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    expect(await within(dialog).findByText('Notice to the patient and new doctor')).toBeInTheDocument();
    expect(
      within(dialog).getByText('Queued once the change is confirmed. A patient without a Medora account gets nothing: contact them. The previous doctor is not notified.'),
    ).toBeInTheDocument();
    await user.click(await within(dialog).findByRole('radio', { name: /Dr. Salma Ibrahim/ }));
    await user.type(
      within(dialog).getByLabelText('Why is this being moved?'),
      'Dr. Khalil is on emergency cover until Thursday.',
    );
    await user.click(within(dialog).getByRole('button', { name: 'Reassign and notify' }));

    await waitFor(() =>
      expect(toasts[0]).toMatchObject({
        title: 'APT-10001 reassigned',
        description: expect.stringContaining('Dr. Salma Ibrahim') as unknown,
      }),
    );
    // Owner decision on #437: the previous doctor is not notified, and nobody is asked to tell them.
    expect(toasts[0]?.description).toMatch(/The patient gets one only with a Medora account: otherwise contact them\.$/);
    expect(document.body.textContent).not.toMatch(/doctors notified/i);
    await waitFor(() =>
      expect(
        requests.filter((request) => request.path === '/admin/appointments/summary'),
      ).toHaveLength(2),
    );
  });

  // Reception mounts this screen without `doctors.manage`; the list needs only
  // `appointments.reassign`, so nothing platform-tier is asked for (#309).
  it('asks for the doctors of the appointment being moved, and never for the platform roster', async () => {
    const { requests } = routes();
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    expect(requests.some((request) => request.path === CANDIDATES)).toBe(false);
    await user.click(screen.getByRole('menuitem', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    expect(await within(dialog).findAllByRole('radio')).toHaveLength(1);
    expect(requests.filter((request) => request.path === CANDIDATES)).toHaveLength(1);
    expect(requests.some((request) => request.path === '/doctors')).toBe(false);
  });

  it('says the times are this device’s when no hospital zone is known', async () => {
    routes();
    renderPage();
    expect(
      await screen.findByText(/shown in this device’s time zone/, undefined, LOAD),
    ).toBeInTheDocument();
  });

  it('honours the wait a rate limit names when the list is refused', async () => {
    routes({
      [`GET ${CANDIDATES}`]: () =>
        new Response(JSON.stringify({ code: 'rate_limited' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '42' },
        }),
    });
    const user = userEvent.setup();
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
    await user.click(screen.getByRole('menuitem', { name: 'Reassign' }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    expect(await within(dialog).findByText(/Try again in 42 seconds/)).toBeInTheDocument();
  });

  // A `?doctor=` link must not narrow the table to rows the reader cannot see
  // why are missing: the filter only names doctors the book holds.
  it('ignores a ?doctor= deep link to a doctor the filter cannot name', async () => {
    routes();
    renderPage('/admin/appointments?doctor=doc-9');

    const table = await screen.findByRole(
      'table',
      { name: /Appointments across every doctor/ },
      LOAD,
    );
    expect(within(table).getByText('APT-10001')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Filter by doctor' })).toHaveTextContent(
      'All doctors',
    );
  });
});

/** Two presses before React can render the first one's loading state. */
function pressTwice(button: HTMLElement) {
  fireEvent.click(button);
  fireEvent.click(button);
}

const REASON = 'Dr. Khalil is on emergency cover until Thursday.';
const lost = () => new Response('Bad gateway', { status: 502 });
const conflict = (code: string, detail: string) => () =>
  json({ code, message: 'Conflict', detail }, 409);

/** Opens one action's dialog on the row and fills in what it asks for. */
async function openAction(user: ReturnType<typeof userEvent.setup>, action: string) {
  await user.click(await screen.findByRole('button', { name: 'Actions for APT-10001' }, LOAD));
  await user.click(screen.getByRole('menuitem', { name: action }));
  if (action === 'Reassign') {
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    await user.click(await within(dialog).findByRole('radio', { name: /Dr. Salma Ibrahim/ }));
    await user.type(within(dialog).getByLabelText('Why is this being moved?'), REASON);
    return dialog;
  }
  if (action === 'Cancel administratively') {
    const dialog = await screen.findByRole('alertdialog', undefined, LOAD);
    await user.type(within(dialog).getByLabelText('What happened?'), REASON);
    return dialog;
  }
  return screen.findByRole('dialog', undefined, LOAD);
}

/** The three interventions, and what the server answers when one already happened. */
const ACTIONS = [
  {
    action: 'Send reminder',
    button: 'Send reminder',
    path: '/admin/appointments/APT-10001/nudge',
    repeated: conflict('nudge_cooldown', 'This appointment was nudged less than 60 minutes ago'),
    title: 'A reminder already went out',
    denied: 'Nothing was sent',
  },
  {
    action: 'Reassign',
    button: 'Reassign and notify',
    path: '/admin/appointments/APT-10001/reassign',
    repeated: conflict('reassign_no_change', 'The appointment is already with that doctor'),
    title: 'Already with this doctor',
    denied: 'Nothing was changed',
  },
  {
    action: 'Cancel administratively',
    button: 'Cancel and notify patient',
    path: '/admin/appointments/APT-10001/cancel-administratively',
    repeated: conflict(
      'invalid_status_transition',
      'Appointment is cancelled and cannot change status',
    ),
    title: 'This appointment is already closed',
    denied: 'Nothing was cancelled',
  },
] as const;

describe('one intervention per intent', () => {
  it.each(ACTIONS)('$action: two presses send one request', async ({ action, button, path }) => {
    const { requests } = routes({
      'GET /admin/appointments': () => pageOf([rowView({ status: 'pending' })]),
      [`POST ${path}`]: () => envelope(rowView()),
    });
    const user = userEvent.setup();
    renderPage();

    const dialog = await openAction(user, action);
    pressTwice(within(dialog).getByRole('button', { name: button }));

    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]?.variant).toBe('success');
    expect(requests.filter((request) => request.method === 'POST')).toHaveLength(1);
  });

  it.each(ACTIONS)(
    '$action: a lost answer frees the dialog, re-reads the book, and the retry says it already happened',
    async ({ action, button, path, repeated, title, denied }) => {
      let attempts = 0;
      const { requests } = routes({
        'GET /admin/appointments': () => pageOf([rowView({ status: 'pending' })]),
        [`POST ${path}`]: () => {
          attempts += 1;
          return attempts === 1 ? lost() : repeated();
        },
      });
      const reads = () =>
        requests.filter((request) => request.path === '/admin/appointments').length;
      const user = userEvent.setup();
      renderPage();

      const dialog = await openAction(user, action);
      expect(reads()).toBe(1);
      const press = () => within(dialog).getByRole('button', { name: button });
      pressTwice(press());
      expect(await within(dialog).findByRole('alert')).toHaveTextContent(/not known|confirmed/);
      expect(attempts).toBe(1);
      await waitFor(() => expect(reads()).toBe(2));
      await waitFor(() => expect(press()).not.toHaveAttribute('aria-busy'));

      pressTwice(press());
      expect(await within(dialog).findByText(title)).toBeInTheDocument();
      expect(attempts).toBe(2);
      expect(dialog).not.toHaveTextContent(denied);
      await waitFor(() => expect(reads()).toBe(3));
      expect(toasts.map((entry) => entry.title)).not.toContain('Reassignment failed');
    },
  );

  it.each(ACTIONS)(
    '$action: a refused retry after a lost answer still does not say that nothing happened',
    async ({ action, button, path, denied }) => {
      let attempts = 0;
      routes({
        'GET /admin/appointments': () => pageOf([rowView({ status: 'pending' })]),
        [`POST ${path}`]: () => {
          attempts += 1;
          return attempts === 1 ? lost() : conflict('stale_write', 'Reload and try again')();
        },
      });
      const user = userEvent.setup();
      renderPage();

      const dialog = await openAction(user, action);
      const press = () => within(dialog).getByRole('button', { name: button });
      await user.click(press());
      await within(dialog).findByRole('alert');
      await waitFor(() => expect(press()).not.toHaveAttribute('aria-busy'));
      await user.click(press());

      await waitFor(() => expect(attempts).toBe(2));
      await waitFor(() => expect(press()).not.toHaveAttribute('aria-busy'));
      expect(within(dialog).getByRole('alert')).toBeInTheDocument();
      expect(dialog).not.toHaveTextContent(denied);
    },
  );

  it('fails at once while offline, instead of sending later on its own', async () => {
    routes({ 'GET /admin/appointments': () => pageOf([rowView({ status: 'pending' })]) });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openAction(user, 'Send reminder');
    onlineManager.setOnline(false);
    try {
      vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
      await user.click(within(dialog).getByRole('button', { name: 'Send reminder' }));
      expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
      await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeEnabled());
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('keeps the dialog open while its request is on the way', async () => {
    const book = { 'GET /admin/appointments': () => pageOf([rowView({ status: 'pending' })]) };
    routes(book);
    const user = userEvent.setup();
    renderPage();
    const dialog = await openAction(user, 'Send reminder');

    let answer: (response: Response) => void = () => undefined;
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => (answer = resolve)));
    vi.stubGlobal('fetch', fetchMock);
    await user.click(within(dialog).getByRole('button', { name: 'Send reminder' }));
    await user.click(within(dialog).getByRole('button', { name: 'Close dialog' }));
    // Closed early, it could be reopened and the reminder sent a second time.
    expect(within(dialog).getByRole('button', { name: 'Send reminder' })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    routes(book);
    answer(json(envelope(rowView())));
    await waitFor(() => expect(toasts[0]?.title).toBe('Reminder recorded for APT-10001'));
  });
});

describe('a bulk reminder that only partly went out', () => {
  const pending = (id: string) => rowView({ id, reference: id, status: 'pending' });

  async function remindBoth(user: ReturnType<typeof userEvent.setup>) {
    for (const id of ['APT-1', 'APT-2']) {
      await user.click(
        await screen.findByRole('checkbox', { name: `Select ${id} for a reminder` }, LOAD),
      );
    }
    await user.click(screen.getByRole('button', { name: /Remind selected/ }));
    const dialog = await screen.findByRole('dialog', undefined, LOAD);
    pressTwice(within(dialog).getByRole('button', { name: 'Send reminders' }));
    return dialog;
  }

  it('retries only the row that was not confirmed', async () => {
    let second = 0;
    const { requests } = routes({
      'GET /admin/appointments': () => pageOf([pending('APT-1'), pending('APT-2')]),
      'POST /admin/appointments/APT-1/nudge': () => envelope(pending('APT-1')),
      'POST /admin/appointments/APT-2/nudge': () => {
        second += 1;
        return second === 1 ? lost() : envelope(pending('APT-2'));
      },
    });
    const sent = (id: string) =>
      requests.filter((request) => request.path === `/admin/appointments/${id}/nudge`).length;
    const user = userEvent.setup();
    renderPage();

    const dialog = await remindBoth(user);
    expect(await within(dialog).findByText('Not every reminder was confirmed')).toBeInTheDocument();
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Reminders recorded: 1 of 2.');
    expect(sent('APT-1')).toBe(1);

    const retry = await within(dialog).findByRole('button', { name: 'Send reminder' });
    await waitFor(() => expect(retry).not.toHaveAttribute('aria-busy'));
    pressTwice(retry);
    await waitFor(() => expect(toasts[0]?.title).toBe('Reminder recorded for APT-2'));
    expect([sent('APT-1'), sent('APT-2')]).toEqual([1, 2]);
  });

  it.each([
    ['one may have been sent', () => json({ code: 'internal_error', ref: 'a1b2' }, 500), true],
    ['all were refused', conflict('nudge_not_applicable', 'cancelled cannot be nudged'), false],
  ])('none confirmed, and %s', async (_name, second, unknown) => {
    routes({
      'GET /admin/appointments': () => pageOf([pending('APT-1'), pending('APT-2')]),
      'POST /admin/appointments/APT-1/nudge': conflict('nudge_not_applicable', 'cancelled cannot be nudged'),
      'POST /admin/appointments/APT-2/nudge': second,
    });
    const user = userEvent.setup();
    renderPage();

    const alert = await within(await remindBoth(user)).findByRole('alert');
    expect(alert).toHaveTextContent(unknown ? 'Not every reminder was confirmed' : 'Nothing was sent');
    if (unknown) expect(alert).not.toHaveTextContent('Nothing was sent');
  });

  it('is finished, not failed, when the rest were reminded already', async () => {
    routes({
      'GET /admin/appointments': () => pageOf([pending('APT-1'), pending('APT-2')]),
      'POST /admin/appointments/APT-1/nudge': conflict('nudge_cooldown', 'Nudged recently'),
      'POST /admin/appointments/APT-2/nudge': () => envelope(pending('APT-2')),
    });
    const user = userEvent.setup();
    renderPage();

    await remindBoth(user);
    await waitFor(() => expect(toasts).toHaveLength(1));
    expect(toasts[0]).toEqual({
      variant: 'info',
      title: 'No reminders are left to send',
      description:
        'Reminders recorded: 1 of 2. Already reminded less than 60 minutes ago, so not reminded again: 1.',
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
