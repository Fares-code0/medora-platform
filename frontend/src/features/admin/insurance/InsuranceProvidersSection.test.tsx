import type { ReactElement } from 'react';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as Env from '@/configs/env';
import { LocaleProvider, loadCatalogue, setFormatLocale } from '@/i18n';
import { setPreference } from '@/services/preferences';
import { envelope, json, pageOf, stubApi } from '@/test/api-stub';

import { HospitalCoveragePanel } from './HospitalCoveragePanel';
import { InsuranceProvidersSection } from './InsuranceProvidersSection';

/** The platform insurer list (#129) and the read-only hospital coverage, over the live adapter. */

vi.mock('@/configs/env', async (importOriginal) => {
  const actual: typeof Env = await importOriginal();
  return { ...actual, env: { ...actual.env, enableMocks: false } };
});

const { granted, toast } = vi.hoisted(() => ({ granted: new Set<string>(), toast: vi.fn() }));
vi.mock('@/app/providers', () => ({
  useCan: () => (permission: string) => granted.has(permission),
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
  granted.add('settings.manageSystem');
});

afterEach(() => {
  granted.add('settings.manageSystem');
  toast.mockReset();
  vi.unstubAllGlobals();
});

const NILE = {
  id: 'ins-1',
  code: 'NILE',
  name: 'Nile Insurance',
  phone: null,
  website: 'https://nile.example',
  active: true,
};
const OLD = { ...NILE, id: 'ins-2', code: null, website: null, name: 'Old Insurer', active: false };

function show(node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>{node}</QueryClientProvider>
    </MemoryRouter>,
  );
}

const LIST = 'GET /insurance-providers';

/** Two presses before React can render the first one's loading state. */
function pressTwice(button: HTMLElement) {
  fireEvent.click(button);
  fireEvent.click(button);
}

