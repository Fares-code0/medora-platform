import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';
import { envelope, json, pageOf, stubApi } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { InsuranceCoveragePage } from './pages/InsuranceCoveragePage';

/**
 * Insurance coverage in the Hospital Admin workspace (#120, WEB-14, OD-14),
 * against the API stubbed at `fetch`, with the session's hospital pinned.
 */

const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '99999999-9999-4999-8999-999999999999';

const { scope, can, toast, invalidateScope } = vi.hoisted(() => ({
  scope: { current: null as unknown as AdminScopeState },
  can: { permissions: ['settings.manageSystem'] as string[] },
  toast: vi.fn(),
  invalidateScope: vi.fn(),
}));

vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => scope.current,
  useInvalidateAdminScope: () => invalidateScope,
}));
vi.mock('@/app/providers', () => ({
  useCan: () => (permission: Permission) => can.permissions.includes(permission),
  useToast: () => ({ toast }),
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

const hospital = (id: string): AdminScopeState => ({
  status: 'ready',
  scope: { type: 'hospital', hospital: { id, name: 'Al Noor Hospital' } },
});
scope.current = hospital(HOSPITAL_ID);

afterEach(() => {
  scope.current = hospital(HOSPITAL_ID);
  can.permissions = ['settings.manageSystem'];
  toast.mockReset();
  invalidateScope.mockReset();
  vi.unstubAllGlobals();
});

const COVERAGE = `/hospitals/${HOSPITAL_ID}/insurance-coverage`;
const insurer = (id: string, name: string, active = true) => ({ id, name, active });
const INSURERS = [insurer('ins-1', 'Nile Insurance'), insurer('ins-2', 'Old Insurer', false)];

function row(id: string, planName: string, over: Record<string, unknown> = {}) {
  return {
    id,
    hospitalId: HOSPITAL_ID,
    providerId: 'ins-1',
    planCode: `CODE-${id}`,
    planName,
    active: true,
    startsOn: null,
    endsOn: null,
    createdAt: '2026-11-01T09:00:00.000Z',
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

function tree(client: QueryClient, path = '/hospital-admin/insurance') {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <InsuranceCoveragePage />
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

async function openAdd() {
  const button = await screen.findByRole('button', { name: 'Add coverage' });
  await waitFor(() => expect(button).toBeEnabled());
  await userEvent.click(button);
  return screen.findByRole('dialog', { name: 'Add insurance coverage' });
}

async function fillAdd(dialog: HTMLElement) {
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Insurer/ }));
  await userEvent.click(await screen.findByRole('option', { name: 'Nile Insurance' }));
  await userEvent.type(within(dialog).getByLabelText(/Plan code/), ' GOLD ');
  await userEvent.type(within(dialog).getByLabelText(/Plan name/), 'Gold plan');
}

/** Two presses before React can render the first one's loading state. */
function pressTwice(button: HTMLElement) {
  fireEvent.click(button);
  fireEvent.click(button);
}

describe('Insurance coverage: list', () => {
  it('shows this hospital’s rows with names from the insurer list and unshifted dates', async () => {
    const api = stubApi({
      [`GET ${COVERAGE}`]: () =>
        page([
          row('a', 'Gold plan', { startsOn: '2026-01-01', endsOn: '2026-12-31' }),
          row('b', 'Legacy plan', { providerId: 'ins-2', active: false }),
          row('c', 'Lost plan', { providerId: 'gone' }),
        ]),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient(), `/hospital-admin/insurance?hospitalId=${OTHER_ID}`));

    expect(await screen.findByText('Gold plan')).toBeInTheDocument();
    expect(await screen.findByText('Nile Insurance')).toBeInTheDocument();
    expect(screen.getByText('Jan 1, 2026 to Dec 31, 2026')).toBeInTheDocument();
    expect(screen.getByText('Inactive insurer')).toBeInTheDocument();
    // An insurer the list does not name is said to be unknown, not guessed.
    expect(screen.getByText('Insurer not on the platform list')).toBeInTheDocument();
    // The hospital is the session's; the URL's is ignored.
    expect(api.requests.some((request) => request.path.includes(OTHER_ID))).toBe(false);
    expect(api.unmatched).toEqual([]);
  });

  it('sends the insurer and status filters and the page to the server', async () => {
    const api = stubApi({
      [`GET ${COVERAGE}`]: (request) =>
        page([row('a', 'Gold plan')], 45, Number(request.query.get('page'))),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await screen.findByText('Nile Insurance');
    const last = () => api.requests.filter((request) => request.path === COVERAGE).at(-1)?.query;

    await userEvent.click(screen.getByRole('button', { name: /next/i }));
    await waitFor(() => expect(last()?.get('page')).toBe('2'));

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Inactive' }));
    await waitFor(() => expect(last()?.get('active')).toBe('false'));
    expect(last()?.get('page')).toBe('1');

    await userEvent.click(screen.getByRole('combobox', { name: 'Insurer' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Old Insurer (inactive)' }));
    await waitFor(() => expect(last()?.get('providerId')).toBe('ins-2'));
  });

  it('says what an empty list means', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => page([]),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    expect(await screen.findByText('No insurance coverage yet')).toBeInTheDocument();
  });

  it('retries a failed list', async () => {
    let fail = true;
    stubApi({
      [`GET ${COVERAGE}`]: () => (fail ? json({}, 500) : page([row('a', 'Gold plan')])),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    expect(await screen.findByText('This list could not be loaded')).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Gold plan')).toBeInTheDocument();
  });

  it('shows a 403 as a refusal and re-reads the session scope', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => json({ code: 'forbidden' }, 403),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    expect(await screen.findByText(/not allowed to do this/)).toBeInTheDocument();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
  });

  it('keeps the coverage, without names or Add, when the insurer list fails', async () => {
    let fail = true;
    stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan')]),
      'GET /insurance-providers': () => (fail ? json({}, 500) : pageOf(INSURERS)),
    });
    render(tree(newClient()));
    expect(await screen.findByText('Insurer name could not be loaded')).toBeInTheDocument();
    expect(screen.getByText('Gold plan')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add coverage' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: 'Load insurers again' }));
    expect(await screen.findByText('Nile Insurance')).toBeInTheDocument();
  });

  it('offers no write without settings.manageSystem', async () => {
    can.permissions = [];
    stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan')]),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await screen.findByText('Gold plan');
    expect(screen.queryByRole('button', { name: /Add|Edit|Remove/ })).toBeNull();
  });
});

describe('Insurance coverage: add', () => {
  it('offers active insurers only, checks the form, sends one request and re-reads the list', async () => {
    let stored = false;
    const api = stubApi({
      [`GET ${COVERAGE}`]: () => page(stored ? [row('n', 'Gold plan')] : []),
      [`POST ${COVERAGE}`]: () => {
        stored = true;
        return json(envelope(row('n', 'Gold plan')), 201);
      },
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    const dialog = await openAdd();
    const save = within(dialog).getByRole('button', { name: 'Save' });
    await userEvent.click(save);
    expect(within(dialog).getByText('Choose an insurer.')).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('combobox', { name: /Insurer/ }));
    expect(screen.queryByRole('option', { name: /Old Insurer/ })).toBeNull();
    await userEvent.keyboard('{Escape}');
    await fillAdd(dialog);
    fireEvent.change(within(dialog).getByLabelText(/Starts on/), {
      target: { value: '2026-05-01' },
    });
    fireEvent.change(within(dialog).getByLabelText(/Ends on/), {
      target: { value: '2026-04-01' },
    });
    await userEvent.click(save);
    expect(
      within(dialog).getByText('The end date cannot be before the start date.'),
    ).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);

    fireEvent.change(within(dialog).getByLabelText(/Ends on/), { target: { value: '' } });
    await userEvent.dblClick(save);
    expect(await screen.findByRole('rowheader', { name: /Gold plan/ })).toBeInTheDocument();
    const posts = api.requests.filter((request) => request.method === 'POST');
    expect(posts.map((request) => request.body)).toEqual([
      {
        providerId: 'ins-1',
        planCode: 'GOLD',
        planName: 'Gold plan',
        active: true,
        startsOn: '2026-05-01',
        endsOn: null,
      },
    ]);
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Coverage added' });
  });

  it('marks the plan code on a 409 and keeps the entry', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => page([]),
      [`POST ${COVERAGE}`]: () => json({ code: 'conflict', message: 'Server English' }, 409),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    const dialog = await openAdd();
    await fillAdd(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText('Nothing was saved')).toBeInTheDocument();
    const code = within(dialog).getByLabelText(/Plan code/);
    expect(code).toBeInvalid();
    expect(code).toHaveValue(' GOLD ');
    expect(within(dialog).queryByText('Server English')).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  it('marks the insurer and the end date a 422 names', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => page([]),
      [`POST ${COVERAGE}`]: () =>
        json(
          {
            code: 'validation_failed',
            fieldErrors: { providerId: ['inactive'], endsOn: ['bad window'] },
          },
          422,
        ),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    const dialog = await openAdd();
    await fillAdd(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(
      await within(dialog).findByText('This insurer is not available any more. Choose another.'),
    ).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Ends on/)).toBeInvalid();
  });

  it('does not claim nothing was saved when no answer came', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => page([]),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    const dialog = await openAdd();
    await fillAdd(dialog);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText('The outcome is not known')).toBeInTheDocument();
    expect(within(dialog).queryByText('Nothing was saved')).toBeNull();
  });
});

describe('Insurance coverage: edit and remove', () => {
  it('edits only what changed, with the insurer and plan code fixed', async () => {
    const api = stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan', { endsOn: '2026-12-31' })]),
      [`PATCH ${COVERAGE}/a`]: () => envelope(row('a', 'Gold plan', { active: false })),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await screen.findByText('Nile Insurance');
    await userEvent.click(screen.getByRole('button', { name: 'Edit Gold plan' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit insurance coverage' });
    expect(within(dialog).getByLabelText('Insurer')).toBeDisabled();
    expect(within(dialog).getByLabelText('Insurer')).toHaveValue('Nile Insurance');
    expect(within(dialog).getByLabelText('Plan code')).toBeDisabled();
    expect(within(dialog).getByLabelText(/Ends on/)).toHaveValue('2026-12-31');
    expect(within(dialog).getByRole('button', { name: 'Save' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );

    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    fireEvent.change(within(dialog).getByLabelText(/Ends on/), { target: { value: '' } });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Changes saved' }),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      active: false,
      endsOn: null,
    });
  });

  it('does not call an edit that lost to another change a duplicate', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan')]),
      [`PATCH ${COVERAGE}/a`]: () => json({ code: 'stale_write', message: 'Server English' }, 409),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Gold plan' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit insurance coverage' });
    await userEvent.click(within(dialog).getByRole('checkbox', { name: 'Active' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(/Someone else was changing this plan/);
    expect(dialog).not.toHaveTextContent(/already has this plan code/);
  });

  it('removes only after confirmation, then re-reads the list', async () => {
    let removed = false;
    const api = stubApi({
      [`GET ${COVERAGE}`]: () => page(removed ? [] : [row('a', 'Gold plan')]),
      [`DELETE ${COVERAGE}/a`]: () => {
        removed = true;
        return new Response(null, { status: 204 });
      },
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await screen.findByText('Nile Insurance');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Gold plan' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove Gold plan?' });
    expect(within(dialog).getByText(/Insurer: Nile Insurance\./)).toBeInTheDocument();
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('No insurance coverage yet')).toBeInTheDocument();
    expect(api.requests.filter((request) => request.method === 'DELETE')).toHaveLength(1);
  });

  it('sends one write when pressed twice before the loading state shows, and can retry', async () => {
    let status = 503;
    const api = stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan')]),
      [`POST ${COVERAGE}`]: () => json(envelope(row('n', 'New plan')), 201),
      [`PATCH ${COVERAGE}/a`]: () => envelope(row('a', 'Gold plan', { active: false })),
      [`DELETE ${COVERAGE}/a`]: () =>
        status === 204
          ? new Response(null, { status })
          : json({ code: 'service_unavailable' }, status),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    const sent = (method: string) => api.requests.filter((request) => request.method === method);
    const succeeded = (title: string) =>
      waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title }));
    render(tree(newClient()));
    await screen.findByText('Nile Insurance');

    const add = await openAdd();
    await fillAdd(add);
    pressTwice(within(add).getByRole('button', { name: 'Save' }));
    await succeeded('Coverage added');
    expect(sent('POST')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Edit Gold plan' }));
    const edit = await screen.findByRole('dialog', { name: 'Edit insurance coverage' });
    await userEvent.click(within(edit).getByRole('checkbox', { name: 'Active' }));
    pressTwice(within(edit).getByRole('button', { name: 'Save' }));
    await succeeded('Changes saved');
    expect(sent('PATCH')).toHaveLength(1);

    await userEvent.click(screen.getByRole('button', { name: 'Remove Gold plan' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove Gold plan?' });
    const remove = within(dialog).getByRole('button', { name: 'Remove' });
    pressTwice(remove);
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(sent('DELETE')).toHaveLength(1);

    // A failure frees the dialog: the next press is a new attempt.
    status = 204;
    await waitFor(() => expect(remove).not.toHaveAttribute('aria-busy'));
    pressTwice(remove);
    await succeeded('Coverage removed');
    expect(sent('DELETE')).toHaveLength(2);
  });

  it('explains a removal the server refuses', async () => {
    stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan')]),
      [`DELETE ${COVERAGE}/a`]: () => json({ code: 'not_found' }, 404),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await screen.findByText('Nile Insurance');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Gold plan' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }));
    expect(await within(dialog).findByText('Nothing was removed')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it('a retry that finds it gone after a lost answer reports it removed', async () => {
    let gone = false;
    stubApi({
      [`GET ${COVERAGE}`]: () => page(gone ? [] : [row('a', 'Gold plan')]),
      [`DELETE ${COVERAGE}/a`]: () => {
        if (gone) return json({ code: 'not_found' }, 404);
        gone = true;
        return new Response('bad gateway', { status: 502 });
      },
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(tree(newClient()));
    await screen.findByText('Nile Insurance');
    await userEvent.click(screen.getByRole('button', { name: 'Remove Gold plan' }));
    const dialog = await screen.findByRole('alertdialog');
    const remove = within(dialog).getByRole('button', { name: 'Remove' });
    await userEvent.click(remove);
    expect(await within(dialog).findByText('The outcome is not known')).toBeInTheDocument();
    await waitFor(() => expect(remove).not.toHaveAttribute('aria-busy'));
    await userEvent.click(remove);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Coverage removed' }),
    );
    expect(screen.queryByText('Nothing was removed')).toBeNull();
  });
});

describe('Insurance coverage: the session hospital changes', () => {
  it('carries over no row, filter or open dialog', async () => {
    const other = `/hospitals/${OTHER_ID}/insurance-coverage`;
    const api = stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'First hospital plan')]),
      [`GET ${other}`]: () => page([]),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    const client = newClient();
    const view = render(tree(client));
    await screen.findByText('Nile Insurance');
    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Active' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Edit First hospital plan' }));
    await screen.findByRole('dialog');

    scope.current = hospital(OTHER_ID);
    view.rerender(tree(client));
    expect(screen.queryByText('First hospital plan')).toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('No insurance coverage yet')).toBeInTheDocument();
    const request = api.requests.find((entry) => entry.path === other);
    expect(request?.query.has('active')).toBe(false);
  });
});

describe('Insurance coverage in Arabic', () => {
  afterEach(() => {
    setPreference('locale', 'en');
    setFormatLocale('en');
  });

  it('renders the page and the add dialog in Arabic', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    stubApi({
      [`GET ${COVERAGE}`]: () => page([row('a', 'Gold plan')]),
      'GET /insurance-providers': () => pageOf(INSURERS),
    });
    render(<LocaleProvider>{tree(newClient())}</LocaleProvider>);
    expect(
      await screen.findByRole('heading', { level: 1, name: 'التغطية التأمينية' }),
    ).toBeInTheDocument();
    await screen.findByText('Nile Insurance');
    expect(screen.getByText('بلا حدود زمنية')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'إضافة تغطية' }));
    expect(
      await screen.findByRole('dialog', { name: 'إضافة تغطية تأمينية' }),
    ).toBeInTheDocument();
    expect(screen.queryByText(/Coverage dates|Add coverage/)).toBeNull();
  });
});
