import { focusManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as Env from '@/configs/env';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';

import { HospitalsSection } from './HospitalsSection';

/**
 * Platform hospital governance (#121), against the live adapter with `fetch`
 * stubbed: add, edit and status change (`settings.manageSystem`), and the
 * hospital administrator roster with assign and revoke (`roles.manage`).
 *
 * What each test pins: the exact request the API contract accepts, that
 * nothing is shown as done before the server confirms, that a refusal keeps
 * the dialog open and says nothing changed, and that each control appears
 * only for the capability its route requires.
 */

vi.mock('@/configs/env', async (importOriginal) => {
  const actual: typeof Env = await importOriginal();
  return { ...actual, env: { ...actual.env, enableMocks: false } };
});

const granted = new Set<string>();
const toasts: { variant?: string; title: string }[] = [];

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u-self', name: 'Marcus Reed', email: 'Marcus@Medora.test' } }),
  useCan: () => (permission: string) => granted.has(permission),
  useToast: () => ({
    toast: (entry: { variant?: string; title: string }) => {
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

afterEach(() => {
  vi.unstubAllGlobals();
  granted.clear();
  toasts.length = 0;
});

const LOAD = { timeout: 5_000 };

const NILE = {
  id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0001',
  publicId: 'hsp_nile',
  name: 'Nile General',
  legalName: 'Nile General Hospital LLC',
  status: 'ACTIVE',
  timezone: 'Africa/Cairo',
  phone: '+20 2 5555 0100',
  email: 'desk@nile.test',
  createdAt: '2026-11-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:00:00.000Z',
};

const SARA = {
  userId: 'usr_sara',
  displayName: 'Sara Haddad',
  role: 'admin',
  startedAt: '2026-11-02T08:00:00.000Z',
  revokedAt: null,
  active: true,
};

function page(items: readonly unknown[]) {
  return envelope({ items, page: 1, pageSize: 20, totalItems: items.length, totalPages: 1 });
}

function writes(requests: readonly StubbedRequest[]) {
  return requests.filter((request) => request.method !== 'GET');
}

/**
 * Hold every request `matches` picks until `release()`, counting attempts as
 * they leave the page: `api.requests` only records a request once it reaches
 * the stub, so it cannot show what was sent while an answer is held.
 */
function hold(matches: (url: string, method: string) => boolean) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const attempts: string[] = [];
  const recorded = globalThis.fetch;
  vi.stubGlobal('fetch', (input: URL | string, init: RequestInit = {}) => {
    const method = (init.method ?? 'GET').toUpperCase();
    if (!matches(String(input), method)) return recorded(input, init);
    attempts.push(`${method} ${String(input)}`);
    return gate.then(() => recorded(input, init));
  });
  return { attempts, release: () => release() };
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <HospitalsSection />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

async function openNile() {
  await userEvent.click(await screen.findByText('Nile General', {}, LOAD));
  const drawer = await screen.findByRole('dialog', { name: 'Hospital details' });
  await within(drawer).findByTestId('hospital-detail', {}, LOAD);
  return drawer;
}

async function choose(combobox: string, option: string) {
  await userEvent.click(screen.getByRole('combobox', { name: combobox }));
  await userEvent.click(await screen.findByRole('option', { name: option }));
}

describe('Hospital profile and status (#121, settings.manageSystem)', () => {
  it('adds a hospital, sending only the fields entered, and shows it once the server confirms', async () => {
    granted.add('settings.manageSystem');
    const created = { ...NILE, id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0009', name: 'Sinai Hospital' };
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () => json(envelope(created), 201),
      [`GET /hospitals/${created.id}`]: () => envelope(created),
    });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);
    expect(screen.queryByText(/^Read-only\./)).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Add hospital' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a hospital' });

    // Too short a name is named on the field; nothing is sent.
    await userEvent.type(within(dialog).getByLabelText(/Hospital name/), 'S');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));
    expect(await within(dialog).findByText('Enter at least 2 characters.')).toBeInTheDocument();
    expect(writes(api.requests)).toEqual([]);

    await userEvent.type(within(dialog).getByLabelText(/Hospital name/), 'inai Hospital ');
    await userEvent.type(within(dialog).getByLabelText(/Email/), 'Desk@Sinai.test');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));

    await waitFor(() => expect(writes(api.requests)).toHaveLength(1), LOAD);
    // Blank optional fields are left out; text is trimmed; email lower-cased.
    expect(writes(api.requests)[0]?.body).toEqual({
      name: 'Sinai Hospital',
      email: 'desk@sinai.test',
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a hospital' })).toBeNull());
    expect(toasts).toContainEqual({ variant: 'success', title: 'Hospital added' });
    // The new hospital opens from the server's answer.
    const drawer = await screen.findByRole('dialog', { name: 'Hospital details' });
    expect(await within(drawer).findByTestId('hospital-detail', {}, LOAD)).toHaveTextContent(
      'Sinai Hospital',
    );
  });

  it('sends one Idempotency-Key per entry: the same on a retry, new for the next hospital', async () => {
    granted.add('settings.manageSystem');
    const created = { ...NILE, id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0009', name: 'Sinai Hospital' };
    let attempts = 0;
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      // The first answer is lost after the server stored the hospital.
      'POST /hospitals': () => {
        attempts += 1;
        return attempts === 1
          ? new Response('<html>Bad gateway</html>', { status: 502 })
          : json(envelope(created), 201);
      },
      [`GET /hospitals/${created.id}`]: () => envelope(created),
    });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);
    const enter = async (name: string) => {
      await userEvent.click(screen.getByRole('button', { name: 'Add hospital' }));
      const dialog = await screen.findByRole('dialog', { name: 'Add a hospital' });
      await userEvent.type(within(dialog).getByLabelText(/Hospital name/), name);
      return within(dialog).getByRole('button', { name: 'Add hospital' });
    };
    const keys = () => writes(api.requests).map((request) => request.headers['Idempotency-Key']);

    const add = await enter('Sinai Hospital');
    await userEvent.click(add);
    await screen.findByText('The outcome is not known', {}, LOAD);
    await userEvent.click(add);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add a hospital' })).toBeNull());
    expect(keys()).toEqual([expect.any(String), keys()[0]]);

    // A second hospital with the very same details is a new entry.
    const details = await screen.findByRole('dialog', { name: 'Hospital details' });
    await userEvent.click(within(details).getByRole('button', { name: /close/i }));
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Hospital details' })).toBeNull(),
    );
    await userEvent.click(await enter('Sinai Hospital'));
    await waitFor(() => expect(writes(api.requests)).toHaveLength(3), LOAD);
    expect(keys()[2]).toEqual(expect.any(String));
    expect(keys()[2]).not.toBe(keys()[0]);
  });

  it('keeps the dialog open and marks the field when the server refuses with a 422', async () => {
    granted.add('settings.manageSystem');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () =>
        json(
          {
            code: 'validation',
            fieldErrors: { name: ['name must be shorter than or equal to 200 characters'] },
          },
          422,
        ),
    });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Add hospital' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a hospital' });
    await userEvent.type(within(dialog).getByLabelText(/Hospital name/), 'Nile General');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));

    expect(await within(dialog).findByText('Nothing was changed', {}, LOAD)).toBeInTheDocument();
    // The server's message is on the field itself, not only in the alert.
    const name = within(dialog).getByLabelText(/Hospital name/);
    expect(name).toHaveAttribute('aria-invalid', 'true');
    expect(name).toHaveAccessibleDescription(/name must be shorter than or equal to 200 characters/);
    expect(name).toHaveValue('Nile General');
    expect(toasts).toEqual([]);
  });

  it('edits only what changed, clearing an optional field with null, and disables an empty save', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`PATCH /hospitals/${NILE.id}`]: () =>
        envelope({ ...NILE, phone: null, updatedAt: '2026-12-10T08:00:00.000Z' }),
    });
    renderSection();
    const drawer = await openNile();

    await userEvent.click(within(drawer).getByRole('button', { name: 'Edit details' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit hospital details' });
    // The API refuses an empty change, so there is nothing to send yet.
    expect(within(dialog).getByRole('button', { name: 'Save changes' })).toBeDisabled();

    await userEvent.clear(within(dialog).getByLabelText(/Phone/));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));

    await waitFor(() => expect(writes(api.requests)).toHaveLength(1), LOAD);
    expect(writes(api.requests)[0]).toMatchObject({
      method: 'PATCH',
      path: `/hospitals/${NILE.id}`,
      body: { phone: null },
    });
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Edit hospital details' })).toBeNull(),
    );
    expect(toasts).toContainEqual({ variant: 'success', title: 'Hospital details saved' });
  });

  it('changes the status with a reason, never offers the current one, and waits for the server', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`POST /hospitals/${NILE.id}/status`]: () => envelope({ ...NILE, status: 'SUSPENDED' }),
    });
    // Hold the status write until the test releases it, to see the pending state.
    const held = hold((url) => url.endsWith('/status'));
    renderSection();
    const drawer = await openNile();

    await userEvent.click(within(drawer).getByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hospital status change' });
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'New status' }));
    expect(screen.queryByRole('option', { name: 'Active' })).toBeNull();
    await userEvent.click(await screen.findByRole('option', { name: 'Suspended' }));

    // A reason under 12 characters is refused here; nothing is sent.
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Too short');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change status' }));
    expect(await within(dialog).findByText('Enter at least 12 characters.')).toBeInTheDocument();
    expect(held.attempts).toEqual([]);

    await userEvent.type(within(dialog).getByLabelText(/Reason/), ' — licence under review');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change status' }));
    // While the server has not answered: the action is busy, nothing is shown as changed.
    await waitFor(() =>
      expect(within(dialog).getByRole('button', { name: 'Change status' })).toHaveAttribute(
        'aria-busy',
        'true',
      ),
    );
    expect(toasts).toEqual([]);
    expect(within(drawer).getByTestId('hospital-detail')).toHaveTextContent('Active');
    // A second press while the first is pending sends nothing more.
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change status' }));
    expect(held.attempts).toHaveLength(1);

    held.release();
    await waitFor(() => expect(writes(api.requests)).toHaveLength(1), LOAD);
    expect(writes(api.requests)[0]?.body).toEqual({
      status: 'SUSPENDED',
      reason: 'Too short — licence under review',
    });
    await waitFor(() =>
      expect(within(drawer).getByTestId('hospital-detail')).toHaveTextContent('Suspended'),
    );
    expect(toasts).toContainEqual({ variant: 'success', title: 'Hospital status changed' });
  });

  it('does not claim nothing changed when the outcome of a write is unknown (network failure)', async () => {
    granted.add('settings.manageSystem');
    stubApi({ 'GET /hospitals': () => page([NILE]) });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);
    const recorded = globalThis.fetch;
    vi.stubGlobal('fetch', (input: URL | string, init: RequestInit = {}) =>
      (init.method ?? 'GET') === 'POST'
        ? Promise.reject(new TypeError('Failed to fetch'))
        : recorded(input, init),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Add hospital' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a hospital' });
    await userEvent.type(within(dialog).getByLabelText(/Hospital name/), 'Sinai Hospital');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));

    expect(await within(dialog).findByText('The outcome is not known', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).queryByText('Nothing was changed')).toBeNull();
  });

  it('shows a 409 in place and leaves the status as it was', async () => {
    granted.add('settings.manageSystem');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`POST /hospitals/${NILE.id}/status`]: () =>
        json({ code: 'conflict', detail: 'The hospital is already INACTIVE' }, 409),
    });
    renderSection();
    const drawer = await openNile();

    await userEvent.click(within(drawer).getByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hospital status change' });
    await choose('New status', 'Inactive');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Closing the old campus site');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change status' }));

    expect(await within(dialog).findByText('Nothing was changed', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).getByText(/already INACTIVE/)).toBeInTheDocument();
    expect(within(drawer).getByTestId('hospital-detail')).toHaveTextContent('Active');
    expect(toasts).toEqual([]);
  });
});

