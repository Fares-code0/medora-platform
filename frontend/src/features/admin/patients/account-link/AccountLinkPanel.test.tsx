import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AccountLinkPanel } from './AccountLinkPanel';
import { accountLinkService } from './service';

/**
 * The desk's link/unlink control (ADR-048): gated on
 * `patients.manageAccounts`, two proofs before a link, and an explicit
 * confirmation before an unlink signs the patient out.
 */

const capabilities = { current: true };
const toast = vi.fn();

vi.mock('@/app/providers', () => ({
  useCan: () => () => capabilities.current,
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

beforeEach(() => {
  capabilities.current = true;
  toast.mockReset();
});

afterEach(() => {
  vi.restoreAllMocks();
});

function renderPanel() {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AccountLinkPanel patientId="PT-1001" />
    </QueryClientProvider>,
  );
}

async function openLinkDialog() {
  await userEvent.click(screen.getByRole('button', { name: 'Link app account' }));
  return screen.findByRole('dialog', { name: 'Link a patient app account' });
}

async function fillLink(dialog: HTMLElement, code: string) {
  await userEvent.type(within(dialog).getByRole('textbox', { name: /Linking code/ }), code);
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Identity document/ }));
  await userEvent.click(await screen.findByRole('option', { name: 'Passport' }));
  await userEvent.click(within(dialog).getByRole('checkbox', { name: /checked this document/ }));
}

describe('gating', () => {
  it('renders nothing without patients.manageAccounts', () => {
    capabilities.current = false;
    const { container } = renderPanel();
    expect(container).toBeEmptyDOMElement();
  });

  it('does not claim a link state the patient payload does not carry', () => {
    renderPanel();
    expect(screen.getByRole('heading', { name: 'Patient app account' })).toBeInTheDocument();
    expect(screen.getByText(/cannot show whether an app account is already linked/)).toBeVisible();
  });
});

