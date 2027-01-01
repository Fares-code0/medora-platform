import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { LivePoliciesSection } from './LivePoliciesSection';

/**
 * Policies live (API section 18, M23.5): loading, empty, error with retry, the
 * 403 wording, publish / revise / retire against the server, PATCH of changed
 * fields only (never `version`), and refusals reported without a fake success.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 'p1',
    title: 'Hand hygiene',
    category: 'Infection control',
    summary: 'Wash hands.',
    version: '3',
    updatedAt: '2026-12-01T08:00:00.000Z',
    ...overrides,
  };
}

function renderSection(scope: 'platform' | 'hospital' = 'hospital') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LivePoliciesSection
          {...(scope === 'hospital' ? { scope, ownHospitalId: 'h1' } : { scope })}
        />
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
});

describe('LivePoliciesSection', () => {
  it('lists the server rows with the server version', async () => {
    stubApi({ 'GET /administration/policies': () => envelope([row()]) });
    renderSection();
    expect(await screen.findByText('Hand hygiene', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Version 3')).toBeInTheDocument();
  });

  it('filters client-side over the fetched list', async () => {
    stubApi({
      'GET /administration/policies': () =>
        envelope([row(), row({ id: 'p2', title: 'Fire safety', summary: 'Exits.' })]),
    });
    renderSection();
    await screen.findByText('Hand hygiene', {}, LOAD);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search policies' }), 'fire');
    expect(screen.queryByText('Hand hygiene')).not.toBeInTheDocument();
    expect(screen.getByText('Fire safety')).toBeInTheDocument();
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search policies' }), 'zzz');
    expect(await screen.findByText('No policies match these filters.')).toBeInTheDocument();
  });

  it('says so when nothing has been published', async () => {
    stubApi({ 'GET /administration/policies': () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No policies have been published yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      'GET /administration/policies': () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Hand hygiene', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ 'GET /administration/policies': () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('publishes a policy sending no version', async () => {
    const api = stubApi({
      'GET /administration/policies': () => envelope([]),
      'POST /administration/policies': () =>
        envelope(row({ id: 'n1', title: 'Visitors', version: '1' })),
    });
    renderSection();
    await screen.findByText('No policies have been published yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Publish policy' }));
    const drawer = await screen.findByRole('dialog', { name: 'Publish policy' });
    await userEvent.type(within(drawer).getByLabelText(/Policy title/), 'Visitors');
    await userEvent.type(within(drawer).getByLabelText(/Category/), 'Safety');
    await userEvent.type(within(drawer).getByLabelText(/Summary/), 'Two at a time.');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Publish' }));

    expect(await screen.findByText('Visitors', {}, LOAD)).toBeInTheDocument();
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      title: 'Visitors',
      category: 'Safety',
      summary: 'Two at a time.',
    });
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Policy published' });
  });

  it('reads the list again when a policy is added after the list failed to load', async () => {
    let stored = false;
    stubApi({
      'GET /administration/policies': () =>
        stored
          ? envelope([row(), row({ id: 'n1', title: 'Visitors' })])
          : json({ code: 'server_error' }, 500),
      'POST /administration/policies': () => {
        stored = true;
        return envelope(row({ id: 'n1', title: 'Visitors' }));
      },
    });
    renderSection();
    await screen.findByRole('button', { name: /retry/i }, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Publish policy' }));
    const drawer = await screen.findByRole('dialog', { name: 'Publish policy' });
    await userEvent.type(within(drawer).getByLabelText(/Policy title/), 'Visitors');
    await userEvent.type(within(drawer).getByLabelText(/Category/), 'Safety');
    await userEvent.type(within(drawer).getByLabelText(/Summary/), 'Two at a time.');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Publish' }));

    // The rows nobody could read are there too, not only the new one.
    expect(await screen.findByText('Visitors', {}, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('Hand hygiene', {}, LOAD)).toBeInTheDocument();
  });

  it('validates locally before sending', async () => {
    const api = stubApi({ 'GET /administration/policies': () => envelope([]) });
    renderSection();
    await screen.findByText('No policies have been published yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Publish policy' }));
    const drawer = await screen.findByRole('dialog', { name: 'Publish policy' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Publish' }));

    expect(await within(drawer).findByText('Name the policy.')).toBeInTheDocument();
    expect(within(drawer).getByText('Enter a category.')).toBeInTheDocument();
    expect(within(drawer).getByText('Summarise the policy.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('revises through PATCH, sending only what changed and never the version', async () => {
    const api = stubApi({
      'GET /administration/policies': () => envelope([row()]),
      'PATCH /administration/policies/p1': () =>
        envelope(row({ title: 'Hand hygiene v2', version: '4' })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Revise Hand hygiene' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Revise policy' });
    const title = within(drawer).getByLabelText(/Policy title/);
    await userEvent.clear(title);
    await userEvent.type(title, 'Hand hygiene v2');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save revision' }));

    expect(await screen.findByText('Hand hygiene v2', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Version 4')).toBeInTheDocument();
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      title: 'Hand hygiene v2',
    });
  });

  it('keeps the draft open on a 422, reporting the server detail, then refetches', async () => {
    const api = stubApi({
      'GET /administration/policies': () => envelope([row()]),
      'PATCH /administration/policies/p1': () =>
        json({ code: 'validation_failed', fieldErrors: { title: ['Title is too long'] } }, 422),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Revise Hand hygiene' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Revise policy' });
    await userEvent.type(within(drawer).getByLabelText(/Policy title/), '!');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save revision' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the policy',
        description: 'Title is too long.',
      }),
    );
    expect(screen.getByRole('dialog', { name: 'Revise policy' })).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/Policy title/)).toHaveValue('Hand hygiene!');
    await waitFor(() =>
      expect(api.requests.filter((request) => request.method === 'GET').length).toBeGreaterThan(1),
    );
  });

  it('confirms before retiring, then removes the row', async () => {
    const api = stubApi({
      'GET /administration/policies': () => envelope([row()]),
      'DELETE /administration/policies/p1': () => new Response(null, { status: 204 }),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Retire Hand hygiene' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.click(await screen.findByRole('button', { name: 'Retire policy' }));

    await waitFor(() => expect(screen.queryByText('Hand hygiene')).not.toBeInTheDocument());
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Policy retired' });
  });

  it('keeps the row and reports a refused retire', async () => {
    stubApi({
      'GET /administration/policies': () => envelope([row()]),
      'DELETE /administration/policies/p1': () => json({ code: 'forbidden' }, 403),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Retire Hand hygiene' }, LOAD));
    await userEvent.click(await screen.findByRole('button', { name: 'Retire policy' }));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not retire the policy',
        description: 'Your account does not hold the permission this needs. Nothing was changed.',
      }),
    );
    expect(await screen.findByText('Hand hygiene')).toBeInTheDocument();
  });
});

describe('LivePoliciesSection in the hospital scope', () => {
  // The same labels the platform tier must not show, so that test cannot pass on a typo.
  it('offers every write control', async () => {
    stubApi({ 'GET /administration/policies': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Hand hygiene', {}, LOAD);
    expect(screen.getByRole('button', { name: 'Publish policy' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Revise Hand hygiene' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retire Hand hygiene' })).toBeInTheDocument();
  });

  it('sends no hospital of its own and offers no hospital filter', async () => {
    const api = stubApi({ 'GET /administration/policies': () => envelope([row()]) });
    renderSection('hospital');
    await screen.findByText('Hand hygiene', {}, LOAD);
    const reads = api.requests.filter((request) => request.path === '/administration/policies');
    expect(reads.length).toBeGreaterThan(0);
    for (const request of reads) {
      expect(request.query.has('hospitalId')).toBe(false);
    }
    expect(api.requests.some((request) => request.path === '/hospitals')).toBe(false);
  });
});

/**
 * #261 (D-02): a Platform Admin reads every hospital's rows and may filter by
 * `?hospitalId=`, but every write answers 403. No write control is offered.
 */
