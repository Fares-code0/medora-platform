import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as Env from '@/configs/env';
import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';
import { envelope, json, stubApi } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { HospitalAccountLinkingPage } from './HospitalAccountLinkingPage';

/**
 * Patient account linking in the Hospital Admin workspace (#125, ADR-048),
 * against the live adapters with `fetch` stubbed: the masked directory to
 * find the record, the account-link panel to link it. The server confines
 * both to the administrator's hospital; the client never sends one.
 */

const { can, scope, toast } = vi.hoisted(() => ({
  scope: { current: null as { type: 'hospital'; hospital: { id: string; name: string } } | null },
  can: { permissions: ['patients.view', 'patients.manageAccounts'] as string[] },
  toast: vi.fn(),
}));

vi.mock('@/configs/env', async (importOriginal) => {
  const actual: typeof Env = await importOriginal();
  return { ...actual, env: { ...actual.env, enableMocks: false } };
});

vi.mock('@/app/providers', () => ({
  useCan: () => (permission: Permission) => can.permissions.includes(permission),
  useToast: () => ({ toast }),
}));

// The treating doctors have their own tests (hospital-admin/treating-doctors.test.tsx);
// without a hospital scope their panel asks for nothing.
vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => ({ status: 'ready', scope: scope.current }),
  useInvalidateAdminScope: () => vi.fn(),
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
  can.permissions = ['patients.view', 'patients.manageAccounts'];
  scope.current = null;
  toast.mockReset();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
});

const AMIRA = {
  patientId: 'PT-1001',
  name: 'A**** H*****',
  mrn: '****4417',
  phone: null,
  dateOfBirth: '****-**-12',
  revealed: false,
};
const OMAR = { ...AMIRA, patientId: 'PT-2002', name: 'O*** N*****', mrn: '****9021' };

function directory(items: readonly unknown[]) {
  return envelope({ items, page: 1, pageSize: 25, totalItems: items.length, totalPages: 1 });
}

function Where() {
  const location = useLocation();
  return <p data-testid="where">{location.pathname + location.search}</p>;
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/hospital-admin/patients']}>
        <HospitalAccountLinkingPage />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openLinkDialog(row: string) {
  await userEvent.click(await screen.findByText(row));
  const drawer = await screen.findByRole('dialog', { name: 'Link patient account' });
  await userEvent.click(within(drawer).getByRole('button', { name: 'Link app account' }));
  return screen.findByRole('dialog', { name: 'Link a patient app account' });
}

async function fill(dialog: HTMLElement, code: string) {
  await userEvent.type(within(dialog).getByRole('textbox', { name: /Linking code/ }), code);
  await userEvent.click(
    within(dialog).getByRole('combobox', { name: /Identity document checked/ }),
  );
  await userEvent.click(await screen.findByRole('option', { name: 'National ID card' }));
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /I checked this document/ }));
}

async function fillAndSubmit(dialog: HTMLElement, code: string) {
  await fill(dialog, code);
  await userEvent.click(within(dialog).getByRole('button', { name: 'Link account' }));
}

