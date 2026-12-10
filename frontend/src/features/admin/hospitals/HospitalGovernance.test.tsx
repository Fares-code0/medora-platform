import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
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

  it('keeps the dialog open and marks the field when the server refuses with a 422', async () => {
    granted.add('settings.manageSystem');
    stubApi({
      'GET /hospitals': () => page([NILE]),
      'POST /hospitals': () =>
        json({ code: 'validation', fieldErrors: { name: ['A hospital with this name exists'] } }, 422),
    });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Add hospital' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add a hospital' });
    await userEvent.type(within(dialog).getByLabelText(/Hospital name/), 'Nile General');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add hospital' }));

    expect(await within(dialog).findByText('Nothing was changed', {}, LOAD)).toBeInTheDocument();
    expect(within(dialog).getAllByText('A hospital with this name exists').length).toBeGreaterThan(0);
    expect(within(dialog).getByLabelText(/Hospital name/)).toHaveValue('Nile General');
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
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const recorded = globalThis.fetch;
    vi.stubGlobal('fetch', (input: URL | string, init: RequestInit = {}) =>
      String(input).endsWith('/status') ? gate.then(() => recorded(input, init)) : recorded(input, init),
    );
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
    expect(writes(api.requests)).toEqual([]);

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

    release();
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