describe('Hospital insurance coverage in the detail panel (#129, ADR-062 §8a)', () => {
  const path = `/hospitals/${NILE.id}/insurance-coverage`;
  const routes = {
    'GET /hospitals': () => page([NILE]),
    [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
    [`GET ${path}`]: () => page([]),
  };

  it('shows the open hospital’s coverage, with no way to add or change it', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi(routes);
    renderSection();
    const drawer = await openNile();
    expect(
      await within(drawer).findByText('This hospital has recorded no insurance coverage'),
    ).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: /coverage/i })).toBeNull();
    expect(api.unmatched).toEqual([]);
  });

  it('neither shows nor requests it without settings.manageSystem', async () => {
    const api = stubApi(routes);
    renderSection();
    const drawer = await openNile();
    expect(within(drawer).queryByText('Insurance coverage')).toBeNull();
    expect(api.requests.some((request) => request.path === path)).toBe(false);
  });
});

describe('Hospital administrators (#121, roles.manage)', () => {
  it('is not offered, and not requested, without roles.manage', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
    });
    renderSection();
    const drawer = await openNile();
    expect(within(drawer).queryByText('Hospital administrators')).toBeNull();
    expect(api.requests.some((request) => request.path.endsWith('/admins'))).toBe(false);
  });

  it('offers no profile or status control to roles.manage alone', async () => {
    granted.add('roles.manage');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () => page([SARA]),
    });
    renderSection();
    const drawer = await openNile();
    expect(await within(drawer).findByText('Sara Haddad', {}, LOAD)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add hospital' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Edit details' })).toBeNull();
    expect(within(drawer).queryByRole('button', { name: 'Change status' })).toBeNull();
  });

  it('assigns an active administrator account by its usr_ handle, with a reason', async () => {
    granted.add('roles.manage');
    let assigned = false;
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () =>
        page(assigned ? [SARA, { ...SARA, userId: 'usr_omar', displayName: 'Omar Nassar' }] : [SARA]),
      'GET /admin/users': () =>
        page([
          {
            id: 'usr_omar',
            name: 'Omar Nassar',
            email: 'omar@medora.test',
            role: 'admin',
            active: true,
            lastActiveAt: null,
            createdAt: '2026-11-01T08:00:00.000Z',
          },
        ]),
      [`POST /hospitals/${NILE.id}/admins`]: () => {
        assigned = true;
        return json(envelope({ id: 'x', hospitalId: NILE.id, sessionsRevoked: 0 }), 201);
      },
    });
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('Sara Haddad', {}, LOAD);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign administrator' }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign a hospital administrator' });
    // Only active administrator accounts are candidates.
    await waitFor(() =>
      expect(api.requests.some((request) => request.path === '/admin/users')).toBe(true),
    );
    const search = api.requests.find((request) => request.path === '/admin/users');
    expect(search?.query.get('role')).toBe('admin');
    expect(search?.query.get('active')).toBe('true');

    // Without an account chosen, the action is not available.
    expect(within(dialog).getByRole('button', { name: 'Assign administrator' })).toBeDisabled();
    await choose('Administrator account', 'Omar Nassar · omar@medora.test');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'New operations lead for Nile');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign administrator' }));

    await waitFor(() => expect(writes(api.requests)).toHaveLength(1), LOAD);
    expect(writes(api.requests)[0]?.body).toEqual({
      userId: 'usr_omar',
      reason: 'New operations lead for Nile',
    });
    expect(await within(drawer).findByText('Omar Nassar', {}, LOAD)).toBeInTheDocument();
    expect(toasts).toContainEqual({ variant: 'success', title: 'Administrator assigned' });

    // Reopening after a success starts clean: no account chosen, no reason kept.
    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign administrator' }));
    const again = await screen.findByRole('dialog', { name: 'Assign a hospital administrator' });
    await screen.findByRole('combobox', { name: 'Administrator account' }, LOAD);
    expect(screen.getByRole('combobox', { name: 'Administrator account' })).toHaveTextContent(
      'Choose an account',
    );
    expect(within(again).getByLabelText(/Reason/)).toHaveValue('');
    expect(within(again).getByRole('button', { name: 'Assign administrator' })).toBeDisabled();
  });

  it('never offers the signed-in account, whose own scope the API will not change', async () => {
    granted.add('roles.manage');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () => page([]),
      'GET /admin/users': () =>
        page([
          {
            id: 'usr_marcus',
            name: 'Marcus Reed',
            email: 'marcus@medora.test',
            role: 'admin',
            active: true,
            lastActiveAt: null,
            createdAt: '2026-11-01T08:00:00.000Z',
          },
        ]),
    });
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('This hospital has no administrator', {}, LOAD);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign administrator' }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign a hospital administrator' });
    expect(
      await within(dialog).findByText('No active administrator account matches', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers no assignment for a hospital that is not active (the API answers 404)', async () => {
    granted.add('roles.manage');
    const suspended = { ...NILE, status: 'SUSPENDED' };
    stubApi({
      'GET /hospitals': () => page([suspended]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(suspended),
      [`GET /hospitals/${NILE.id}/admins`]: () => page([SARA]),
    });
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('Sara Haddad', {}, LOAD);
    expect(within(drawer).queryByRole('button', { name: 'Assign administrator' })).toBeNull();
    expect(within(drawer).getByText(/This hospital is not active/)).toBeInTheDocument();
    // Revoking stays available: it does not require an active hospital.
    expect(within(drawer).getByRole('button', { name: 'Revoke Sara Haddad' })).toBeInTheDocument();
  });

  it('shows a refused assignment in place, with nothing changed', async () => {
    granted.add('roles.manage');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () => page([]),
      'GET /admin/users': () =>
        page([
          {
            id: 'usr_omar',
            name: 'Omar Nassar',
            email: 'omar@medora.test',
            role: 'admin',
            active: true,
            lastActiveAt: null,
            createdAt: '2026-11-01T08:00:00.000Z',
          },
        ]),
      [`POST /hospitals/${NILE.id}/admins`]: () =>
        json({ code: 'conflict', detail: 'The account already administers a hospital' }, 409),
    });
    renderSection();
    const drawer = await openNile();
    expect(
      await within(drawer).findByText('This hospital has no administrator', {}, LOAD),
    ).toBeInTheDocument();

    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign administrator' }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign a hospital administrator' });
    await screen.findByRole('combobox', { name: 'Administrator account' }, LOAD);
    await choose('Administrator account', 'Omar Nassar · omar@medora.test');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Covering the Nile desk role');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Assign administrator' }));

    expect(await within(dialog).findByText('Nothing was changed', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).getByText(/^The account already administers a hospital/)).toBeInTheDocument();
    expect(toasts).toEqual([]);
  });

  it('revokes an administrator with a reason, and re-reads the roster', async () => {
    granted.add('roles.manage');
    let revoked = false;
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () => page(revoked ? [] : [SARA]),
      [`POST /hospitals/${NILE.id}/admins/usr_sara/revoke`]: () => {
        revoked = true;
        return envelope({ id: 'x', hospitalId: NILE.id, sessionsRevoked: 2 });
      },
    });
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('Sara Haddad', {}, LOAD);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Revoke Sara Haddad' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Revoke hospital administrator' });
    expect(dialog).toHaveTextContent('their sessions will end');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Left the organisation in December');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(writes(api.requests)).toHaveLength(1), LOAD);
    expect(writes(api.requests)[0]?.body).toEqual({ reason: 'Left the organisation in December' });
    expect(
      await within(drawer).findByText('This hospital has no administrator', {}, LOAD),
    ).toBeInTheDocument();
    expect(toasts).toContainEqual({ variant: 'success', title: 'Administrator revoked' });
  });
});

