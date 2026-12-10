import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type * as Env from '@/configs/env';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';

import { HospitalsSection } from './HospitalsSection';

/**
 * The hospital inventory (#121), against the live adapter with `fetch`
 * stubbed: what the screen asks the server for, and how it shows each
 * answer. These run as an account with neither write capability, so the
 * screen is read-only; the writes are in `HospitalGovernance.test.tsx`.
 */

vi.mock('@/configs/env', async (importOriginal) => {
  const actual: typeof Env = await importOriginal();
  return { ...actual, env: { ...actual.env, enableMocks: false } };
});

vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: null }),
  useCan: () => () => false,
  useToast: () => ({ toast: () => undefined }),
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
  vi.unstubAllGlobals();
});

const LOAD = { timeout: 5_000 };

const NILE = {
  id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0001',
  publicId: 'hsp_nile',
  name: 'Nile General',
  legalName: 'Nile General Hospital LLC',
  status: 'ACTIVE',
  timezone: 'Africa/Cairo',
  phone: '+20 2 5555 0100',
  email: 'desk@nile.test',
  createdAt: '2026-11-01T08:00:00.000Z',
  updatedAt: '2026-12-01T08:00:00.000Z',
};
const DELTA = {
  ...NILE,
  id: '6f1c1f0e-1d0a-4b1e-9a51-0c1f3c0a0002',
  publicId: 'hsp_delta',
  name: 'Delta Clinic',
  legalName: null,
  status: 'SUSPENDED',
  phone: null,
  email: null,
};

function page(items: readonly unknown[], extra: { page?: number; totalItems?: number } = {}) {
  const totalItems = extra.totalItems ?? items.length;
  return envelope({
    items,
    page: extra.page ?? 1,
    pageSize: 20,
    totalItems,
    totalPages: Math.ceil(totalItems / 20),
  });
}

function lists(requests: readonly StubbedRequest[]) {
  return requests.filter((request) => request.method === 'GET' && request.path === '/hospitals');
}

function renderSection() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={client}>
        <HospitalsSection />
      </QueryClientProvider>
    </MemoryRouter>,
  );
}

