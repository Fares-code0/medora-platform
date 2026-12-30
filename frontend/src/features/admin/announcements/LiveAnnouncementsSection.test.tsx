import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LiveAnnouncementsSection } from './LiveAnnouncementsSection';

/**
 * Announcements live (API §18, M23.5): loading, empty, error with retry, the
 * 403 wording, create / pin / archive / edit against the server, and the
 * server's own refusals (409, 422) reported without a fake success.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

// Waits stay inside vitest's per-test budget (raised below), so a slow run
// fails on the wait that stalled.
const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });
const FUTURE = '2099-12-31T21:59:59.000Z';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'a1',
    title: 'Fire drill',
    body: 'Friday at 10:00.',
    priority: 'high',
    pinned: false,
    archived: false,
    createdAt: '2026-12-01T08:00:00.000Z',
    expiresAt: null,
    ...overrides,
  };
}

function renderSection(scope: 'platform' | 'hospital' = 'hospital') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveAnnouncementsSection
          {...(scope === 'hospital' ? { scope, ownHospitalId: 'h1' } : { scope })}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  // jsdom has no <dialog> modal API; the Drawer primitive needs one.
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
});

describe('LiveAnnouncementsSection', () => {
  it('lists the server rows, requesting expired and archived ones too', async () => {
    const api = stubApi({
      'GET /administration/announcements': () =>
        envelope([row(), row({ id: 'a2', title: 'Old notice', archived: true })]),
    });
    renderSection();

    expect(await screen.findByText('Fire drill', {}, LOAD)).toBeInTheDocument();
    // The default filter is Active, so the archived notice is not shown.
    expect(screen.queryByText('Old notice')).not.toBeInTheDocument();
    expect(api.requests[0]?.query.get('includeExpired')).toBe('true');
    // The server sends no author, so none is invented.
    expect(screen.queryByText('Dr. Lena Hart')).not.toBeInTheDocument();
  });

  it('shows an expired notice only under All, marked Expired', async () => {
    stubApi({
      'GET /administration/announcements': () =>
        envelope([row({ id: 'e1', title: 'Lapsed', expiresAt: '2020-01-01T00:00:00.000Z' })]),
    });
    renderSection();

    expect(
      await screen.findByText('No announcements match these filters.', {}, LOAD),
    ).toBeInTheDocument();
    await userEvent.click(screen.getByRole('combobox', { name: 'Filter announcements' }));
    await userEvent.click(await screen.findByRole('option', { name: 'All' }));
    expect(await screen.findByText('Lapsed')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
  });

  it('says so when nothing has been posted', async () => {
    stubApi({ 'GET /administration/announcements': () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No announcements have been posted yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/announcements': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Fire drill', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission, not a transient fault', async () => {
    stubApi({ 'GET /administration/announcements': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('pins through PATCH and reflects the server row', async () => {
    const api = stubApi({
      'GET /administration/announcements': () => envelope([row()]),
      'PATCH /administration/announcements/a1': () => envelope(row({ pinned: true })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Pin' }, LOAD));

    expect(await screen.findByRole('button', { name: 'Unpin' }, LOAD)).toBeInTheDocument();
    const patch = api.requests.find((request) => request.method === 'PATCH');
    expect(patch?.body).toEqual({ pinned: true });
  });

  it('archives (and unpins) through PATCH, moving the row out of Active', async () => {
    const api = stubApi({
      'GET /administration/announcements': () => envelope([row({ pinned: true })]),
      'PATCH /administration/announcements/a1': () =>
        envelope(row({ pinned: false, archived: true })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }, LOAD));

    await waitFor(() => expect(screen.queryByText('Fire drill')).not.toBeInTheDocument());
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      archived: true,
      pinned: false,
    });
  });

  it('creates an announcement with the server contract and closes on success', async () => {
    const api = stubApi({
      'GET /administration/announcements': () => envelope([]),
      'POST /administration/announcements': () =>
        envelope(row({ id: 'n1', title: 'Flu clinic', priority: 'normal' })),
    });
    renderSection();
    await screen.findByText('No announcements have been posted yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New announcement' }));
    const drawer = await screen.findByRole('dialog', { name: 'New announcement' });
    await userEvent.type(within(drawer).getByLabelText(/Title/), 'Flu clinic');
    await userEvent.type(within(drawer).getByLabelText(/Message/), 'Vaccines on Monday.');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Post' }));

    expect(await screen.findByText('Flu clinic', {}, LOAD)).toBeInTheDocument();
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      title: 'Flu clinic',
      body: 'Vaccines on Monday.',
      priority: 'normal',
      pinned: false,
      expiresAt: null,
    });
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Announcement posted' });
  });

  it('reads the list again when an announcement is added after the list failed to load', async () => {
    let stored = false;
    stubApi({
      'GET /administration/announcements': () =>
        stored
          ? envelope([row(), row({ id: 'n1', title: 'Flu clinic' })])
          : json({ code: 'server_error' }, 500),
      'POST /administration/announcements': () => {
        stored = true;
        return envelope(row({ id: 'n1', title: 'Flu clinic' }));
      },
    });
    renderSection();
    await screen.findByRole('button', { name: /retry/i }, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New announcement' }));
    const drawer = await screen.findByRole('dialog', { name: 'New announcement' });
    await userEvent.type(within(drawer).getByLabelText(/Title/), 'Flu clinic');
    await userEvent.type(within(drawer).getByLabelText(/Message/), 'Vaccines on Monday.');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Post' }));

    // The rows nobody could read are there too, not only the new one.
    expect(await screen.findByText('Flu clinic', {}, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('Fire drill', {}, LOAD)).toBeInTheDocument();
  });

  it('validates locally: a message is required and an expiry cannot be in the past', async () => {
    const api = stubApi({ 'GET /administration/announcements': () => envelope([]) });
    renderSection();
    await screen.findByText('No announcements have been posted yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New announcement' }));
    const drawer = await screen.findByRole('dialog', { name: 'New announcement' });
    await userEvent.type(within(drawer).getByLabelText(/Title/), 'X');
    await userEvent.type(within(drawer).getByLabelText(/Expiry/), '2020-01-01');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Post' }));

    expect(await within(drawer).findByText('Write the message.')).toBeInTheDocument();
    expect(
      within(drawer).getByText('The expiry must be a day that has not passed.'),
    ).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('keeps the draft open and reports the server detail on a 422', async () => {
    stubApi({
      'GET /administration/announcements': () => envelope([]),
      'POST /administration/announcements': () =>
        json(
          {
            code: 'validation_failed',
            fieldErrors: { expiresAt: ['An announcement cannot expire in the past'] },
          },
          422,
        ),
    });
    renderSection();
    await screen.findByText('No announcements have been posted yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New announcement' }));
    const drawer = await screen.findByRole('dialog', { name: 'New announcement' });
    await userEvent.type(within(drawer).getByLabelText(/Title/), 'Flu clinic');
    await userEvent.type(within(drawer).getByLabelText(/Message/), 'Vaccines.');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Post' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the announcement',
        description: 'An announcement cannot expire in the past.',
      }),
    );
    expect(screen.getByRole('dialog', { name: 'New announcement' })).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/Title/)).toHaveValue('Flu clinic');
  });

  it('reports a 403 on a write in the permission wording and a 409 in the server wording', async () => {
    let call = 0;
    stubApi({
      'GET /administration/announcements': () => envelope([row()]),
      'PATCH /administration/announcements/a1': () => {
        call += 1;
        return call === 1
          ? json({ code: 'forbidden' }, 403)
          : json({ code: 'conflict', detail: 'It was changed meanwhile' }, 409);
      },
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Pin' }, LOAD));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not save the announcement',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Pin' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not save the announcement',
        description: 'It was changed meanwhile.',
      }),
    );
  });

  it('edits through PATCH, sending only what changed', async () => {
    const api = stubApi({
      'GET /administration/announcements': () => envelope([row({ expiresAt: FUTURE })]),
      'PATCH /administration/announcements/a1': () =>
        envelope(row({ title: 'Fire drill (moved)', expiresAt: FUTURE })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Edit announcement' });
    const title = within(drawer).getByLabelText(/Title/);
    await userEvent.clear(title);
    await userEvent.type(title, 'Fire drill (moved)');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Fire drill (moved)', {}, LOAD)).toBeInTheDocument();
    // Untouched fields stay out: no If-Match here, so re-sending them would
    // undo another administrator's concurrent change.
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      title: 'Fire drill (moved)',
    });
  });
});

describe('LiveAnnouncementsSection in the hospital scope', () => {
  // The same labels the platform tier must not show, so that test cannot pass on a typo.
  it('offers every write control', async () => {
    stubApi({ 'GET /administration/announcements': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Fire drill', {}, LOAD);
    expect(screen.getByRole('button', { name: 'New announcement' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pin' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Archive' })).toBeInTheDocument();
  });

  it('sends no hospital of its own and offers no hospital filter', async () => {
    const api = stubApi({ 'GET /administration/announcements': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Fire drill', {}, LOAD);
    const reads = api.requests.filter(
      (request) => request.path === '/administration/announcements',
    );
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) {
      expect(request.query.has('hospitalId')).toBe(false);
      expect(request.query.get('includeExpired')).toBe('true');
    }
    expect(api.requests.some((request) => request.path === '/hospitals')).toBe(false);
  });
});

/**
 * #261 (D-02): a Platform Admin reads every hospital's rows and may filter by
 * `?hospitalId=`, but every write answers 403. No write control is offered.
 */
