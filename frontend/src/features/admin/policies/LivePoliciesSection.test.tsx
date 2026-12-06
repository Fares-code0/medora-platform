import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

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

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LivePoliciesSection />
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
