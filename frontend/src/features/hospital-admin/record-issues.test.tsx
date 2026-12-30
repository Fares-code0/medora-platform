import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';

import { RecordIssuesPage } from './pages/RecordIssuesPage';

/**
 * The reported record issues queue (WEB-02, API §6.9), against the API
 * stubbed at `fetch`, with bodies shaped as `RecordIssueView`.
 */

const { toast, invalidateScope } = vi.hoisted(() => ({
  toast: vi.fn(),
  invalidateScope: vi.fn(),
}));

vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: (): AdminScopeState => ({
    status: 'ready',
    scope: { type: 'hospital', hospital: { id: 'h-1', name: 'Al Noor Hospital' } },
  }),
  useInvalidateAdminScope: () => invalidateScope,
}));
vi.mock('@/app/providers', () => ({ useToast: () => ({ toast }) }));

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
  toast.mockReset();
  invalidateScope.mockReset();
  vi.unstubAllGlobals();
});

const LIST = 'GET /admin/record-issues';
const PATCH = 'PATCH /admin/record-issues/i-1';

function issue(over: Record<string, unknown> = {}) {
  return {
    id: 'i-1',
    status: 'open',
    description: 'The diagnosis lists the left knee; the imaging says right.',
    record: {
      id: 'MR-10001',
      status: 'completed',
      visitDate: '2026-10-04T00:00:00.000Z',
      department: 'Orthopedics',
    },
    patientId: 'PT-1003',
    reportedBy: { id: 'usr_1', name: 'Dr. Amelia Chen' },
    reportedAt: '2026-10-05T09:00:00.000Z',
    resolvedBy: null,
    resolvedAt: null,
    updatedAt: '2026-10-05T09:00:00.000Z',
    availableActions: ['investigating', 'resolved'],
    ...over,
  };
}

function page(items: readonly unknown[], totalItems = items.length, number = 1) {
  return envelope({
    items,
    page: number,
    pageSize: 20,
    totalItems,
    totalPages: Math.ceil(totalItems / 20),
  });
}

function tree() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <RecordIssuesPage />
    </QueryClientProvider>
  );
}

const lists = (requests: readonly StubbedRequest[]) =>
  requests.filter((request) => request.method === 'GET');

async function openResolve() {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Mark the issue on MR-10001 resolved' }),
  );
  return screen.findByRole('alertdialog');
}

describe('the list', () => {
  it('opens on open issues, showing the record, the report and no patient identity', async () => {
    const api = stubApi({ [LIST]: () => page([issue()]) });
    render(tree());

    expect(await screen.findByText('MR-10001')).toBeInTheDocument();
    expect(screen.getByText(/lists the left knee/)).toBeInTheDocument();
    expect(screen.getByText('Dr. Amelia Chen')).toBeInTheDocument();
    expect(screen.getByText('PT-1003')).toBeInTheDocument();
    // A calendar day, not an instant shifted by the device's zone.
    expect(screen.getByText('Visit on Oct 4, 2026')).toBeInTheDocument();
    expect(api.requests[0]?.query.get('status')).toBe('open');
    // The server takes the hospital from the session.
    expect(api.requests[0]?.query.has('hospitalId')).toBe(false);
  });

  it('sends the status filter and the page to the server', async () => {
    const api = stubApi({
      [LIST]: (request) => page([issue()], 45, Number(request.query.get('page'))),
    });
    render(tree());
    await userEvent.click(await screen.findByRole('button', { name: /next/i }));
    await waitFor(() => expect(lists(api.requests).at(-1)?.query.get('page')).toBe('2'));

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Resolved' }));
    await waitFor(() => expect(lists(api.requests).at(-1)?.query.get('status')).toBe('resolved'));
    expect(lists(api.requests).at(-1)?.query.get('page')).toBe('1');
  });

  it('offers only the moves the server allows', async () => {
    stubApi({
      [LIST]: () =>
        page([
          issue({
            status: 'resolved',
            availableActions: [],
            resolvedBy: { id: 'usr_2', name: 'Hana Admin' },
            resolvedAt: '2026-10-06T09:00:00.000Z',
          }),
        ]),
    });
    render(tree());
    expect(await screen.findByText('Hana Admin')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /MR-10001/ })).not.toBeInTheDocument();
  });

  it('says an empty queue is empty', async () => {
    stubApi({ [LIST]: () => page([]) });
    render(tree());
    expect(await screen.findByText('No record issues with this status')).toBeInTheDocument();
  });

  it('explains a refusal without a retry, and re-reads the scope', async () => {
    stubApi({ [LIST]: () => json({ code: 'hospital_scope_required', message: 'no' }, 403) });
    render(tree());
    expect(await screen.findByText(/not assigned to a hospital any more/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /try again/i })).not.toBeInTheDocument();
    expect(invalidateScope).toHaveBeenCalled();
  });
});

describe('moving an issue', () => {
  it('resolves once however often it is pressed, then reads the list again', async () => {
    let status = 'open';
    const api = stubApi({
      [LIST]: () => page(status === 'open' ? [issue()] : []),
      [PATCH]: () => {
        status = 'resolved';
        return envelope(issue({ status, availableActions: [] }));
      },
    });
    render(tree());
    const dialog = await openResolve();
    expect(within(dialog).getByText(/does not correct the medical record/)).toBeInTheDocument();
    const confirm = within(dialog).getByRole('button', { name: 'Mark resolved' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);

    expect(await screen.findByText('No record issues with this status')).toBeInTheDocument();
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    const writes = api.requests.filter((request) => request.method === 'PATCH');
    expect(writes.map((request) => request.body)).toEqual([{ status: 'resolved' }]);
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'success', title: 'Issue on MR-10001 resolved' }),
    );
  });

  it('starts a review', async () => {
    const api = stubApi({
      [LIST]: () => page([issue()]),
      [PATCH]: () => envelope(issue({ status: 'investigating', availableActions: ['resolved'] })),
    });
    render(tree());
    await userEvent.click(
      await screen.findByRole('button', { name: 'Start review of the issue on MR-10001' }),
    );
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Start review' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      status: 'investigating',
    });
  });

  it.each([
    [409, 'invalid_status_transition', /Someone else has already moved this issue/],
    [500, 'server_error', /may or may not have been applied/],
  ])('on %i keeps the dialog, says why and re-reads the list', async (code, reason, words) => {
    const api = stubApi({
      [LIST]: () => page([issue()]),
      [PATCH]: () => json({ code: reason, message: 'no' }, code),
    });
    render(tree());
    const dialog = await openResolve();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Mark resolved' }));
    expect(await within(dialog).findByText(words)).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    await waitFor(() => expect(lists(api.requests).length).toBeGreaterThan(1));
  });
});

it('reads in Arabic', async () => {
  await loadCatalogue('ar');
  setPreference('locale', 'ar');
  try {
    stubApi({ [LIST]: () => page([issue()]) });
    render(<LocaleProvider>{tree()}</LocaleProvider>);
    expect(
      await screen.findByRole('heading', { name: 'مشكلات السجلات المُبلَّغ عنها' }),
    ).toBeInTheDocument();
    expect(await screen.findByText('بدء المراجعة')).toBeInTheDocument();
  } finally {
    setPreference('locale', 'en');
    setFormatLocale('en');
  }
});