describe('linking', () => {
  it('needs a well-formed code, a document type and the attestation', async () => {
    const link = vi.spyOn(accountLinkService, 'link');
    renderPanel();
    const dialog = await openLinkDialog();
    const confirm = within(dialog).getByRole('button', { name: 'Link account' });

    expect(confirm).toBeDisabled();
    const field = within(dialog).getByRole('textbox', { name: /Linking code/ });
    await userEvent.type(field, 'abcdefgh');
    expect(field).toHaveValue('ABCD-EFGH');
    expect(confirm).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Identity document/ }));
    await userEvent.click(await screen.findByRole('option', { name: 'Passport' }));
    expect(confirm).toBeDisabled();
    await userEvent.click(within(dialog).getByRole('checkbox', { name: /checked this document/ }));
    expect(confirm).toBeEnabled();
    expect(link).not.toHaveBeenCalled();
  });

  it('links and reports when', async () => {
    const link = vi
      .spyOn(accountLinkService, 'link')
      .mockResolvedValue({ patientId: 'PT-1001', linkedAt: '2099-01-01T10:00:00.000Z' });
    renderPanel();
    const dialog = await openLinkDialog();
    await fillLink(dialog, 'abcd efgh');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link account' }));

    await waitFor(() =>
      expect(link).toHaveBeenCalledWith('PT-1001', { code: 'ABCD-EFGH', documentType: 'passport' }),
    );
    expect(await screen.findByText('App account linked')).toBeInTheDocument();
    // Linked just now: the only next step offered is Unlink.
    expect(screen.queryByRole('button', { name: 'Link app account' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Unlink app account' })).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Account linked' });
  });

  it.each([
    [
      { kind: 'validation', code: 'link_code_invalid', fieldErrors: {} },
      /unknown, expired or already used/,
    ],
    [{ kind: 'not_found' }, /does not hold this patient record, has no clinical relationship/],
    [{ kind: 'server', code: 'rate_limit_unavailable', ref: 'HTTP-503' }, /briefly unavailable/],
    [
      { kind: 'server', code: 'rate_limit_unavailable', ref: 'HTTP-503', retryAfterSeconds: 5 },
      /briefly unavailable. Try again in 5 seconds/,
    ],
    [{ kind: 'rate_limited', retryAfterSeconds: 30 }, /Too many attempts. Try again in 30 seconds/],
    [{ kind: 'rate_limited', retryAfterSeconds: 0 }, /Too many attempts. Wait a moment/],
  ])('keeps a refusal in the dialog, worded for the desk (%o)', async (error, message) => {
    vi.spyOn(accountLinkService, 'link').mockRejectedValue(
      Object.assign(new Error('refused'), error),
    );
    renderPanel();
    const dialog = await openLinkDialog();
    await fillLink(dialog, 'ABCDEFGH');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link account' }));

    expect(await within(dialog).findByText(message)).toBeInTheDocument();
    expect(within(dialog).getByText('Nothing was linked')).toBeInTheDocument();
  });

  it('clears a refused code so the desk asks for a new one (link_code_invalid)', async () => {
    vi.spyOn(accountLinkService, 'link').mockRejectedValue(
      Object.assign(new Error('refused'), {
        kind: 'validation',
        code: 'link_code_invalid',
        fieldErrors: {},
      }),
    );
    renderPanel();
    const dialog = await openLinkDialog();
    await fillLink(dialog, 'ABCDEFGH');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link account' }));

    expect(await within(dialog).findByText(/unknown, expired or already used/)).toBeInTheDocument();
    expect(within(dialog).getByRole('textbox', { name: /Linking code/ })).toHaveValue('');
    expect(within(dialog).getByRole('button', { name: 'Link account' })).toBeDisabled();
  });

  it.each([
    ['429 rate_limited', { kind: 'rate_limited', retryAfterSeconds: 1 }],
    [
      '503 rate_limit_unavailable',
      { kind: 'server', code: 'rate_limit_unavailable', ref: 'HTTP-503', retryAfterSeconds: 1 },
    ],
  ])('waits out Retry-After before allowing another link (%s)', async (_label, error) => {
    const link = vi
      .spyOn(accountLinkService, 'link')
      .mockRejectedValue(Object.assign(new Error('refused'), error));
    renderPanel();
    const dialog = await openLinkDialog();
    await fillLink(dialog, 'ABCDEFGH');
    const confirm = within(dialog).getByRole('button', { name: 'Link account' });
    await userEvent.click(confirm);

    await waitFor(() => expect(link).toHaveBeenCalledTimes(1));
    // The code is kept (it was never checked), but Link waits for the server's window.
    expect(within(dialog).getByRole('textbox', { name: /Linking code/ })).toHaveValue('ABCD-EFGH');
    await waitFor(() => expect(confirm).toBeDisabled());
    await waitFor(() => expect(confirm).toBeEnabled(), { timeout: 3000 });
  });

  /*
   * #96 (D3): the server retired these codes so the desk cannot learn another
   * hospital's link state. Should one still arrive, it must not be worded as
   * the specific reason it names: it reads as the generic refusal.
   */
  it.each([
    { kind: 'conflict', code: 'patient_already_linked', detail: 'x' },
    { kind: 'conflict', code: 'account_already_linked', detail: 'x' },
    { kind: 'validation', code: 'account_not_patient', fieldErrors: {} },
  ])('does not word a retired code as its reason (%o)', async (error) => {
    vi.spyOn(accountLinkService, 'link').mockRejectedValue(
      Object.assign(new Error('refused'), error),
    );
    renderPanel();
    const dialog = await openLinkDialog();
    await fillLink(dialog, 'ABCDEFGH');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Link account' }));

    expect(
      await within(dialog).findByText('The server did not link the account. Try again.'),
    ).toBeInTheDocument();
    expect(within(dialog).queryByText(/already linked|another patient|patient account/)).toBeNull();
  });
});

describe('unlinking', () => {
  it('asks first, says the patient is signed out, then unlinks', async () => {
    const unlink = vi.spyOn(accountLinkService, 'unlink').mockResolvedValue({
      patientId: 'PT-1001',
      unlinkedAt: '2099-01-01T11:00:00.000Z',
      sessionsRevoked: 2,
    });
    renderPanel();

    await userEvent.click(screen.getByRole('button', { name: 'Unlink app account' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Unlink the patient app account?',
    });
    expect(within(dialog).getByText(/signed out on every device/)).toBeInTheDocument();
    expect(unlink).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Unlink and sign out' }));

    await waitFor(() => expect(unlink).toHaveBeenCalledTimes(1));
    expect(await screen.findByText(/2 sessions were signed out/)).toBeInTheDocument();
  });

  it('reports a record that is not linked', async () => {
    vi.spyOn(accountLinkService, 'unlink').mockRejectedValue(
      Object.assign(new Error('refused'), {
        kind: 'conflict',
        code: 'patient_account_not_linked',
        detail: 'x',
      }),
    );
    renderPanel();

    await userEvent.click(screen.getByRole('button', { name: 'Unlink app account' }));
    const dialog = await screen.findByRole('alertdialog', {
      name: 'Unlink the patient app account?',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Unlink and sign out' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({
        variant: 'error',
        title: 'Nothing was unlinked',
        description: 'This record is not linked to an app account.',
      }),
    );
  });
});