/**
 * Post-merge fixes (#121): a write is sent once, a write that may have been
 * applied is never reported as "nothing was changed", and the dialogs and
 * roster cannot act on stale state.
 */
describe('Hospital governance write safety (#121)', () => {
  async function openCreate() {
    await screen.findByText('Nile General', {}, LOAD);
    await userEvent.click(screen.getByRole('button', { name: 'Add hospital' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a hospital' });
    await userEvent.type(within(dialog).getByLabelText(/Hospital name/), 'Sinai Hospital');
    return dialog;
  }

  it('never assigns on Enter in the search, and sends one write per pending submit', async () => {
    granted.add('roles.manage');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () => page([]),
      'GET /admin/users': () =>
        page([
          {
            id: 'usr_omar',
            name: 'Omar Nassar',
            email: 'omar@medora.test',
            role: 'admin',
            active: true,
            lastActiveAt: null,
            createdAt: '2026-11-01T08:00:00.000Z',
          },
        ]),
      [`POST /hospitals/${NILE.id}/admins`]: () =>
        json(envelope({ id: 'x', hospitalId: NILE.id, sessionsRevoked: 0 }), 201),
    });
    const held = hold((url, method) => method === 'POST' && url.endsWith('/admins'));
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('This hospital has no administrator', {}, LOAD);
    await userEvent.click(within(drawer).getByRole('button', { name: 'Assign administrator' }));
    const dialog = await screen.findByRole('dialog', { name: 'Assign a hospital administrator' });
    await screen.findByRole('combobox', { name: 'Administrator account' }, LOAD);
    await choose('Administrator account', 'Omar Nassar · omar@medora.test');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'New operations lead for Nile');

    // Enter in the search field would submit the form in a browser (it is the
    // form's one text field; the Select's hidden input does not count), so the
    // field cancels it: searching never assigns the account still selected.
    const searchbox = within(dialog).getByRole('searchbox');
    expect(fireEvent.keyDown(searchbox, { key: 'Enter' })).toBe(false);
    expect(held.attempts).toEqual([]);
    // Any other submit of the form (user-event cannot model the browser's
    // implicit submission here, so it is dispatched directly) sends one write.
    const form = searchbox.closest('form');
    if (form === null) throw new Error('the search field is not inside the form');
    fireEvent.submit(form);
    await waitFor(() => expect(held.attempts).toHaveLength(1));
    // Submitted again while the first is pending: nothing more.
    fireEvent.submit(form);
    expect(held.attempts).toHaveLength(1);

    held.release();
    await waitFor(() =>
      expect(toasts).toContainEqual({ variant: 'success', title: 'Administrator assigned' }),
    );
    expect(held.attempts).toHaveLength(1);
  });

  it('does not say nothing changed when the create answered 2xx with an unreadable body, and re-reads', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () => json(envelope({ unexpected: true }), 201),
    });
    renderSection();
    const dialog = await openCreate();
    const listReads = () => api.requests.filter((r) => r.method === 'GET' && r.path === '/hospitals');
    const before = listReads().length;
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));

    expect(await within(dialog).findByText('The outcome is not known', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).getByText(/could not be read, so it is not known whether this was saved/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Nothing was changed/)).toBeNull();
    // The list is re-read so the hospital, if it was created, shows before a retry.
    await waitFor(() => expect(listReads().length).toBeGreaterThan(before));
    expect(toasts).toEqual([]);
  });

  it('treats a 2xx whose body is not JSON as unknown', async () => {
    granted.add('settings.manageSystem');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () => new Response('<html>Created</html>', { status: 201 }),
    });
    renderSection();
    const dialog = await openCreate();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));
    expect(await within(dialog).findByText('The outcome is not known', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Nothing was changed/)).toBeNull();
  });

  it('treats a proxy\'s bare 500 page as unknown, not as the API refusing', async () => {
    granted.add('settings.manageSystem');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () => new Response('<html>Internal Server Error</html>', { status: 500 }),
    });
    renderSection();
    const dialog = await openCreate();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));
    expect(await within(dialog).findByText('The outcome is not known', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Nothing was changed/)).toBeNull();
  });

  it('treats a gateway timeout on a status change as unknown, and re-reads the hospital', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`POST /hospitals/${NILE.id}/status`]: () =>
        new Response('<html>504 Gateway Time-out</html>', { status: 504 }),
    });
    renderSection();
    const drawer = await openNile();
    const detailReads = () => api.requests.filter((r) => r.path === `/hospitals/${NILE.id}`).length;
    const before = detailReads();

    await userEvent.click(within(drawer).getByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hospital status change' });
    await choose('New status', 'Suspended');
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Licence is under review now');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Change status' }));

    expect(await within(dialog).findByText('The outcome is not known', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).queryByText('Nothing was changed')).toBeNull();
    await waitFor(() => expect(detailReads()).toBeGreaterThan(before));
    // The dialog, and the reason typed into it, survive the re-read.
    expect(within(dialog).getByLabelText(/Reason/)).toHaveValue('Licence is under review now');
  });

  it('still says nothing changed for a 500 the API itself answered (its correlation ref)', async () => {
    granted.add('settings.manageSystem');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () => json({ code: 'internal_error', ref: 'ERR-7F3A' }, 500),
    });
    renderSection();
    const dialog = await openCreate();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));

    expect(await within(dialog).findByText('Nothing was changed', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).getByText(/ERR-7F3A/)).toBeInTheDocument();
  });

  it('keeps an open dialog when a background re-read of the hospital fails', async () => {
    granted.add('settings.manageSystem');
    let failing = false;
    let failedReads = 0;
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => {
        if (!failing) return envelope(NILE);
        failedReads += 1;
        return json({ code: 'internal_error', ref: 'ERR-1' }, 500);
      },
    });
    renderSection();
    const drawer = await openNile();
    await userEvent.click(within(drawer).getByRole('button', { name: 'Change status' }));
    const dialog = await screen.findByRole('dialog', { name: 'Hospital status change' });
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Typed before the tab switch');

    failing = true;
    try {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    } finally {
      focusManager.setFocused(undefined);
    }
    await waitFor(() => expect(failedReads).toBeGreaterThan(0), LOAD);
    // The failed re-read settles into a note, not an error state.
    expect(
      await within(drawer).findByText('This may be out of date: it could not be refreshed.', {}, LOAD),
    ).toBeInTheDocument();

    expect(screen.getByRole('dialog', { name: 'Hospital status change' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Reason/)).toHaveValue('Typed before the tab switch');
    expect(within(drawer).getByTestId('hospital-detail')).toHaveTextContent('Nile General');
  });

  it('keeps the revoke dialog busy until the roster no longer lists the admin', async () => {
    granted.add('roles.manage');
    let revoked = false;
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: () => page(revoked ? [] : [SARA]),
      [`POST /hospitals/${NILE.id}/admins/usr_sara/revoke`]: () => {
        revoked = true;
        return envelope({ id: 'x', hospitalId: NILE.id, sessionsRevoked: 1 });
      },
    });
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('Sara Haddad', {}, LOAD);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Revoke Sara Haddad' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Revoke hospital administrator' });
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Left the organisation in December');
    // Hold the roster re-read that follows the revoke.
    const held = hold((url, method) => method === 'GET' && url.includes('/admins'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    await waitFor(() => expect(held.attempts.length).toBeGreaterThan(0), LOAD);
    expect(screen.getByRole('alertdialog', { name: 'Revoke hospital administrator' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Revoke' })).toHaveAttribute('aria-busy', 'true');
    expect(toasts).toEqual([]);

    held.release();
    await waitFor(() =>
      expect(screen.queryByRole('alertdialog', { name: 'Revoke hospital administrator' })).toBeNull(),
    );
    expect(within(drawer).getByText('This hospital has no administrator')).toBeInTheDocument();
    expect(toasts).toContainEqual({ variant: 'success', title: 'Administrator revoked' });
  });

  it('steps back a page when a revocation empties the last one', async () => {
    granted.add('roles.manage');
    const others = Array.from({ length: 20 }, (_, index) => ({
      ...SARA,
      userId: `usr_a${index}`,
      displayName: `Admin ${index + 1}`,
    }));
    const omar = { ...SARA, userId: 'usr_omar', displayName: 'Omar Nassar' };
    let revoked = false;
    const roster = (request: StubbedRequest) => {
      const all = revoked ? others : [...others, omar];
      const pageNumber = Number(request.query.get('page') ?? '1');
      const items = all.slice((pageNumber - 1) * 20, pageNumber * 20);
      return envelope({
        items,
        page: pageNumber,
        pageSize: 20,
        totalItems: all.length,
        totalPages: Math.ceil(all.length / 20),
      });
    };
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () => envelope(NILE),
      [`GET /hospitals/${NILE.id}/admins`]: roster,
      [`POST /hospitals/${NILE.id}/admins/usr_omar/revoke`]: () => {
        revoked = true;
        return envelope({ id: 'x', hospitalId: NILE.id, sessionsRevoked: 0 });
      },
    });
    renderSection();
    const drawer = await openNile();
    await within(drawer).findByText('Admin 1', {}, LOAD);
    await userEvent.click(within(drawer).getByRole('button', { name: /next/i }));
    await within(drawer).findByText('Omar Nassar', {}, LOAD);

    await userEvent.click(within(drawer).getByRole('button', { name: 'Revoke Omar Nassar' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Revoke hospital administrator' });
    await userEvent.type(within(dialog).getByLabelText(/Reason/), 'Moved to another hospital');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Revoke' }));

    expect(await within(drawer).findByText('Admin 1', {}, LOAD)).toBeInTheDocument();
    expect(within(drawer).queryByText('This hospital has no administrator')).toBeNull();
  });
});


/** #288: a read-only list, one row per grant. */
describe('Platform administrators (#288, roles.manage)', () => {
  const grant = (overrides: Record<string, unknown> = {}) => ({
    userId: 'usr_lead',
    displayName: 'Dana Lead',
    startedAt: '2026-11-02T08:00:00.000Z',
    revokedAt: null,
    active: true,
    ...overrides,
  });
  const open = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Platform administrators' }));
    return screen.findByRole('dialog', { name: 'Platform administrators' });
  };
  const reads = (requests: readonly StubbedRequest[]) =>
    requests.filter((request) => request.path === '/platform/admins');

  it('is offered only with roles.manage, and is not read until opened', async () => {
    granted.add('settings.manageSystem');
    const api = stubApi({ 'GET /hospitals': () => page([NILE]) });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);
    expect(screen.queryByRole('button', { name: 'Platform administrators' })).toBeNull();
    expect(reads(api.requests)).toEqual([]);
  });

  it('tells a grant not in force from a revoked one, and offers no write', async () => {
    granted.add('roles.manage');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      'GET /platform/admins': () =>
        page([
          grant(),
          grant({ userId: 'usr_off', displayName: 'Omar Off', active: false }),
          // The same account, granted once before.
          grant({
            startedAt: '2026-10-01T08:00:00.000Z',
            revokedAt: '2026-10-09T08:00:00.000Z',
            active: false,
          }),
        ]),
    });
    renderSection();
    const drawer = await open();
    const rows = await within(drawer).findAllByRole('listitem', {}, LOAD);
    expect(rows).toHaveLength(3);
    expect(within(rows[0]!).getByText('In force')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('Not in force')).toBeInTheDocument();
    expect(within(rows[1]!).queryByText(/^Revoked/)).toBeNull();
    expect(within(rows[2]!).getByText('Revoked')).toBeInTheDocument();
    for (const row of rows) expect(within(row).queryByRole('button')).toBeNull();
    expect(reads(api.requests)[0]?.query.get('status')).toBe('active');
    expect(writes(api.requests)).toEqual([]);
  });

  it('pages, filters and searches on the server, from the first page again', async () => {
    granted.add('roles.manage');
    const api = stubApi({
      'GET /hospitals': () => page([NILE]),
      'GET /platform/admins': ({ query }) =>
        envelope({
          items: [grant()],
          page: Number(query.get('page')),
          pageSize: 20,
          totalItems: 45,
          totalPages: 3,
        }),
    });
    renderSection();
    const drawer = await open();
    await within(drawer).findByText('Dana Lead', {}, LOAD);
    const last = () => reads(api.requests).at(-1)?.query;

    await userEvent.click(within(drawer).getByRole('button', { name: /next/i }));
    await waitFor(() => expect(last()?.get('page')).toBe('2'));
    await userEvent.click(within(drawer).getByRole('combobox', { name: 'Show grants' }));
    await userEvent.click(await screen.findByRole('option', { name: 'All' }));
    await waitFor(() => expect(last()?.get('status')).toBe('all'));
    expect(last()?.get('page')).toBe('1');
    await userEvent.type(
      within(drawer).getByRole('searchbox', { name: 'Search platform administrators' }),
      ' dana ',
    );
    await waitFor(() => expect(last()?.get('q')).toBe('dana'));
  });

  it('says when nothing matches, and offers a retry when the list fails', async () => {
    granted.add('roles.manage');
    let fail = true;
    stubApi({
      'GET /hospitals': () => page([NILE]),
      'GET /platform/admins': () => (fail ? json({ code: 'internal', ref: 'E1' }, 500) : page([])),
    });
    renderSection();
    const drawer = await open();
    const retry = await within(drawer).findByRole('button', { name: /try again|retry/i }, LOAD);
    fail = false;
    await userEvent.click(retry);
    expect(await within(drawer).findByText('No grants to show', {}, LOAD)).toBeInTheDocument();
  });
});
