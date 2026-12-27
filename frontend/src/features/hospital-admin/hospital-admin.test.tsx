import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { EntityDetailPage } from './pages/EntityDetailPage';
import { EntityListPage } from './pages/EntityListPage';
import { HospitalAdminHomePage } from './pages/HospitalAdminHomePage';

/**
 * The Hospital Admin workspace's screens (#120) against the hospital
 * administration API, stubbed at `fetch`. The session's scope is pinned to
 * one hospital; every request must carry that hospital and no other, and
 * what is shown must be what the server answered.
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
  // The landing page's widget layout is saved under the signed-in user.
  useAuth: () => ({ user: { id: 'hospital-admin-1' } }),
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

function hospitalScope(): AdminScopeState {
  return {
    status: 'ready',
    scope: { type: 'hospital', hospital: { id: HOSPITAL_ID, name: 'Al Noor Hospital' } },
  };
}
scope.current = hospitalScope();

afterEach(() => {
  scope.current = hospitalScope();
  can.permissions = ['settings.manageSystem'];
  toast.mockReset();
  invalidateScope.mockReset();
  vi.unstubAllGlobals();
});

const STAMP = { createdAt: '2026-11-01T09:00:00.000Z', updatedAt: '2026-11-02T09:00:00.000Z' };

function clinic(id: string, name: string, status = 'ACTIVE') {
  return { id, publicId: `CL-${id}`, hospitalId: HOSPITAL_ID, name, status, ...STAMP };
}

function location(id: string, name: string) {
  return {
    id,
    hospitalId: HOSPITAL_ID,
    name,
    addressLine1: '1 King St',
    addressLine2: null,
    city: 'Amman',
    region: null,
    postalCode: null,
    countryCode: 'JO',
    latitude: null,
    longitude: null,
    status: 'ACTIVE',
    timezone: null,
    ...STAMP,
  };
}

function page(items: readonly unknown[], totalItems = items.length) {
  return envelope({
    items,
    page: 1,
    pageSize: 20,
    totalItems,
    totalPages: Math.ceil(totalItems / 20),
  });
}

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(tree(client, path));
}

function tree(client: QueryClient, path: string) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/hospital-admin" element={<HospitalAdminHomePage />} />
          <Route path="/hospital-admin/clinics" element={<EntityListPage kind="clinics" />} />
          <Route path="/hospital-admin/clinics/:id" element={<EntityDetailPage kind="clinics" />} />
          <Route path="/hospital-admin/locations" element={<EntityListPage kind="locations" />} />
          <Route
            path="/hospital-admin/departments"
            element={<EntityListPage kind="departments" />}
          />
          <Route
            path="/hospital-admin/departments/:id"
            element={<EntityDetailPage kind="departments" />}
          />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

const paths = (requests: readonly StubbedRequest[]) =>
  requests.map((request) => `${request.method} ${request.path}`);

describe('Hospital Admin: collections', () => {
  it('reads the session hospital’s clinics, paged by the server', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () =>
        page([clinic('c1', 'Cardiology Clinic'), clinic('c2', 'Eye Clinic', 'INACTIVE')]),
    });
    renderAt('/hospital-admin/clinics');

    expect(await screen.findByText('Cardiology Clinic')).toBeInTheDocument();
    expect(screen.getByText('Eye Clinic')).toBeInTheDocument();
    expect(screen.getByText('Inactive')).toBeInTheDocument();
    const [request] = api.requests;
    expect(request?.query.get('page')).toBe('1');
    expect(request?.query.get('pageSize')).toBe('20');
    expect(request?.query.has('q')).toBe(false);
    expect(api.unmatched).toEqual([]);
  });

  it('sends the search and the status filter to the server, not a client filter', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([clinic('c1', 'Cardiology Clinic')]),
    });
    renderAt('/hospital-admin/clinics');
    await screen.findByText('Cardiology Clinic');

    await userEvent.type(screen.getByRole('searchbox', { name: 'Search clinics' }), ' cardio ');
    await waitFor(() => expect(api.requests.at(-1)?.query.get('q')).toBe('cardio'));

    await userEvent.click(screen.getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Inactive' }));
    await waitFor(() => expect(api.requests.at(-1)?.query.get('status')).toBe('INACTIVE'));
    expect(api.requests.at(-1)?.query.get('page')).toBe('1');
  });

  it('says a hospital has no departments yet, rather than showing an empty table', async () => {
    stubApi({ [`GET /hospitals/${HOSPITAL_ID}/departments`]: () => page([]) });
    renderAt('/hospital-admin/departments');
    expect(await screen.findByText('No departments yet')).toBeInTheDocument();
  });

  it('creates a clinic only after the form passes, then opens what the server stored', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([]),
      [`POST /hospitals/${HOSPITAL_ID}/clinics`]: () => envelope(clinic('c9', 'Dental Clinic')),
    });
    renderAt('/hospital-admin/clinics');
    await screen.findByText('No clinics yet');

    await userEvent.click(screen.getByRole('button', { name: 'New clinic' }));
    const dialog = await screen.findByRole('dialog', { name: 'New clinic' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(within(dialog).getByText('Enter a value.')).toBeInTheDocument();
    expect(paths(api.requests)).not.toContain(`POST /hospitals/${HOSPITAL_ID}/clinics`);

    await userEvent.type(within(dialog).getByLabelText('Name'), '  Dental Clinic ');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent('/hospital-admin/clinics/c9'),
    );
    const post = api.requests.find((request) => request.method === 'POST');
    expect(post?.body).toEqual({ name: 'Dental Clinic' });
    expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Clinic created' });
  });

  it('keeps the draft and explains a 409 (a duplicate name), without a fake success', async () => {
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([]),
      [`POST /hospitals/${HOSPITAL_ID}/clinics`]: () =>
        json({ code: 'conflict', message: 'A clinic with this name exists' }, 409),
    });
    renderAt('/hospital-admin/clinics');
    await screen.findByText('No clinics yet');

    await userEvent.click(screen.getByRole('button', { name: 'New clinic' }));
    const dialog = await screen.findByRole('dialog', { name: 'New clinic' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Dental Clinic');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText('Nothing was saved')).toBeInTheDocument();
    expect(within(dialog).getByText(/conflicts with an existing record/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Dental Clinic');
    expect(toast).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/hospital-admin/clinics');
  });

  it('marks the fields a 422 names', async () => {
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/locations`]: () => page([]),
      [`POST /hospitals/${HOSPITAL_ID}/locations`]: () =>
        json(
          { code: 'validation_failed', fieldErrors: { timezone: ['Unknown IANA time zone'] } },
          422,
        ),
    });
    renderAt('/hospital-admin/locations');
    await screen.findByText('No locations yet');

    await userEvent.click(screen.getByRole('button', { name: 'New location' }));
    const dialog = await screen.findByRole('dialog', { name: 'New location' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'North Wing');
    await userEvent.type(within(dialog).getByLabelText('Address line 1'), '1 King St');
    await userEvent.type(within(dialog).getByLabelText('City'), 'Amman');
    await userEvent.type(within(dialog).getByLabelText('Country code'), 'jo');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(
      await within(dialog).findByText(
        'The server did not accept this value. Check it and try again.',
      ),
    ).toBeInTheDocument();
    // The server's English text is not shown.
    expect(within(dialog).queryByText('Unknown IANA time zone')).not.toBeInTheDocument();
  });

  it('sends a location with blanks as null and the country code upper-cased', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/locations`]: () => page([]),
      [`POST /hospitals/${HOSPITAL_ID}/locations`]: () => envelope(location('l1', 'North Wing')),
    });
    renderAt('/hospital-admin/locations');
    await screen.findByText('No locations yet');

    await userEvent.click(screen.getByRole('button', { name: 'New location' }));
    const dialog = await screen.findByRole('dialog', { name: 'New location' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'North Wing');
    await userEvent.type(within(dialog).getByLabelText('Address line 1'), '1 King St');
    await userEvent.type(within(dialog).getByLabelText('City'), 'Amman');
    await userEvent.type(within(dialog).getByLabelText('Country code'), 'jo');
    await userEvent.type(within(dialog).getByLabelText('Latitude'), '31.95');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    // Half a coordinate pair is refused before any request.
    expect(
      within(dialog).getByText('Enter both latitude and longitude, or neither.'),
    ).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText('Longitude'), '35.91');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.requests.some((r) => r.method === 'POST')).toBe(true));
    expect(api.requests.find((r) => r.method === 'POST')?.body).toEqual({
      name: 'North Wing',
      addressLine1: '1 King St',
      addressLine2: null,
      city: 'Amman',
      region: null,
      postalCode: null,
      countryCode: 'JO',
      latitude: 31.95,
      longitude: 35.91,
      timezone: null,
    });
  });

  it('shows a 403 as a refusal and re-reads the session scope', async () => {
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => json({ code: 'forbidden' }, 403),
    });
    renderAt('/hospital-admin/clinics');

    expect(await screen.findByText('This list could not be loaded')).toBeInTheDocument();
    expect(screen.getByText(/not allowed to do this/)).toBeInTheDocument();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
  });

  it('says how long a throttled request must wait', async () => {
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([]),
      [`POST /hospitals/${HOSPITAL_ID}/clinics`]: () =>
        new Response(JSON.stringify({ code: 'rate_limited' }), {
          status: 429,
          headers: { 'Content-Type': 'application/json', 'Retry-After': '42' },
        }),
    });
    renderAt('/hospital-admin/clinics');
    await screen.findByText('No clinics yet');
    await userEvent.click(screen.getByRole('button', { name: 'New clinic' }));
    const dialog = await screen.findByRole('dialog', { name: 'New clinic' });
    await userEvent.type(within(dialog).getByLabelText('Name'), 'Dental Clinic');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    expect(await within(dialog).findByText(/Try again in 42 seconds/)).toBeInTheDocument();
  });

  it('offers no create, edit or status action without settings.manageSystem', async () => {
    can.permissions = [];
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([clinic('c1', 'Cardiology Clinic')]),
      [`GET /hospitals/${HOSPITAL_ID}/clinics/c1`]: () =>
        envelope(clinic('c1', 'Cardiology Clinic')),
    });
    renderAt('/hospital-admin/clinics');
    await screen.findByText('Cardiology Clinic');
    expect(screen.queryByRole('button', { name: 'New clinic' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByText('Cardiology Clinic'));
    await screen.findByText('CL-c1');
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deactivate' })).not.toBeInTheDocument();
  });
});

/** #287, #430: a department with no catalogue link can hold no room, and is fixed here. */
describe('Hospital Admin: a department’s catalogue link', () => {
  const CARDIOLOGY = 'ca000000-0000-4000-8000-000000000001';
  const GONE = 'ca000000-0000-4000-8000-000000000009';
  const department = (catalogueDepartmentId: string | null) => ({
    id: 'd1',
    hospitalId: HOSPITAL_ID,
    name: 'Heart unit',
    description: '',
    status: 'ACTIVE',
    catalogueDepartmentId,
    ...STAMP,
  });
  const PATH = `/hospitals/${HOSPITAL_ID}/departments/d1`;
  const catalogue = {
    'GET /patient/departments': () => envelope([{ id: CARDIOLOGY, name: 'Cardiology' }]),
  };
  const edit = async () => {
    await userEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    return screen.findByRole('dialog');
  };
  const patchBody = (api: { requests: readonly StubbedRequest[] }) =>
    api.requests.find((request) => request.method === 'PATCH')?.body;

  it('links an unlinked department', async () => {
    const api = stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () => envelope(department(null)),
      [`PATCH ${PATH}`]: () => envelope(department(CARDIOLOGY)),
    });
    renderAt('/hospital-admin/departments/d1');
    expect(await screen.findByText('Not linked')).toBeInTheDocument();
    const dialog = await edit();
    const field = within(dialog).getByRole('combobox', { name: 'Catalogue department' });
    await waitFor(() => expect(field).toBeEnabled());
    await userEvent.click(field);
    await userEvent.click(await screen.findByRole('option', { name: 'Cardiology' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchBody(api)).toEqual({ catalogueDepartmentId: CARDIOLOGY }));
  });

  it('keeps, and does not resend, a link to an entry that left the catalogue', async () => {
    const api = stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () => envelope(department(GONE)),
      [`PATCH ${PATH}`]: () => envelope(department(GONE)),
    });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    await waitFor(() =>
      expect(
        within(dialog).getByRole('combobox', { name: 'Catalogue department' }),
      ).toHaveTextContent(/no longer in the catalogue/),
    );
    await userEvent.type(within(dialog).getByLabelText('Name'), ' 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchBody(api)).toEqual({ name: 'Heart unit 2' }));
  });

  it('does not revert another administrator’s link that arrives while the form is open', async () => {
    let row = department(null);
    const api = stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () => envelope(row),
      [`PATCH ${PATH}`]: () => envelope(row),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(tree(client, '/hospital-admin/departments/d1'));
    const dialog = await edit();

    // Someone else links it and rewrites its description; a refetch brings both.
    row = { ...department(CARDIOLOGY), description: 'Theirs' };
    await client.invalidateQueries();
    expect(await screen.findByText('Theirs')).toBeInTheDocument();

    await userEvent.type(within(dialog).getByLabelText('Name'), ' 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchBody(api)).toEqual({ name: 'Heart unit 2' }));
  });

  it('sends a field again after a lost answer, even when it is typed back', async () => {
    const api = stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () => envelope(department(null)),
      [`PATCH ${PATH}`]: () => json({ code: 'internal', ref: 'E' }, 502),
    });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    const name = within(dialog).getByLabelText('Name');
    const patches = () => api.requests.filter((request) => request.method === 'PATCH');
    await userEvent.type(name, ' 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches()).toHaveLength(1));
    await within(dialog).findByRole('alert');

    // The rename may have been stored, so the old name is a change to send.
    await userEvent.clear(name);
    await userEvent.type(name, 'Heart unit');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]?.body).toEqual({ name: 'Heart unit' });
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it.each([
    ['a gateway failure', 502, 'internal'],
    ['a rate limit', 429, 'rate_limited'],
  ])('keeps the form and what was typed when the re-read meets %s too', async (_, status, code) => {
    let saved = false;
    const api = stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () =>
        saved ? json({ code, ref: 'E' }, status) : envelope(department(null)),
      [`PATCH ${PATH}`]: () => {
        saved = true;
        return json({ code: 'internal', ref: 'E' }, 502);
      },
    });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    const reads = () =>
      api.requests.filter((request) => request.method === 'GET' && request.path === PATH).length;
    const before = reads();
    await userEvent.type(within(dialog).getByLabelText('Name'), ' 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByRole('alert');
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    // Long enough for the failed re-read to reach the page.
    await new Promise((resolve) => setTimeout(resolve, 100));

    const form = screen.getByRole('dialog');
    expect(within(form).getByLabelText('Name')).toHaveValue('Heart unit 2');
    expect(within(form).getByRole('alert')).toBeInTheDocument();
  });

  it('stops showing the record once the server refuses to read it', async () => {
    let refused = false;
    stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () =>
        refused ? json({ code: 'forbidden', ref: 'E' }, 403) : envelope(department(null)),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(tree(client, '/hospital-admin/departments/d1'));
    expect(await screen.findByRole('button', { name: 'Edit' })).toBeInTheDocument();
    refused = true;
    await client.invalidateQueries();
    await waitFor(() => expect(screen.queryByText('Heart unit')).not.toBeInTheDocument());
  });

  it('does not send again a field the server definitely refused', async () => {
    let row = department(null);
    let refuse = true;
    const api = stubApi({
      ...catalogue,
      [`GET ${PATH}`]: () => envelope(row),
      [`PATCH ${PATH}`]: () => {
        if (!refuse) return envelope(row);
        refuse = false;
        return json({ code: 'conflict', ref: 'E' }, 409);
      },
    });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    const name = within(dialog).getByLabelText('Name');
    // Another administrator renames it meanwhile.
    row = { ...row, name: 'Theirs' };
    await userEvent.type(name, ' 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await within(dialog).findByRole('alert');
    await userEvent.clear(name);
    await userEvent.type(name, 'Heart unit');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Description/ }), 'x');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    const patches = () => api.requests.filter((request) => request.method === 'PATCH');
    await waitFor(() => expect(patches()).toHaveLength(2));
    expect(patches()[1]?.body).toEqual({ description: 'x' });
  });

  it('sends nothing when nothing was changed, and closes', async () => {
    const api = stubApi({ ...catalogue, [`GET ${PATH}`]: () => envelope(department(null)) });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(patchBody(api)).toBeUndefined();
  });

  it('does not say a link left the catalogue while the catalogue is loading', async () => {
    let answer: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      answer = resolve;
    });
    stubApi({ ...catalogue, [`GET ${PATH}`]: () => envelope(department(CARDIOLOGY)) });
    const stubbed = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      if (String(input).includes('/patient/departments')) await gate;
      return stubbed(input, init);
    });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    const field = within(dialog).getByRole('combobox', { name: 'Catalogue department' });
    expect(field).toHaveTextContent('Linked');
    expect(field).not.toHaveTextContent(/no longer in the catalogue/);
    answer();
    await waitFor(() => expect(field).toHaveTextContent('Cardiology'));
  });

  it('still saves the rest when the catalogue cannot be read', async () => {
    const api = stubApi({
      'GET /patient/departments': () => json({ code: 'internal', ref: 'E' }, 500),
      [`GET ${PATH}`]: () => envelope(department(CARDIOLOGY)),
      [`PATCH ${PATH}`]: () => envelope(department(CARDIOLOGY)),
    });
    renderAt('/hospital-admin/departments/d1');
    const dialog = await edit();
    expect(
      await within(dialog).findByText(/department catalogue could not be loaded/),
    ).toBeInTheDocument();
    const field = within(dialog).getByRole('combobox', { name: 'Catalogue department' });
    expect(field).toBeDisabled();
    // Unread is not the same as gone.
    expect(field).toHaveTextContent('Linked');
    expect(field).not.toHaveTextContent(/no longer in the catalogue/);
    await userEvent.type(within(dialog).getByLabelText('Name'), ' 2');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(patchBody(api)).toEqual({ name: 'Heart unit 2' }));
  });
});