describe('LiveAnnouncementsSection on the platform tier', () => {
  const NILE = {
    id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0001',
    publicId: 'hsp_nile',
    name: 'Nile General',
    legalName: null,
    status: 'ACTIVE',
    timezone: 'Africa/Cairo',
    phone: null,
    email: null,
    createdAt: '2026-11-01T08:00:00.000Z',
    updatedAt: '2026-12-01T08:00:00.000Z',
  };

  it('is read-only: no write control, and says why', async () => {
    stubApi({ 'GET /administration/announcements': () => envelope([row()]) });
    renderSection('platform');
    await screen.findByText('Fire drill', {}, LOAD);
    expect(screen.getByText(/Announcements belong to a hospital/)).toBeInTheDocument();
    expect(screen.getByText(/Older announcements with no hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'New announcement' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Pin' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Archive' })).not.toBeInTheDocument();
  });

  it('narrows the list to one hospital with ?hospitalId=', async () => {
    const api = stubApi({
      'GET /administration/announcements': () => envelope([row()]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Fire drill', {}, LOAD);
    const reads = () =>
      api.requests.filter((request) => request.path === '/administration/announcements');
    expect(reads()[0]?.query.get('hospitalId')).toBeNull();
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    await waitFor(() =>
      expect(reads().some((request) => request.query.get('hospitalId') === NILE.id)).toBe(true),
    );
  });
});