describe('the treating doctors of the patient who is open (ADR-065)', () => {
  it('are those of that patient, and of the next one when another is opened', async () => {
    scope.current = { type: 'hospital', hospital: { id: 'h-1', name: 'Al Noor Hospital' } };
    const team = (fullName: string) =>
      envelope([
        {
          id: `a-${fullName}`, doctorId: `d-${fullName}`, fullName, specialty: 'Cardiology', role: 'primary',
          assignedAt: '2026-12-20T08:00:00.000Z', availability: 'available',
        },
      ]);
    const api = stubApi({
      'GET /patients': () => directory([AMIRA, OMAR]),
      'GET /patients/PT-1001/treating-doctors': () => team('Dr Lina Haddad'),
      'GET /patients/PT-2002/treating-doctors': () => team('Dr Samir Aziz'),
    });
    renderPage();
    await userEvent.click(await screen.findByText('A**** H*****'));
    const first = await screen.findByRole('dialog', { name: 'Link patient account' });
    expect(await within(first).findByText(/Dr Lina Haddad/)).toBeInTheDocument();
    await userEvent.click(within(first).getByRole('button', { name: /^Close/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByText('O*** N*****'));
    const second = await screen.findByRole('dialog', { name: 'Link patient account' });
    expect(await within(second).findByText(/Dr Samir Aziz/)).toBeInTheDocument();
    expect(within(second).queryByText(/Dr Lina Haddad/)).toBeNull();
    expect(api.requests.map(({ path }) => path).filter((path) => path.endsWith('/treating-doctors'))).toEqual([
      '/patients/PT-1001/treating-doctors',
      '/patients/PT-2002/treating-doctors',
    ]);
    expect(api.unmatched).toEqual([]);
  });
});

describe('Hospital Admin: patient account linking', () => {
  it('finds the record in the masked directory and names it in the final confirmation', async () => {
    const api = stubApi({
      'GET /patients': () => directory([AMIRA, OMAR]),
      'POST /patients/PT-1001/account-link': () =>
        envelope({ patient: { id: 'PT-1001' }, linkedAt: '2026-12-06T10:00:00.000Z' }),
    });
    renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Patient account linking' }),
    ).toBeInTheDocument();
    const dialog = await openLinkDialog('A**** H*****');

    // The record being linked is named (masked) inside the link dialog itself.
    const subject = within(dialog).getByTestId('account-link-subject');
    expect(subject).toHaveTextContent('PT-1001');
    expect(subject).toHaveTextContent('A**** H*****');
    expect(subject).toHaveTextContent('****4417');

    await fillAndSubmit(dialog, 'ABCD-EFGH');
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Account linked' }),
    );

    const post = api.requests.find((request) => request.method === 'POST');
    expect(post?.path).toBe('/patients/PT-1001/account-link');
    // No hospital is sent: the server derives it from the session.
    expect(post?.body).toEqual({
      code: 'ABCDEFGH',
      verification: { method: 'in_person_id_document', documentType: 'national_id' },
    });
    for (const request of api.requests) {
      expect(request.query.toString()).not.toMatch(/hospital/i);
      expect(JSON.stringify(request.body ?? {})).not.toMatch(/hospital/i);
    }
    expect(api.unmatched).toEqual([]);
  });

  it('answers a refused link with the one generic message and clears the code', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () =>
        json({ code: 'link_code_invalid', message: 'The linking code is not valid' }, 422),
    });
    renderPage();
    const dialog = await openLinkDialog('A**** H*****');
    await fillAndSubmit(dialog, 'ABCD-EFGH');

    expect(await within(dialog).findByText('Nothing was linked')).toBeInTheDocument();
    expect(within(dialog).getByText(/unknown, expired or already used/)).toBeInTheDocument();
    // Nothing that tells the desk whether an account exists or is linked elsewhere.
    expect(within(dialog).queryByText(/already linked|another hospital/i)).toBeNull();
    expect(within(dialog).getByRole('textbox', { name: /Linking code/ })).toHaveValue('');
    expect(toast).not.toHaveBeenCalled();
  });

  it('keeps the code and the selected record out of the URL and browser storage', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () => json({ code: 'link_code_invalid' }, 422),
    });
    renderPage();
    const dialog = await openLinkDialog('A**** H*****');
    await fillAndSubmit(dialog, 'WXYZ-KMNP');
    await within(dialog).findByText('Nothing was linked');

    expect(screen.getByTestId('where')).toHaveTextContent(/^\/hospital-admin\/patients$/);
    const stored =
      JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(stored).not.toMatch(/WXYZ|KMNP|PT-1001/);
  });

  it('sends the code only in the link body: never logged, never in a URL, never stored', async () => {
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level).mockImplementation(() => undefined),
    );
    const api = stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () =>
        envelope({ patient: { id: 'PT-1001' }, linkedAt: '2026-12-06T10:00:00.000Z' }),
    });
    renderPage();
    await fillAndSubmit(await openLinkDialog('A**** H*****'), 'wxyz-kmnp');
    expect(await screen.findByText('App account linked')).toBeInTheDocument();

    const carrying = api.requests.filter((request) =>
      /WXYZ|KMNP/i.test(
        JSON.stringify(request.body ?? null) + request.path + request.query.toString(),
      ),
    );
    expect(carrying.map((request) => `${request.method} ${request.path}`)).toEqual([
      'POST /patients/PT-1001/account-link',
    ]);
    expect(carrying[0]?.body).toEqual({
      code: 'WXYZKMNP',
      verification: { method: 'in_person_id_document', documentType: 'national_id' },
    });
    const printed = logged.flatMap((spy) => spy.mock.calls).map((call) => JSON.stringify(call));
    expect(printed.join(' ')).not.toMatch(/WXYZ|KMNP/i);
    expect(toast.mock.calls.map((call) => JSON.stringify(call)).join(' ')).not.toMatch(
      /WXYZ|KMNP/i,
    );
    const stored =
      JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(stored).not.toMatch(/WXYZ|KMNP/i);
    logged.forEach((spy) => spy.mockRestore());
  });

  it('unlinks over HTTP after the confirmation that names the record', async () => {
    const api = stubApi({
      'GET /patients': () => directory([AMIRA]),
      'DELETE /patients/PT-1001/account-link': () =>
        envelope({
          patient: { id: 'PT-1001' },
          unlinkedAt: '2026-12-06T10:00:00.000Z',
          sessionsRevoked: 3,
        }),
    });
    renderPage();
    await userEvent.click(await screen.findByText('A**** H*****'));
    const drawer = await screen.findByRole('dialog', { name: 'Link patient account' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Unlink app account' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Unlink the patient app account?',
    });
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);

    await userEvent.click(within(confirm).getByRole('button', { name: 'Unlink and sign out' }));
    expect(await within(drawer).findByText(/3 sessions were signed out/)).toBeInTheDocument();
    expect(api.requests.filter((request) => request.method === 'DELETE')).toHaveLength(1);
  });

  it('answers a refused unlink (403) as a failure, never a success', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'DELETE /patients/PT-1001/account-link': () =>
        json({ code: 'forbidden', message: 'Refused' }, 403),
    });
    renderPage();
    await userEvent.click(await screen.findByText('A**** H*****'));
    const drawer = await screen.findByRole('dialog', { name: 'Link patient account' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Unlink app account' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Unlink the patient app account?',
    });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Unlink and sign out' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Nothing was unlinked',
        description: 'Your account is not allowed to manage patient accounts.',
      }),
    );
    expect(screen.queryByText(/sessions were signed out/)).toBeNull();
  });

  it('starts fresh for the next patient: one record’s outcome never shows on another', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA, OMAR]),
      'POST /patients/PT-1001/account-link': () =>
        envelope({ patient: { id: 'PT-1001' }, linkedAt: '2026-12-06T10:00:00.000Z' }),
    });
    renderPage();

    await fillAndSubmit(await openLinkDialog('A**** H*****'), 'ABCD-EFGH');
    const drawer = screen.getByRole('dialog', { name: 'Link patient account' });
    // Linked: the panel now holds an outcome its own close path does not clear.
    expect(await within(drawer).findByText('App account linked')).toBeInTheDocument();
    expect(within(drawer).queryByRole('button', { name: 'Link app account' })).toBeNull();
    await userEvent.click(within(drawer).getByRole('button', { name: /close/i }));

    const second = await openLinkDialog('O*** N*****');
    expect(within(second).getByTestId('account-link-subject')).toHaveTextContent('PT-2002');
    expect(within(second).getByRole('textbox', { name: /Linking code/ })).toHaveValue('');
    expect(screen.queryByText('App account linked')).toBeNull();
  });

  it('names the record in the unlink confirmation too', async () => {
    stubApi({ 'GET /patients': () => directory([AMIRA]) });
    renderPage();

    await userEvent.click(await screen.findByText('A**** H*****'));
    const drawer = await screen.findByRole('dialog', { name: 'Link patient account' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Unlink app account' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Unlink the patient app account?',
    });
    expect(within(confirm).getByTestId('account-link-subject')).toHaveTextContent('PT-1001');
  });

  it('sends nothing when the desk cancels the final link confirmation, and forgets what was typed', async () => {
    const api = stubApi({ 'GET /patients': () => directory([AMIRA]) });
    renderPage();

    const dialog = await openLinkDialog('A**** H*****');
    await fill(dialog, 'ABCD-EFGH');
    // Everything the server needs is in place; the desk still backs out.
    expect(within(dialog).getByRole('button', { name: 'Link account' })).toBeEnabled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: 'Link a patient app account' })).toBeNull(),
    );
    expect(api.requests.some((request) => request.method === 'POST')).toBe(false);
    expect(toast).not.toHaveBeenCalled();

    // Reopened for the same record: no code, no document, no attestation carried over.
    const drawer = screen.getByRole('dialog', { name: 'Link patient account' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Link app account' }));
    const again = await screen.findByRole('dialog', { name: 'Link a patient app account' });
    expect(within(again).getByRole('textbox', { name: /Linking code/ })).toHaveValue('');
    expect(
      within(again).getByRole('checkbox', { name: /I checked this document/ }),
    ).not.toBeChecked();
    expect(within(again).getByRole('button', { name: 'Link account' })).toBeDisabled();
  });

  it('sends nothing when the desk keeps the account linked', async () => {
    const api = stubApi({ 'GET /patients': () => directory([AMIRA]) });
    renderPage();

    await userEvent.click(await screen.findByText('A**** H*****'));
    const drawer = await screen.findByRole('dialog', { name: 'Link patient account' });
    await userEvent.click(within(drawer).getByRole('button', { name: 'Unlink app account' }));
    const confirm = await screen.findByRole('alertdialog', {
      name: 'Unlink the patient app account?',
    });
    await userEvent.click(within(confirm).getByRole('button', { name: 'Keep linked' }));

    await waitFor(() =>
      expect(
        screen.queryByRole('alertdialog', { name: 'Unlink the patient app account?' }),
      ).toBeNull(),
    );
    expect(api.requests.some((request) => request.method === 'DELETE')).toBe(false);
    expect(toast).not.toHaveBeenCalled();
    expect(screen.queryByText(/sessions were signed out/)).toBeNull();
  });

  it('links only the record finally confirmed when the desk first opened the wrong one', async () => {
    const api = stubApi({
      'GET /patients': () => directory([AMIRA, OMAR]),
      'POST /patients/PT-1001/account-link': () =>
        envelope({ patient: { id: 'PT-1001' }, linkedAt: '2026-12-06T10:00:00.000Z' }),
    });
    renderPage();

    // Wrong row: the confirmation names it, so the desk sees the slip and cancels.
    const wrong = await openLinkDialog('O*** N*****');
    expect(within(wrong).getByTestId('account-link-subject')).toHaveTextContent('PT-2002');
    await fill(wrong, 'ABCD-EFGH');
    await userEvent.click(within(wrong).getByRole('button', { name: 'Cancel' }));
    const drawer = screen.getByRole('dialog', { name: 'Link patient account' });
    await userEvent.click(within(drawer).getByRole('button', { name: /close/i }));

    const right = await openLinkDialog('A**** H*****');
    expect(within(right).getByTestId('account-link-subject')).toHaveTextContent('PT-1001');
    expect(within(right).getByRole('textbox', { name: /Linking code/ })).toHaveValue('');
    await fillAndSubmit(right, 'ABCD-EFGH');
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Account linked' }),
    );

    const posts = api.requests.filter((request) => request.method === 'POST');
    expect(posts.map((request) => request.path)).toEqual(['/patients/PT-1001/account-link']);
    expect(api.unmatched).toEqual([]);
  });

  it('opens a record from the keyboard', async () => {
    stubApi({ 'GET /patients': () => directory([AMIRA]) });
    renderPage();
    expect(
      await screen.findByText('Select a patient to link or unlink their app account.'),
    ).toBeInTheDocument();

    const row = (await screen.findByText('A**** H*****')).closest('tr');
    if (row === null) throw new Error('row not rendered');
    // The row's keyboard stop is the "Open" button inside it, not the row.
    const open = within(row).getByRole('button', { name: 'Open PT-1001' });
    for (let i = 0; i < 20 && document.activeElement !== open; i += 1) await userEvent.tab();
    expect(open).toHaveFocus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Link patient account' })).toBeInTheDocument();
  });

  it('shows the server-confirmed reference, not the row the desk clicked', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () =>
        envelope({ patient: { id: 'PT-1001' }, linkedAt: '2026-12-06T10:00:00.000Z' }),
    });
    renderPage();
    await fillAndSubmit(await openLinkDialog('A**** H*****'), 'ABCD-EFGH');

    const reference = await screen.findByTestId('account-link-reference');
    expect(reference).toHaveTextContent('Record linked: PT-1001');
  });

  it('honours a rate limit: says how long, and keeps Link disabled', async () => {
    let posts = 0;
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () => {
        posts += 1;
        return new Response(
          JSON.stringify({ code: 'rate_limited', message: 'Too many requests' }),
          {
            status: 429,
            headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
          },
        );
      },
    });
    renderPage();
    const dialog = await openLinkDialog('A**** H*****');
    await fillAndSubmit(dialog, 'ABCD-EFGH');

    expect(
      await within(dialog).findByText('Too many attempts. Try again in 30 seconds.'),
    ).toBeInTheDocument();
    // The limit is not a verdict on the code: nothing says it was wrong.
    expect(within(dialog).queryByText(/unknown, expired or already used/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Link account' })).toBeDisabled();
    expect(posts).toBe(1);
    expect(toast).not.toHaveBeenCalled();
  });

  // An expired session (401) is the API client's to handle — refresh, replay,
  // or end the session — before the panel ever sees it; it is not a link outcome.
  it('answers a capability the server withdrew (403) as a refusal, never a success', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () =>
        json({ code: 'forbidden', message: 'Refused' }, 403),
    });
    renderPage();
    const dialog = await openLinkDialog('A**** H*****');
    await fillAndSubmit(dialog, 'ABCD-EFGH');

    expect(
      await within(dialog).findByText('Your account is not allowed to manage patient accounts.'),
    ).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    expect(screen.queryByText('App account linked')).toBeNull();
  });

  it('answers a record outside this hospital as not available, and claims nothing', async () => {
    stubApi({
      'GET /patients': () => directory([AMIRA]),
      'POST /patients/PT-1001/account-link': () =>
        json({ code: 'not_found', message: 'Patient not found' }, 404),
    });
    renderPage();
    const dialog = await openLinkDialog('A**** H*****');
    await fillAndSubmit(dialog, 'ABCD-EFGH');

    expect(await within(dialog).findByText('Nothing was linked')).toBeInTheDocument();
    expect(within(dialog).queryByText(/another hospital/i)).toBeNull();
    expect(toast).not.toHaveBeenCalled();
  });

  it('reports a directory that failed to load, and retries on request', async () => {
    let calls = 0;
    stubApi({
      'GET /patients': () => {
        calls += 1;
        return calls === 1
          ? json({ code: 'server_error', message: 'boom' }, 500)
          : json(directory([AMIRA]));
      },
    });
    renderPage();

    expect(await screen.findByText("Couldn't load the patient directory")).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(await screen.findByText('A**** H*****')).toBeInTheDocument();
  });

  it('treats a malformed directory as a failure, never as rows', async () => {
    stubApi({ 'GET /patients': () => directory([{ patientId: 42 }]) });
    renderPage();

    expect(await screen.findByText("Couldn't load the patient directory")).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('offers no link action without patients.manageAccounts', async () => {
    can.permissions = ['patients.view'];
    stubApi({ 'GET /patients': () => directory([AMIRA]) });
    renderPage();

    await userEvent.click(await screen.findByText('A**** H*****'));
    const drawer = await screen.findByRole('dialog', { name: 'Link patient account' });
    expect(within(drawer).queryByRole('button', { name: 'Link app account' })).toBeNull();
  });
});

describe('Hospital Admin: patient account linking, in Arabic', () => {
  afterEach(() => {
    setPreference('locale', 'en');
    setFormatLocale('en');
  });

  it('renders the directory and the drawer in Arabic, keeping identifiers left-to-right', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    stubApi({ 'GET /patients': () => directory([AMIRA]) });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <LocaleProvider>
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={['/hospital-admin/patients']}>
            <HospitalAccountLinkingPage />
          </MemoryRouter>
        </QueryClientProvider>
      </LocaleProvider>,
    );

    expect(
      await screen.findByRole('heading', { level: 1, name: 'ربط حسابات المرضى' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('searchbox', { name: 'البحث عن المرضى' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'معرّف المريض' })).toBeInTheDocument();
    expect(screen.queryByText('Patient directory')).toBeNull();
    expect(screen.queryByText('Search patients')).toBeNull();

    const id = await screen.findByText('PT-1001');
    expect(id).toHaveAttribute('dir', 'ltr');

    await userEvent.click(screen.getByText('A**** H*****'));
    expect(await screen.findByRole('dialog', { name: 'ربط حساب المريض' })).toBeInTheDocument();
  });
});
