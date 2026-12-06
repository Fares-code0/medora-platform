import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as Env from '@/configs/env';
import { envelope, json, stubApi } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { HospitalAccountLinkingPage } from './HospitalAccountLinkingPage';

/**
 * Patient account linking in the Hospital Admin workspace (#125, ADR-048),
 * against the live adapters with `fetch` stubbed: the masked directory to
 * find the record, the account-link panel to link it. The server confines
 * both to the administrator's hospital; the client never sends one.
 */

const { can, toast } = vi.hoisted(() => ({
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

async function fillAndSubmit(dialog: HTMLElement, code: string) {
  await userEvent.type(within(dialog).getByRole('textbox', { name: /Linking code/ }), code);
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Identity document checked/ }));
  await userEvent.click(await screen.findByRole('option', { name: 'National ID card' }));
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /I checked this document/ }));
  await userEvent.click(within(dialog).getByRole('button', { name: 'Link account' }));
}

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
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Account linked' }));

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
      'POST /patients/PT-1001/account-link': () =>
        json({ code: 'link_code_invalid' }, 422),
    });
    renderPage();
    const dialog = await openLinkDialog('A**** H*****');
    await fillAndSubmit(dialog, 'WXYZ-KMNP');
    await within(dialog).findByText('Nothing was linked');

    expect(screen.getByTestId('where')).toHaveTextContent(/^\/hospital-admin\/patients$/);
    const stored = JSON.stringify({ ...window.localStorage }) + JSON.stringify({ ...window.sessionStorage });
    expect(stored).not.toMatch(/WXYZ|KMNP|PT-1001/);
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
    const confirm = await screen.findByRole('alertdialog', { name: 'Unlink the patient app account?' });
    expect(within(confirm).getByTestId('account-link-subject')).toHaveTextContent('PT-1001');
  });

  it('opens a record from the keyboard', async () => {
    stubApi({ 'GET /patients': () => directory([AMIRA]) });
    renderPage();
    expect(
      await screen.findByText('Select a patient to link or unlink their app account.'),
    ).toBeInTheDocument();

    const row = (await screen.findByText('A**** H*****')).closest('tr');
    if (row === null) throw new Error('row not rendered');
    row.focus();
    await userEvent.keyboard('{Enter}');
    expect(await screen.findByRole('dialog', { name: 'Link patient account' })).toBeInTheDocument();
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