describe('LivePoliciesSection on the platform tier', () => {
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
    stubApi({ 'GET /administration/policies': () => envelope([row()]) });
    renderSection('platform');
    await screen.findByText('Hand hygiene', {}, LOAD);
    expect(screen.getByText(/Policies belong to a hospital/)).toBeInTheDocument();
    expect(screen.getByText(/Older policies with no hospital/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish policy' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Revise Hand hygiene' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retire Hand hygiene' })).not.toBeInTheDocument();
  });

  it('narrows the list to one hospital with ?hospitalId=', async () => {
    const api = stubApi({
      'GET /administration/policies': () => envelope([row()]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Hand hygiene', {}, LOAD);
    const reads = () =>
      api.requests.filter((request) => request.path === '/administration/policies');
    expect(reads()[0]?.query.get('hospitalId')).toBeNull();
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    await waitFor(() =>
      expect(reads().some((request) => request.query.get('hospitalId') === NILE.id)).toBe(true),
    );
  });

  it('clears the category when the hospital changes, so its policies are not hidden', async () => {
    stubApi({
      'GET /administration/policies': (request) =>
        envelope([
          request.query.get('hospitalId') === NILE.id
            ? row({ id: 'p2', title: 'Visiting hours', category: 'Visitors' })
            : row({ category: 'Infection control' }),
        ]),
      'GET /hospitals': () => pageOf([NILE]),
    });
    renderSection('platform');
    await screen.findByText('Hand hygiene', {}, LOAD);
    await userEvent.click(screen.getByRole('combobox', { name: 'Filter by category' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Infection control' }));
    await userEvent.click(
      await screen.findByRole('combobox', { name: 'Filter by hospital' }, LOAD),
    );
    await userEvent.click(await screen.findByRole('option', { name: 'Nile General' }));
    expect(await screen.findByText('Visiting hours')).toBeInTheDocument();
  });
});

/** #534: a revision names the version it was made on, and a stale one is refused. */
describe('LivePoliciesSection when the policy changed after it was opened', () => {
  it('shows the latest text with the typed change on top, then saves it', async () => {
    const LATER = '2026-12-01T09:00:00.000Z';
    const tag = (iso: string) => `W/"${String(Date.parse(iso))}"`;
    let current = row();
    const api = stubApi({
      'GET /administration/policies': () => envelope([current]),
      'PATCH /administration/policies/p1': ({ headers, body }) => {
        if (headers['If-Match'] === tag(LATER)) return envelope({ ...current, ...(body as object) });
        current = row({ category: 'Nursing', summary: 'Wash for 20 s.', version: '4', updatedAt: LATER });
        return json({ code: 'precondition_failed' }, 412);
      },
    });
    renderSection();
    await userEvent.click(
      await screen.findByRole('button', { name: /Revise|Edit/ }, LOAD),
    );
    const drawer = await screen.findByRole('dialog', { name: /policy/i });
    const summary = within(drawer).getByLabelText(/Summary/);
    await userEvent.clear(summary);
    await userEvent.type(summary, 'Use gel.');
    const save = within(drawer).getByRole('button', { name: /Save/ });
    await userEvent.click(save);

    const alert = await within(drawer).findByRole('alert', {}, LOAD);
    expect(within(alert).getByText('Wash for 20 s.')).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/Category/)).toHaveValue('Nursing');
    expect(within(drawer).getByLabelText(/Summary/)).toHaveValue('Use gel.');

    await userEvent.click(save);
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'success' })),
    );
    expect(
      api.requests
        .filter((request) => request.method === 'PATCH')
        .map(({ headers, body }) => [headers['If-Match'], body]),
    ).toEqual([
      [tag('2026-12-01T08:00:00.000Z'), { summary: 'Use gel.' }],
      [tag(LATER), { summary: 'Use gel.' }],
    ]);
  });
});