describe('HospitalsSection (#121)', () => {
  it('lists the hospitals the server returns, read-only', async () => {
    const api = stubApi({ 'GET /hospitals': () => page([NILE, DELTA]) });
    renderSection();

    expect(await screen.findByText('Nile General', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Nile General Hospital LLC')).toBeInTheDocument();
    expect(screen.getByText('Delta Clinic')).toBeInTheDocument();
    expect(screen.getByText('hsp_nile')).toBeInTheDocument();
    expect(screen.getAllByText('Suspended').length).toBeGreaterThan(0);
    expect(screen.getByText(/^Read-only\./)).toBeInTheDocument();

    // The first request: page 1 at the API's default size, no search, no filter.
    const [first] = lists(api.requests);
    expect(first?.query.get('page')).toBe('1');
    expect(first?.query.get('pageSize')).toBe('20');
    expect(first?.query.has('q')).toBe(false);
    expect(first?.query.has('status')).toBe(false);
    // Nothing on the screen writes.
    expect(api.requests.every((request) => request.method === 'GET')).toBe(true);
    expect(screen.queryByRole('button', { name: /add|new|create|suspend|edit/i })).toBeNull();
    expect(api.unmatched).toEqual([]);
  });

  it('searches on the server with the trimmed text, and sends no blank search', async () => {
    const api = stubApi({
      'GET /hospitals': (request) =>
        request.query.get('q') === 'nile' ? page([NILE]) : page([NILE, DELTA]),
    });
    renderSection();
    await screen.findByText('Delta Clinic', {}, LOAD);

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search hospitals' }), '  nile ');
    await waitFor(() => expect(screen.queryByText('Delta Clinic')).toBeNull(), LOAD);
    const searched = lists(api.requests).at(-1);
    expect(searched?.query.get('q')).toBe('nile');
    expect(searched?.query.get('page')).toBe('1');

    await userEvent.clear(screen.getByRole('searchbox', { name: 'Search hospitals' }));
    expect(await screen.findByText('Delta Clinic', {}, LOAD)).toBeInTheDocument();
    expect(lists(api.requests).at(-1)?.query.has('q')).toBe(false);
  });

  it('filters by status on the server', async () => {
    const api = stubApi({
      'GET /hospitals': (request) =>
        request.query.get('status') === 'SUSPENDED' ? page([DELTA]) : page([NILE, DELTA]),
    });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);

    await userEvent.click(screen.getByRole('combobox', { name: 'Filter by status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Suspended' }));

    await waitFor(() => expect(screen.queryByText('Nile General')).toBeNull(), LOAD);
    expect(lists(api.requests).at(-1)?.query.get('status')).toBe('SUSPENDED');
  });

  it('pages on the server', async () => {
    const api = stubApi({
      'GET /hospitals': (request) =>
        request.query.get('page') === '2'
          ? page([DELTA], { page: 2, totalItems: 21 })
          : page([NILE], { totalItems: 21 }),
    });
    renderSection();
    await screen.findByText('Nile General', {}, LOAD);

    await userEvent.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Delta Clinic', {}, LOAD)).toBeInTheDocument();
    expect(lists(api.requests).at(-1)?.query.get('page')).toBe('2');
  });

  it('says when there are no hospitals, and when none match the filters', async () => {
    stubApi({ 'GET /hospitals': () => page([]) });
    renderSection();
    expect(await screen.findByText('No hospitals yet', {}, LOAD)).toBeInTheDocument();

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search hospitals' }), 'zzz');
    expect(
      await screen.findByText('No hospital matches these filters', {}, LOAD),
    ).toBeInTheDocument();
  });

  it('shows a failed load as an error with Retry, and recovers', async () => {
    let fail = true;
    stubApi({
      'GET /hospitals': () =>
        fail ? json({ code: 'internal_error', message: 'boom' }, 500) : page([NILE]),
    });
    renderSection();

    const alert = await screen.findByRole('alert', {}, LOAD);
    expect(alert).toHaveTextContent("Couldn't load this section");
    expect(screen.queryByText('Nile General')).toBeNull();

    fail = false;
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Nile General', {}, LOAD)).toBeInTheDocument();
  });

  it('treats a malformed list as a failure, never as rows', async () => {
    stubApi({ 'GET /hospitals': () => envelope({ items: [{ id: 'x' }] }) });
    renderSection();
    expect(await screen.findByRole('alert', {}, LOAD)).toBeInTheDocument();
  });

  it('shows a status this client does not know as unknown, without failing the list', async () => {
    stubApi({ 'GET /hospitals': () => page([{ ...NILE, status: 'ARCHIVED' }]) });
    renderSection();
    expect(await screen.findByText('Nile General', {}, LOAD)).toBeInTheDocument();
    expect(screen.getByText('Unknown status')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('opens a hospital read from its detail route, not from the row', async () => {
    const api = stubApi({
      'GET /hospitals': () => page([DELTA]),
      [`GET /hospitals/${DELTA.id}`]: () =>
        envelope({
          ...DELTA,
          name: 'Delta Clinic (renamed)',
          updatedAt: '2026-12-09T08:00:00.000Z',
        }),
    });
    renderSection();

    await userEvent.click(await screen.findByText('Delta Clinic', {}, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Hospital details' });
    const detail = await within(drawer).findByTestId('hospital-detail', {}, LOAD);
    expect(detail).toHaveTextContent('Delta Clinic (renamed)');
    expect(detail).toHaveTextContent('hsp_delta');
    expect(detail).toHaveTextContent('Africa/Cairo');
    expect(detail).toHaveTextContent('Suspended');
    // Null legal name, phone and email are said to be unrecorded, not blank.
    expect(within(detail).getAllByText('Not recorded')).toHaveLength(3);
    expect(api.requests.some((request) => request.path === `/hospitals/${DELTA.id}`)).toBe(true);
    // Without the capabilities, no write control and no administrator roster.
    expect(within(drawer).queryByRole('button', { name: /edit|change status|assign/i })).toBeNull();
    expect(api.requests.some((request) => request.path.endsWith('/admins'))).toBe(false);
  });

  it('reports a detail that failed to load inside the panel, with Retry', async () => {
    let fail = true;
    stubApi({
      'GET /hospitals': () => page([NILE]),
      [`GET /hospitals/${NILE.id}`]: () =>
        fail ? json({ code: 'not_found', message: 'Not found' }, 404) : envelope(NILE),
    });
    renderSection();

    await userEvent.click(await screen.findByText('Nile General', {}, LOAD));
    const drawer = await screen.findByRole('dialog', { name: 'Hospital details' });
    const alert = await within(drawer).findByRole('alert', {}, LOAD);
    expect(within(drawer).queryByTestId('hospital-detail')).toBeNull();

    fail = false;
    await userEvent.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(await within(drawer).findByTestId('hospital-detail', {}, LOAD)).toHaveTextContent(
      'desk@nile.test',
    );
  });
});
