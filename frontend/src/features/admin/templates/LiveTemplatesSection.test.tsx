import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { envelope, json, stubApi } from '@/test/api-stub';

import { LiveTemplatesSection } from './LiveTemplatesSection';

/**
 * Document templates live (API §18, M23.5): loading, empty, error with retry,
 * the 403 wording, create / edit / duplicate / archive / delete against the
 * server, and its refusals reported without a fake success.
 */

const toast = vi.fn();
vi.mock('@/app/providers', () => ({
  useToast: () => ({ toast }),
}));

const LOAD = { timeout: 3_000 };
vi.setConfig({ testTimeout: 15_000 });

const LIST = 'GET /administration/document-templates';

function row(overrides: Record<string, unknown> = {}) {
  return {
    id: 't1',
    name: 'Standard prescription',
    kind: 'prescription',
    description: 'Default layout',
    usageCount: 12,
    archived: false,
    ...overrides,
  };
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LiveTemplatesSection />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  // jsdom has no <dialog> modal API; the Drawer and Modal primitives need one.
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

describe('LiveTemplatesSection', () => {
  it('lists active templates with server usage, hiding archived ones by default', async () => {
    stubApi({
      [LIST]: () => envelope([row(), row({ id: 't2', name: 'Old form', archived: true })]),
    });
    renderSection();

    expect(await screen.findByText('Standard prescription', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('12 uses')).toBeInTheDocument();
    expect(screen.queryByText('Old form')).not.toBeInTheDocument();
  });

  it('shows archived templates under the Archived filter and says when none match', async () => {
    stubApi({ [LIST]: () => envelope([row()]) });
    renderSection();
    await screen.findByText('Standard prescription', {}, LOAD);

    await userEvent.click(screen.getByRole('combobox', { name: 'Filter templates' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Archived' }));
    expect(await screen.findByText('No templates match this filter.')).toBeInTheDocument();
  });

  it('says so when no template exists', async () => {
    stubApi({ [LIST]: () => envelope([]) });
    renderSection();
    expect(
      await screen.findByText('No document templates have been created yet.', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('offers Retry after a failure and recovers', async () => {
    let calls = 0;
    stubApi({
      [LIST]: () => {
        calls += 1;
        return calls === 1 ? json({ code: 'server_error' }, 500) : envelope([row()]);
      },
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: /retry/i }, LOAD));
    expect(await screen.findByText('Standard prescription', {}, LOAD)).toBeInTheDocument();
  });

  it('words a 403 on load as a missing permission', async () => {
    stubApi({ [LIST]: () => json({ code: 'forbidden' }, 403) });
    renderSection();
    expect(
      await screen.findByText(
        'Your account does not hold the permission this section needs.',
        {},
        LOAD,
      ),
    ).toBeInTheDocument();
  });

  it('creates a template with the server contract and closes on success', async () => {
    const api = stubApi({
      [LIST]: () => envelope([]),
      'POST /administration/document-templates': () =>
        envelope(row({ id: 'n1', name: 'Sick note', kind: 'certificate', description: null })),
    });
    renderSection();
    await screen.findByText('No document templates have been created yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New template' }));
    const drawer = await screen.findByRole('dialog', { name: 'New template' });
    await userEvent.type(within(drawer).getByLabelText(/Name/), 'Sick note');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create' }));

    expect(await screen.findByText('Sick note', {}, LOAD)).toBeInTheDocument();
    // Kind defaults to prescription; an empty description is not sent.
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'Sick note',
      kind: 'prescription',
    });
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Template created' });
  });

  it('reads the list again when a template is added after the list failed to load', async () => {
    let stored = false;
    stubApi({
      [LIST]: () =>
        stored
          ? envelope([row(), row({ id: 'n1', name: 'Sick note' })])
          : json({ code: 'server_error' }, 500),
      'POST /administration/document-templates': () => {
        stored = true;
        return envelope(row({ id: 'n1', name: 'Sick note' }));
      },
    });
    renderSection();
    await screen.findByRole('button', { name: /retry/i }, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New template' }));
    const drawer = await screen.findByRole('dialog', { name: 'New template' });
    await userEvent.type(within(drawer).getByLabelText(/Name/), 'Sick note');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create' }));

    // The rows nobody could read are there too, not only the new one.
    expect(await screen.findByText('Sick note', {}, LOAD)).toBeInTheDocument();
    expect(await screen.findByText('Standard prescription', {}, LOAD)).toBeInTheDocument();
  });

  it('validates locally: a name is required and nothing is sent', async () => {
    const api = stubApi({ [LIST]: () => envelope([]) });
    renderSection();
    await screen.findByText('No document templates have been created yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New template' }));
    const drawer = await screen.findByRole('dialog', { name: 'New template' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create' }));

    expect(await within(drawer).findByText('Give the template a name.')).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
  });

  it('keeps the draft open and reports the server detail on a 422', async () => {
    stubApi({
      [LIST]: () => envelope([]),
      'POST /administration/document-templates': () =>
        json({ code: 'validation_failed', fieldErrors: { name: ['Name is already used'] } }, 422),
    });
    renderSection();
    await screen.findByText('No document templates have been created yet.', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'New template' }));
    const drawer = await screen.findByRole('dialog', { name: 'New template' });
    await userEvent.type(within(drawer).getByLabelText(/Name/), 'Sick note');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Create' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Could not save the template',
        description: 'Name is already used.',
      }),
    );
    expect(screen.getByRole('dialog', { name: 'New template' })).toBeInTheDocument();
    expect(within(drawer).getByLabelText(/Name/)).toHaveValue('Sick note');
  });

  it('edits through PATCH, sending only what changed', async () => {
    const api = stubApi({
      [LIST]: () => envelope([row()]),
      'PATCH /administration/document-templates/t1': () =>
        envelope(row({ name: 'Prescription v2' })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Edit template' });
    const name = within(drawer).getByLabelText(/Name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'Prescription v2');
    await userEvent.click(within(drawer).getByRole('button', { name: 'Save changes' }));

    expect(await screen.findByText('Prescription v2', {}, LOAD)).toBeInTheDocument();
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      name: 'Prescription v2',
    });
  });

  it('archives through PATCH, moving the row out of Active', async () => {
    const api = stubApi({
      [LIST]: () => envelope([row()]),
      'PATCH /administration/document-templates/t1': () => envelope(row({ archived: true })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }, LOAD));

    await waitFor(() =>
      expect(screen.queryByText('Standard prescription')).not.toBeInTheDocument(),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      archived: true,
    });
  });

  it('duplicates through POST without server-owned fields', async () => {
    const api = stubApi({
      [LIST]: () => envelope([row()]),
      'POST /administration/document-templates': () =>
        envelope(row({ id: 't9', name: 'Standard prescription (copy)', usageCount: 0 })),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Duplicate' }, LOAD));

    expect(await screen.findByText('Standard prescription (copy)', {}, LOAD)).toBeInTheDocument();
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      name: 'Standard prescription (copy)',
      kind: 'prescription',
      description: 'Default layout',
    });
  });

  it('deletes only after confirmation', async () => {
    const api = stubApi({
      [LIST]: () => envelope([row()]),
      'DELETE /administration/document-templates/t1': () => new Response(null, { status: 204 }),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Delete' }, LOAD));
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);

    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete template' }));

    await waitFor(() =>
      expect(screen.queryByText('Standard prescription')).not.toBeInTheDocument(),
    );
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Template deleted' });
  });

  it('reports a refused write in the server wording, refetches and fakes no success', async () => {
    let lists = 0;
    stubApi({
      [LIST]: () => {
        lists += 1;
        return envelope([row()]);
      },
      'PATCH /administration/document-templates/t1': () =>
        json({ code: 'conflict', detail: 'It was changed meanwhile' }, 409),
    });
    renderSection();

    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }, LOAD));

    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith({
        variant: 'error',
        title: 'Could not save the template',
        description: 'It was changed meanwhile.',
      }),
    );
    await waitFor(() => expect(lists).toBeGreaterThan(1));
    expect(screen.getByText('Standard prescription')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ variant: 'info' }));
  });
});