describe('InsuranceProvidersSection', () => {
  it('lists insurers, searching and filtering on the server', async () => {
    const api = stubApi({ [LIST]: () => pageOf([NILE, OLD]) });
    show(<InsuranceProvidersSection />);
    expect(await screen.findByText('Nile Insurance')).toBeInTheDocument();
    // The server accepts any URL scheme, so a website is never a link.
    expect(screen.getByText('https://nile.example').closest('a')).toBeNull();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search insurers' }), ' nile ');
    await waitFor(() => expect(api.requests.at(-1)?.query.get('q')).toBe('nile'));
    await userEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Inactive' }));
    await waitFor(() => expect(api.requests.at(-1)?.query.get('active')).toBe('false'));
    expect(api.unmatched).toEqual([]);
  });

  it('adds an insurer once, then re-reads the list', async () => {
    let stored = false;
    const api = stubApi({
      [LIST]: () => pageOf(stored ? [NILE] : []),
      'POST /insurance-providers': () => {
        stored = true;
        return json(envelope(NILE), 201);
      },
    });
    show(<InsuranceProvidersSection />);
    expect(await screen.findByText('No insurers yet')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Add insurer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an insurer' });
    await userEvent.type(within(dialog).getByLabelText(/Insurer/), 'Nile Insurance');
    await userEvent.dblClick(within(dialog).getByRole('button', { name: 'Add insurer' }));
    expect(await screen.findByRole('rowheader', { name: 'Nile Insurance' })).toBeInTheDocument();
    const posts = api.requests.filter((request) => request.method === 'POST');
    expect(posts.map((request) => request.body)).toEqual([{ name: 'Nile Insurance' }]);
  });

  it('marks the name on a 409 and keeps the dialog, in the app’s words', async () => {
    stubApi({
      [LIST]: () => pageOf([]),
      'POST /insurance-providers': () => json({ code: 'conflict', detail: 'Server text' }, 409),
    });
    show(<InsuranceProvidersSection />);
    await screen.findByText('No insurers yet');
    await userEvent.click(screen.getByRole('button', { name: 'Add insurer' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText(/Insurer/), 'Nile Insurance');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Add insurer' }));
    expect(await within(dialog).findByText('Nothing was changed')).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/Insurer/)).toBeInvalid();
    // No code was sent, so it cannot be the duplicate.
    expect(within(dialog).getByLabelText(/Code/)).toBeValid();
    expect(within(dialog).queryByText(/Server text/)).toBeNull();
  });

  it('edits only what changed and marks the field a 422 names', async () => {
    const api = stubApi({
      [LIST]: () => pageOf([NILE]),
      'PATCH /insurance-providers/ins-1': () =>
        json({ code: 'validation_failed', fieldErrors: { phone: ['bad'] } }, 422),
    });
    show(<InsuranceProvidersSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Edit Nile Insurance' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit insurer' });
    await userEvent.type(within(dialog).getByLabelText(/Phone/), '+20 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(within(dialog).getByLabelText(/Phone/)).toBeInvalid());
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      phone: '+20 2',
    });
  });

  it('deactivates only after confirmation', async () => {
    const api = stubApi({
      [LIST]: () => pageOf([NILE]),
      'PATCH /insurance-providers/ins-1': () => envelope({ ...NILE, active: false }),
    });
    show(<InsuranceProvidersSection />);
    await userEvent.click(await screen.findByRole('button', { name: 'Deactivate Nile Insurance' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Deactivate Nile Insurance?' });
    expect(api.requests.some((request) => request.method === 'PATCH')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Insurer deactivated' }),
    );
    expect(api.requests.find((request) => request.method === 'PATCH')?.body).toEqual({
      active: false,
    });
  });

  it('sends one write when pressed twice before the loading state shows, and can retry', async () => {
    let status = 503;
    const api = stubApi({
      [LIST]: () => pageOf([NILE]),
      'POST /insurance-providers': () =>
        status === 201 ? json(envelope(OLD), 201) : json({ code: 'service_unavailable' }, status),
      'PATCH /insurance-providers/ins-1': () => envelope({ ...NILE, active: false }),
    });
    const sent = (method: string) => api.requests.filter((request) => request.method === method);
    show(<InsuranceProvidersSection />);
    await screen.findByText('Nile Insurance');
    await userEvent.click(screen.getByRole('button', { name: 'Add insurer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add an insurer' });
    await userEvent.type(within(dialog).getByLabelText(/Insurer/), 'Old Insurer');
    const add = within(dialog).getByRole('button', { name: 'Add insurer' });
    pressTwice(add);
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(sent('POST')).toHaveLength(1);

    // A failure frees the dialog: the next press is a new attempt.
    status = 201;
    await waitFor(() => expect(add).not.toHaveAttribute('aria-busy'));
    pressTwice(add);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Insurer added' }),
    );
    expect(sent('POST')).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: 'Deactivate Nile Insurance' }));
    const confirm = await screen.findByRole('alertdialog', { name: 'Deactivate Nile Insurance?' });
    pressTwice(within(confirm).getByRole('button', { name: 'Deactivate' }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Insurer deactivated' }),
    );
    expect(sent('PATCH')).toHaveLength(1);
  });

  it('requests nothing without settings.manageSystem, and says why', async () => {
    granted.clear();
    const api = stubApi({ [LIST]: () => pageOf([NILE]) });
    show(<InsuranceProvidersSection />);
    expect(
      await screen.findByText('Your account does not hold the permission this section needs.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add insurer' })).toBeNull();
    expect(api.requests).toEqual([]);
  });

  it('shows a 403 as a missing permission, and retries a failed load', async () => {
    let status = 403;
    stubApi({ [LIST]: () => (status === 200 ? pageOf([NILE]) : json({ code: 'x' }, status)) });
    const view = show(<InsuranceProvidersSection />);
    expect(
      await screen.findByText('Your account does not hold the permission this section needs.'),
    ).toBeInTheDocument();
    view.unmount();

    status = 500;
    show(<InsuranceProvidersSection />);
    const retry = await screen.findByRole('button', { name: /try again|retry/i });
    status = 200;
    await userEvent.click(retry);
    expect(await screen.findByText('Nile Insurance')).toBeInTheDocument();
  });

  it('renders in Arabic', async () => {
    await loadCatalogue('ar');
    setPreference('locale', 'ar');
    stubApi({ [LIST]: () => pageOf([NILE]) });
    show(
      <LocaleProvider>
        <InsuranceProvidersSection />
      </LocaleProvider>,
    );
    expect(
      await screen.findByRole('heading', { level: 1, name: 'شركات التأمين' }),
    ).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'تعطيل Nile Insurance' })).toBeInTheDocument();
    setPreference('locale', 'en');
    setFormatLocale('en');
  });
});

describe('HospitalCoveragePanel', () => {
  const row = {
    id: 'c1',
    hospitalId: 'h1',
    providerId: 'ins-1',
    planCode: 'GOLD',
    planName: 'Gold plan',
    active: true,
    startsOn: '2026-01-01',
    endsOn: null,
    createdAt: '2026-01-01T00:00:00.000Z',
  };

  it('lists one hospital’s coverage read-only, naming a missing insurer honestly', async () => {
    const api = stubApi({
      'GET /hospitals/h1/insurance-coverage': () =>
        pageOf([row, { ...row, id: 'c2', providerId: 'gone', planName: 'Lost plan' }]),
      [LIST]: () => pageOf([NILE]),
    });
    show(<HospitalCoveragePanel hospitalId="h1" />);
    expect(await screen.findByText('Nile Insurance')).toBeInTheDocument();
    expect(screen.getByText('Insurer not on the platform list')).toBeInTheDocument();
    expect(screen.getAllByText('Starts: Jan 1, 2026. Ends: no limit.')).toHaveLength(2);
    expect(screen.queryByRole('button')).toBeNull();
    expect(api.requests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('says when a hospital has recorded none', async () => {
    stubApi({ 'GET /hospitals/h1/insurance-coverage': () => pageOf([]) });
    show(<HospitalCoveragePanel hospitalId="h1" />);
    expect(
      await screen.findByText('This hospital has recorded no insurance coverage'),
    ).toBeInTheDocument();
  });
});