describe('Hospital Admin: one record', () => {
  it('asks for an id from the URL only inside the session hospital', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics/c1`]: () =>
        envelope(clinic('c1', 'Cardiology Clinic')),
    });
    renderAt('/hospital-admin/clinics/c1');

    expect(await screen.findByText('CL-c1')).toBeInTheDocument();
    expect(paths(api.requests)).toEqual([`GET /hospitals/${HOSPITAL_ID}/clinics/c1`]);
    expect(paths(api.requests).some((path) => path.includes(OTHER_ID))).toBe(false);
  });

  it('says "Not found" for an id the hospital does not have (404), with nothing else', async () => {
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics/${OTHER_ID}`]: () =>
        json({ code: 'not_found', message: 'Clinic not found' }, 404),
    });
    renderAt(`/hospital-admin/clinics/${OTHER_ID}`);

    expect(await screen.findByRole('heading', { name: 'Not found' })).toBeInTheDocument();
    expect(screen.queryByText('Clinic not found')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('deactivates only after confirmation, and shows the status the server returns', async () => {
    let stored = clinic('c1', 'Cardiology Clinic');
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics/c1`]: () => envelope(stored),
      [`PATCH /hospitals/${HOSPITAL_ID}/clinics/c1`]: (request) => {
        stored = { ...stored, ...(request.body as object) };
        return envelope(stored);
      },
    });
    renderAt('/hospital-admin/clinics/c1');
    await screen.findByText('CL-c1');

    await userEvent.click(screen.getByRole('button', { name: 'Deactivate' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(api.requests.some((r) => r.method === 'PATCH')).toBe(false);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Deactivate' }));

    await waitFor(() =>
      expect(api.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ status: 'INACTIVE' }),
    );
    expect(await screen.findByText('Inactive')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reactivate' })).toBeInTheDocument();
  });

  it('edits a clinic and keeps the dialog open on a 409', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics/c1`]: () =>
        envelope(clinic('c1', 'Cardiology Clinic')),
      [`PATCH /hospitals/${HOSPITAL_ID}/clinics/c1`]: () => json({ code: 'conflict' }, 409),
    });
    renderAt('/hospital-admin/clinics/c1');
    await screen.findByText('CL-c1');

    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Edit clinic' });
    const name = within(dialog).getByLabelText('Name');
    expect(name).toHaveValue('Cardiology Clinic');
    await userEvent.clear(name);
    await userEvent.type(name, 'Heart Clinic');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));

    expect(await within(dialog).findByText('Nothing was saved')).toBeInTheDocument();
    expect(api.requests.find((r) => r.method === 'PATCH')?.body).toEqual({ name: 'Heart Clinic' });
    expect(within(dialog).getByLabelText('Name')).toHaveValue('Heart Clinic');
  });
});