/** #534: an edit names the version it was made on, and a stale one is refused. */
describe('LiveTemplatesSection when the template changed after it was opened', () => {
  it('shows the latest version with the typed change on top, then saves it', async () => {
    const BEFORE = '2026-12-01T08:00:00.000Z';
    const LATER = '2026-12-01T09:00:00.000Z';
    const tag = (iso: string) => `W/"${String(Date.parse(iso))}"`;
    let current = row({ updatedAt: BEFORE });
    const api = stubApi({
      [LIST]: () => envelope([current]),
      'PATCH /administration/document-templates/t1': ({ headers, body }) => {
        if (headers['If-Match'] === tag(LATER)) return envelope({ ...current, ...(body as object) });
        current = row({ kind: 'referral', updatedAt: LATER });
        return json({ code: 'stale_write' }, 409);
      },
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }, LOAD));
    const drawer = await screen.findByRole('dialog', { name: /Edit/ });
    const name = within(drawer).getByLabelText(/Name|name/);
    await userEvent.clear(name);
    await userEvent.type(name, 'My form');
    const save = within(drawer).getByRole('button', { name: /Save/ });
    await userEvent.click(save);

    expect(await within(drawer).findByRole('alert', {}, LOAD)).toHaveTextContent(
      /Your changes were not saved/,
    );
    expect(within(drawer).getByLabelText(/Name|name/)).toHaveValue('My form');

    await userEvent.click(save);
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ variant: 'success' })),
    );
    // The colleague's new kind is not sent back as the old one.
    expect(
      api.requests
        .filter((request) => request.method === 'PATCH')
        .map(({ headers, body }) => [headers['If-Match'], body]),
    ).toEqual([
      [tag(BEFORE), { name: 'My form' }],
      [tag(LATER), { name: 'My form' }],
    ]);
  });

  it('names the version when it archives, and says when that is refused', async () => {
    const api = stubApi({
      [LIST]: () => envelope([row({ updatedAt: '2026-12-01T08:00:00.000Z' })]),
      'PATCH /administration/document-templates/t1': () =>
        json({ code: 'precondition_failed' }, 412),
    });
    renderSection();
    await userEvent.click(await screen.findByRole('button', { name: 'Archive' }, LOAD));
    await waitFor(() =>
      expect(toast).toHaveBeenLastCalledWith(
        expect.objectContaining({
          variant: 'error',
          description: expect.stringContaining('your change was not saved') as string,
        }),
      ),
    );
    expect(
      api.requests.find((request) => request.method === 'PATCH')?.headers['If-Match'],
    ).toBe(`W/"${String(Date.parse('2026-12-01T08:00:00.000Z'))}"`);
  });
});