describe('Hospital Admin: landing page', () => {
  it('names the scoped hospital, reads its profile and the server’s totals', async () => {
    stubApi({
      [`GET /hospitals/${HOSPITAL_ID}`]: () =>
        envelope({
          id: HOSPITAL_ID,
          publicId: 'HSP-001',
          name: 'Al Noor Hospital',
          legalName: null,
          status: 'ACTIVE',
          timezone: 'Asia/Amman',
          phone: null,
          email: 'desk@alnoor.test',
          ...STAMP,
        }),
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([clinic('c1', 'A')], 7),
      [`GET /hospitals/${HOSPITAL_ID}/locations`]: () => page([], 0),
      [`GET /hospitals/${HOSPITAL_ID}/departments`]: () => page([], 12),
    });
    renderAt('/hospital-admin');

    expect(screen.getByTestId('hospital-admin-scope')).toHaveTextContent(
      /You administer .*Al Noor Hospital.*Other hospitals and platform-wide settings are not available/,
    );
    expect(await screen.findByText('Asia/Amman')).toBeInTheDocument();
    expect(screen.getByText('HSP-001')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId('hospital-admin-total-clinics')).toHaveTextContent('7'),
    );
    expect(screen.getByTestId('hospital-admin-total-departments')).toHaveTextContent('12');
    expect(screen.getByTestId('hospital-admin-total-locations')).toHaveTextContent('0');
    // The profile is read-only: editing it is platform-tier on the API.
    expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
  });

  it('opens on the five default widgets the account may see, and saves nothing until a change', async () => {
    can.permissions = ['settings.manageSystem', 'doctors.manage'];
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}`]: () =>
        envelope({
          id: HOSPITAL_ID,
          publicId: 'HSP-001',
          name: 'Al Noor Hospital',
          legalName: null,
          status: 'ACTIVE',
          timezone: 'Asia/Amman',
          phone: null,
          email: null,
          ...STAMP,
        }),
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([], 3),
      [`GET /hospitals/${HOSPITAL_ID}/locations`]: () => page([], 1),
      [`GET /hospitals/${HOSPITAL_ID}/departments`]: () => page([], 4),
      [`GET /hospitals/${HOSPITAL_ID}/doctor-employments`]: () => page([], 9),
    });
    renderAt('/hospital-admin');

    const list = screen.getByRole('list', { name: 'Dashboard widgets' });
    expect(
      within(list)
        .getAllByRole('listitem')
        .map((item) => item.getAttribute('data-widget-id'))
        .filter((id) => id !== null),
    ).toEqual([
      'hospital-profile',
      'total-clinics',
      'total-locations',
      'total-departments',
      'active-doctors',
    ]);
    await waitFor(() =>
      expect(screen.getByTestId('hospital-admin-total-employments')).toHaveTextContent('9'),
    );
    // Only active employments are counted, and only this hospital's.
    expect(
      api.requests.some(
        (request) =>
          request.path === `/hospitals/${HOSPITAL_ID}/doctor-employments` &&
          request.query.get('status') === 'active',
      ),
    ).toBe(true);
    expect(
      window.localStorage.getItem('medora.hospital-admin-1.hospitalAdminDashboardWidgets'),
    ).toBeNull();
  });

  it('neither shows nor requests a widget whose capability the account lacks', async () => {
    // settings.manageSystem but not doctors.manage: the active-doctors default
    // is dropped, and its roster is never asked for.
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}`]: () => json({}, 404),
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([], 0),
      [`GET /hospitals/${HOSPITAL_ID}/locations`]: () => page([], 0),
      [`GET /hospitals/${HOSPITAL_ID}/departments`]: () => page([], 0),
    });
    renderAt('/hospital-admin');

    await waitFor(() =>
      expect(screen.getByTestId('hospital-admin-total-clinics')).toHaveTextContent('0'),
    );
    expect(screen.queryByTestId('hospital-admin-total-employments')).not.toBeInTheDocument();
    expect(paths(api.requests).some((path) => path.includes('doctor-employments'))).toBe(false);

    // Nor is it offered in Customize.
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Customize' }));
    const drawer = screen.getByRole('dialog', { name: 'Customize dashboard' });
    expect(
      within(drawer).queryByRole('checkbox', { name: 'Active doctors' }),
    ).not.toBeInTheDocument();
    expect(within(drawer).getByRole('checkbox', { name: 'Clinics' })).toBeChecked();
  });

  it('keeps focus on a control when the last widget it may see is removed', async () => {
    // The saved layout still holds active-doctors, which this account may not
    // see: removing Clinics empties the page while the list is not empty.
    window.localStorage.setItem(
      'medora.hospital-admin-1.hospitalAdminDashboardWidgets',
      JSON.stringify(['active-doctors', 'total-clinics']),
    );
    stubApi({ [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([], 0) });
    renderAt('/hospital-admin');
    const user = userEvent.setup();

    await user.click(await screen.findByRole('button', { name: 'Clinics options' }));
    await user.click(screen.getByRole('menuitem', { name: 'Remove from dashboard' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Customize' })).toHaveFocus();
    });
    // The hidden widget is not dropped from the saved layout.
    expect(
      JSON.parse(
        window.localStorage.getItem('medora.hospital-admin-1.hospitalAdminDashboardWidgets') ??
          'null',
      ),
    ).toEqual(['active-doctors']);
  });

  it('explains a missing capability and makes no request', () => {
    can.permissions = [];
    const api = stubApi({});
    renderAt('/hospital-admin');

    expect(
      screen.getByText('Hospital configuration is not available to your account'),
    ).toBeInTheDocument();
    expect(api.requests).toEqual([]);
  });
});

describe('Hospital Admin: the session hospital changes', () => {
  it('re-reads under the new hospital and never shows the previous one’s rows', async () => {
    const api = stubApi({
      [`GET /hospitals/${HOSPITAL_ID}/clinics`]: () => page([clinic('c1', 'Old Hospital Clinic')]),
      [`GET /hospitals/${OTHER_ID}/clinics`]: () => page([]),
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const view = render(tree(client, '/hospital-admin/clinics'));
    expect(await screen.findByText('Old Hospital Clinic')).toBeInTheDocument();

    // The server now resolves this administrator to another hospital.
    scope.current = {
      status: 'ready',
      scope: { type: 'hospital', hospital: { id: OTHER_ID, name: 'Second Hospital' } },
    };
    view.rerender(tree(client, '/hospital-admin/clinics'));
    // Not even while the new hospital's page loads: no placeholder from the old one.
    expect(screen.queryByText('Old Hospital Clinic')).not.toBeInTheDocument();

    expect(await screen.findByText('No clinics yet')).toBeInTheDocument();
    expect(screen.queryByText('Old Hospital Clinic')).not.toBeInTheDocument();
    expect(paths(api.requests)).toContain(`GET /hospitals/${OTHER_ID}/clinics`);
  });
});
