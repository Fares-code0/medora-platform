import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { ROSTER_PAGE_SIZE } from './model/staffing';
import { DoctorEmploymentsPage } from './pages/DoctorEmploymentsPage';
import { StaffingPage } from './pages/StaffingPage';

/**
 * Hospital staffing (#120 Part B, rosters #200) against the staffing API, stubbed at
 * `fetch`. The session's scope is pinned to one hospital: every write must
 * carry that hospital and no other, a platform-tier route (transfer, admin
 * grants) must never be called, and what is shown must be what the server
 * answered.
 */

const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '99999999-9999-4999-8999-999999999999';
const DOCTOR_ID = '22222222-2222-4222-8222-222222222222';
const STAFF_ID = '33333333-3333-4333-8333-333333333333';
const EMPLOYMENT_ID = '44444444-4444-4444-8444-444444444444';
const AFFILIATION_ID = '55555555-5555-4555-8555-555555555555';
const DEPARTMENT_ID = '66666666-6666-4666-8666-666666666666';
const REASON = 'Joining the cardiology rota';

const { scope, can, toast, invalidateScope } = vi.hoisted(() => ({
  scope: { current: null as unknown as AdminScopeState },
  can: { permissions: [] as string[] },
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

const ALL = ['doctors.manage', 'roles.manage'];

function hospitalScope(id = HOSPITAL_ID, name = 'Al Noor Hospital'): AdminScopeState {
  return { status: 'ready', scope: { type: 'hospital', hospital: { id, name } } };
}
scope.current = hospitalScope();
can.permissions = ALL;

afterEach(() => {
  scope.current = hospitalScope();
  can.permissions = ALL;
  toast.mockReset();
  invalidateScope.mockReset();
  vi.unstubAllGlobals();
});

function employment(overrides: Record<string, unknown> = {}) {
  return {
    id: EMPLOYMENT_ID,
    doctorId: DOCTOR_ID,
    hospital: { id: HOSPITAL_ID, name: 'Al Noor Hospital' },
    hospitalDepartmentId: null,
    startedAt: '2026-10-01T08:00:00.000Z',
    endedAt: null,
    active: true,
    ...overrides,
  };
}

function result(id: string, hospitalId = HOSPITAL_ID, sessionsRevoked = 0) {
  return envelope({ id, hospitalId, sessionsRevoked });
}

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function tree(client: QueryClient, path: string) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/hospital-admin/staffing" element={<StaffingPage />} />
          <Route
            path="/hospital-admin/staffing/doctors/:doctorId"
            element={<DoctorEmploymentsPage />}
          />
        </Routes>
        <Where />
      </MemoryRouter>
    </QueryClientProvider>
  );
}

function renderAt(path: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { client, ...render(tree(client, path)) };
}

const paths = (requests: readonly StubbedRequest[]) =>
  requests.map((request) => `${request.method} ${request.path}`);

const posts = (requests: readonly StubbedRequest[]) =>
  requests.filter((request) => request.method === 'POST');

/** Everything but a read: the page's own roster reads are not writes. */
const writes = (requests: readonly StubbedRequest[]) =>
  requests.filter((request) => request.method !== 'GET');

const rosterReads = (requests: readonly StubbedRequest[], kind: string) =>
  requests.filter(
    (request) => request.method === 'GET' && request.path.endsWith(`/${kind}`),
  );

interface RosterRow {
  readonly id: string;
  readonly subjectId: string;
  readonly displayName: string;
  readonly role: string;
  readonly department: { id: string; name: string } | null;
  readonly startedAt: string;
  readonly endedAt: string | null;
  readonly active: boolean;
}

function rosterRow(overrides: Partial<RosterRow> = {}): RosterRow {
  return {
    id: AFFILIATION_ID,
    subjectId: STAFF_ID,
    displayName: 'Sara Haddad',
    role: 'nurse',
    department: null,
    startedAt: '2026-10-01T08:00:00.000Z',
    endedAt: null,
    active: true,
    ...overrides,
  };
}

/**
 * The server's roster page (`StaffingPage`), honouring `status` and
 * `page` the way the backend does. `subject` is the wire name of the
 * subject id (`doctorId` or `staffId`).
 */
function rosterPage(
  request: StubbedRequest,
  rows: readonly RosterRow[],
  subject: 'doctorId' | 'staffId',
  totalItems?: number,
) {
  const status = request.query.get('status') ?? 'active';
  const page = Number(request.query.get('page') ?? '1');
  const pageSize = Number(request.query.get('pageSize') ?? '20');
  const kept = rows.filter((row) =>
    status === 'all' ? true : status === 'active' ? row.active : !row.active,
  );
  const total = totalItems ?? kept.length;
  return envelope({
    items: kept.map(({ subjectId, ...row }) => ({ ...row, [subject]: subjectId })),
    page,
    pageSize,
    totalItems: total,
    totalPages: Math.ceil(total / pageSize),
  });
}

/** Empty rosters for both hospitals a test may hold, unless a test overrides them. */
function stubStaffing(routes: Parameters<typeof stubApi>[0] = {}) {
  const empty: Parameters<typeof stubApi>[0] = {};
  for (const id of [HOSPITAL_ID, OTHER_ID]) {
    empty[`GET /hospitals/${id}/doctor-employments`] = (request) =>
      rosterPage(request, [], 'doctorId');
    empty[`GET /hospitals/${id}/staff-affiliations`] = (request) =>
      rosterPage(request, [], 'staffId');
  }
  return stubApi({ ...empty, ...routes });
}

/** No request may reach a platform-tier staffing route from this workspace. */
function expectNoPlatformRoute(requests: readonly StubbedRequest[]) {
  for (const path of paths(requests)) {
    expect(path).not.toMatch(/\/transfer$|\/admins|\/platform\//);
  }
}

describe('Hospital Admin staffing: the page', () => {
  it('explains a missing capability and makes no request', () => {
    can.permissions = [];
    const api = stubApi({});
    renderAt('/hospital-admin/staffing');

    expect(screen.getByText('Staffing is not available to your account')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Employ a doctor' })).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Affiliate a staff member' }),
    ).not.toBeInTheDocument();
    expect(api.requests).toEqual([]);
  });

  it('shows each part only for its own capability, and reads only that part’s roster', async () => {
    can.permissions = ['roles.manage'];
    const api = stubStaffing();
    renderAt('/hospital-admin/staffing');
    expect(screen.queryByRole('button', { name: 'Employ a doctor' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Affiliate a staff member' })).toBeInTheDocument();
    await waitFor(() => expect(rosterReads(api.requests, 'staff-affiliations')).toHaveLength(1));
    expect(rosterReads(api.requests, 'doctor-employments')).toEqual([]);
  });

  it('offers no platform-tier action', async () => {
    const api = stubStaffing();
    renderAt('/hospital-admin/staffing');
    expect(screen.getByText('Done by a platform administrator')).toBeInTheDocument();
    await waitFor(() => expect(api.requests.length).toBeGreaterThan(0));
    expectNoPlatformRoute(api.requests);
    expect(screen.queryByRole('button', { name: /transfer/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /administrator/i })).not.toBeInTheDocument();
  });

  it('refuses a malformed doctor id, and opens the record for a valid one', async () => {
    const api = stubStaffing();
    renderAt('/hospital-admin/staffing');

    const field = screen.getByLabelText('Doctor ID');
    await userEvent.type(field, 'not-an-id');
    await userEvent.click(screen.getByRole('button', { name: 'Open record' }));
    expect(screen.getByText(/Enter a valid ID/)).toBeInTheDocument();
    expect(screen.getByTestId('where')).toHaveTextContent('/hospital-admin/staffing');

    await userEvent.clear(field);
    await userEvent.type(field, ` ${DOCTOR_ID} `);
    await userEvent.click(screen.getByRole('button', { name: 'Open record' }));
    expect(screen.getByTestId('where')).toHaveTextContent(
      `/hospital-admin/staffing/doctors/${DOCTOR_ID}`,
    );
    // Only the rosters' and the record's own reads: the lookup itself sends nothing.
    expect(
      paths(api.requests).every(
        (p) =>
          p === `GET /doctors/${DOCTOR_ID}/employments` ||
          p === `GET /hospitals/${HOSPITAL_ID}/doctor-employments` ||
          p === `GET /hospitals/${HOSPITAL_ID}/staff-affiliations`,
      ),
    ).toBe(true);
    expect(writes(api.requests)).toEqual([]);
  });
});

describe('Hospital Admin staffing: employing a doctor', () => {
  it('checks the form first, then employs at the session hospital and opens the record', async () => {
    const api = stubStaffing({
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments`]: () => result(EMPLOYMENT_ID),
    });
    renderAt('/hospital-admin/staffing');

    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'too short');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));
    expect(within(dialog).getByText('Use at least 12 characters.')).toBeInTheDocument();
    expect(writes(api.requests)).toEqual([]);

    await userEvent.clear(within(dialog).getByLabelText('Reason'));
    await userEvent.type(within(dialog).getByLabelText('Reason'), `  ${REASON} `);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    await waitFor(() =>
      expect(screen.getByTestId('where')).toHaveTextContent(
        `/hospital-admin/staffing/doctors/${DOCTOR_ID}`,
      ),
    );
    expect(paths(posts(api.requests))).toEqual([
      `POST /hospitals/${HOSPITAL_ID}/doctor-employments`,
    ]);
    // No department chosen: none sent. The reason is trimmed.
    expect(posts(api.requests)[0]?.body).toEqual({ doctorId: DOCTOR_ID, reason: REASON });
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'success', title: 'Employment started' }),
    );
  });

  it('offers this hospital’s active departments and sends the one chosen', async () => {
    can.permissions = [...ALL, 'settings.manageSystem'];
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/departments`]: () =>
        envelope({
          items: [
            {
              id: DEPARTMENT_ID,
              hospitalId: HOSPITAL_ID,
              name: 'Cardiology',
              description: '',
              status: 'ACTIVE',
              catalogueDepartmentId: null,
              createdAt: '2026-10-01T08:00:00.000Z',
              updatedAt: '2026-10-01T08:00:00.000Z',
            },
          ],
          page: 1,
          pageSize: 100,
          totalItems: 1,
          totalPages: 1,
        }),
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments`]: () => result(EMPLOYMENT_ID),
    });
    renderAt('/hospital-admin/staffing');

    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Department' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Cardiology' }));
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    await waitFor(() => expect(api.requests.some((r) => r.method === 'POST')).toBe(true));
    const list = api.requests.find(
      (r) => r.method === 'GET' && r.path === `/hospitals/${HOSPITAL_ID}/departments`,
    );
    expect(list?.query.get('status')).toBe('ACTIVE');
    expect(api.requests.find((r) => r.method === 'POST')?.body).toEqual({
      doctorId: DOCTOR_ID,
      departmentId: DEPARTMENT_ID,
      reason: REASON,
    });
  });

  it('keeps the draft and explains a 409 (already employed), without a fake success', async () => {
    stubStaffing({
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments`]: () =>
        json({ code: 'conflict', message: 'use a transfer' }, 409),
    });
    renderAt('/hospital-admin/staffing');

    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    expect(await within(dialog).findByText('Nothing was saved')).toBeInTheDocument();
    expect(within(dialog).getByText(/conflicts with an existing record/)).toBeInTheDocument();
    expect(within(dialog).queryByText('use a transfer')).not.toBeInTheDocument();
    expect(within(dialog).getByLabelText('Doctor ID')).toHaveValue(DOCTOR_ID);
    expect(toast).not.toHaveBeenCalled();
    expect(screen.getByTestId('where')).toHaveTextContent('/hospital-admin/staffing');
  });

  it('marks the field a 422 names', async () => {
    stubStaffing({
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments`]: () =>
        json({ code: 'validation_failed', fieldErrors: { doctorId: ['Invalid uuid'] } }, 422),
    });
    renderAt('/hospital-admin/staffing');
    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    expect(
      await within(dialog).findByText(
        'The server did not accept this value. Check it and try again.',
      ),
    ).toBeInTheDocument();
  });

  it('employs at the hospital the session holds when the write is sent', async () => {
    const api = stubStaffing({
      [`POST /hospitals/${OTHER_ID}/doctor-employments`]: () => result(EMPLOYMENT_ID, OTHER_ID),
    });
    const { client, rerender } = renderAt('/hospital-admin/staffing');
    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);

    // The server now resolves this administrator to another hospital.
    scope.current = hospitalScope(OTHER_ID, 'Second Hospital');
    rerender(tree(client, '/hospital-admin/staffing'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    await waitFor(() => expect(posts(api.requests).length).toBe(1));
    expect(paths(posts(api.requests))).toEqual([`POST /hospitals/${OTHER_ID}/doctor-employments`]);
    expect(paths(writes(api.requests)).some((path) => path.includes(HOSPITAL_ID))).toBe(false);
  });

  it('refuses a write, with no request, once the session holds no hospital', async () => {
    const api = stubStaffing({});
    const { client, rerender } = renderAt('/hospital-admin/staffing');
    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);

    scope.current = { status: 'ready', scope: null };
    rerender(tree(client, '/hospital-admin/staffing'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    expect(
      await within(dialog).findByText(/not assigned to a hospital any more/),
    ).toBeInTheDocument();
    expect(writes(api.requests)).toEqual([]);
    expect(invalidateScope).toHaveBeenCalled();
  });

  it('re-reads the session scope on a 403', async () => {
    stubStaffing({
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments`]: () => json({ code: 'forbidden' }, 403),
    });
    renderAt('/hospital-admin/staffing');
    await userEvent.click(screen.getByRole('button', { name: 'Employ a doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    await userEvent.type(within(dialog).getByLabelText('Doctor ID'), DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    expect(await within(dialog).findByText(/not allowed to do this/)).toBeInTheDocument();
    expect(invalidateScope).toHaveBeenCalled();
  });
});

describe('Hospital Admin staffing: a doctor’s employment record', () => {
  it('reads the record and ends this hospital’s employment only after a confirmed reason', async () => {
    let stored = [employment()];
    const api = stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () => envelope(stored),
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments/${EMPLOYMENT_ID}/end`]: () => {
        stored = [employment({ endedAt: '2026-12-01T08:00:00.000Z', active: false })];
        return result(EMPLOYMENT_ID, HOSPITAL_ID, 3);
      },
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);

    expect(await screen.findByText('Al Noor Hospital')).toBeInTheDocument();
    expect(screen.getByText('Active')).toBeInTheDocument();
    // Already employed here: nothing to start.
    expect(screen.queryByRole('button', { name: 'Employ this doctor' })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'End employment' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.click(within(dialog).getByRole('button', { name: 'End employment' }));
    expect(within(dialog).getByText('Enter a value.')).toBeInTheDocument();
    expect(api.requests.some((r) => r.method === 'POST')).toBe(false);

    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Contract finished in November');
    await userEvent.click(within(dialog).getByRole('button', { name: 'End employment' }));

    await waitFor(() => expect(api.requests.some((r) => r.method === 'POST')).toBe(true));
    expect(api.requests.find((r) => r.method === 'POST')?.body).toEqual({
      reason: 'Contract finished in November',
    });
    expect(await screen.findByText('Ended', { selector: 'span' })).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith({
      variant: 'success',
      title: 'Employment ended',
      description: 'Sessions signed out: 3',
    });
    // Ended: the doctor can be employed here again.
    expect(screen.getByRole('button', { name: 'Employ this doctor' })).toBeInTheDocument();
    expectNoPlatformRoute(api.requests);
  });

  it('offers no end action on another hospital’s employment', async () => {
    stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () =>
        envelope([employment({ hospital: { id: OTHER_ID, name: 'Second Hospital' } })]),
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);
    expect(await screen.findByText('Second Hospital')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End employment' })).not.toBeInTheDocument();
  });

  it('shows a 404 end (another hospital’s, or gone) in place, without a fake success', async () => {
    stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () => envelope([employment()]),
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments/${EMPLOYMENT_ID}/end`]: () =>
        json({ code: 'not_found', message: 'Employment not found' }, 404),
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'End employment' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Contract finished in November');
    await userEvent.click(within(dialog).getByRole('button', { name: 'End employment' }));

    expect(await within(dialog).findByText('Nothing was ended')).toBeInTheDocument();
    expect(within(dialog).getByText(/does not exist in your hospital/)).toBeInTheDocument();
    expect(within(dialog).queryByText('Employment not found')).not.toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });

  it('shows a 409 end (already ended) in place', async () => {
    stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () => envelope([employment()]),
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments/${EMPLOYMENT_ID}/end`]: () =>
        json({ code: 'conflict' }, 409),
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);
    await userEvent.click(await screen.findByRole('button', { name: 'End employment' }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByLabelText('Reason'), 'Contract finished in November');
    await userEvent.click(within(dialog).getByRole('button', { name: 'End employment' }));
    expect(await within(dialog).findByText(/changed meanwhile/)).toBeInTheDocument();
  });

  it('answers a doctor this hospital never employed (404) like an unknown one, and offers to employ', async () => {
    const api = stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () =>
        json({ code: 'not_found', message: 'Doctor not found' }, 404),
      [`POST /hospitals/${HOSPITAL_ID}/doctor-employments`]: () => result(EMPLOYMENT_ID),
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);

    expect(await screen.findByText('No employment at your hospital')).toBeInTheDocument();
    expect(screen.queryByText('Doctor not found')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Employ this doctor' }));
    const dialog = await screen.findByRole('dialog', { name: 'Employ a doctor' });
    expect(within(dialog).getByLabelText('Doctor ID')).toHaveValue(DOCTOR_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Employ' }));

    await waitFor(() =>
      expect(paths(api.requests)).toContain(`POST /hospitals/${HOSPITAL_ID}/doctor-employments`),
    );
    // The record is re-read from the server, not patched locally.
    await waitFor(() =>
      expect(
        paths(api.requests).filter((p) => p === `GET /doctors/${DOCTOR_ID}/employments`).length,
      ).toBeGreaterThan(1),
    );
  });

  it('refuses a malformed id in the URL without a request', () => {
    const api = stubApi({});
    renderAt('/hospital-admin/staffing/doctors/not-a-uuid');
    expect(screen.getByText('No employment at your hospital')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Employ this doctor' })).not.toBeInTheDocument();
    expect(api.requests).toEqual([]);
  });

  it('shows a 403 as a refusal and re-reads the session scope', async () => {
    stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () => json({ code: 'forbidden' }, 403),
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);
    expect(await screen.findByText(/not allowed to do this/)).toBeInTheDocument();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
  });

  it('offers a retry when the server fails', async () => {
    let fail = true;
    stubApi({
      [`GET /doctors/${DOCTOR_ID}/employments`]: () =>
        fail ? json({ code: 'internal' }, 500) : envelope([employment()]),
    });
    renderAt(`/hospital-admin/staffing/doctors/${DOCTOR_ID}`);
    expect(
      await screen.findByText('The employment record could not be loaded'),
    ).toBeInTheDocument();
    fail = false;
    await userEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    expect(await screen.findByText('Al Noor Hospital')).toBeInTheDocument();
  });
});

describe('Hospital Admin staffing: staff affiliations', () => {
  it('affiliates at the session hospital, then ends the listed affiliation by its server id and re-reads', async () => {
    let stored: RosterRow[] = [];
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: (request) =>
        rosterPage(request, stored, 'staffId'),
      [`POST /hospitals/${HOSPITAL_ID}/staff-affiliations`]: () => {
        stored = [rosterRow()];
        return result(AFFILIATION_ID);
      },
      [`POST /hospitals/${HOSPITAL_ID}/staff-affiliations/${AFFILIATION_ID}/end`]: () => {
        stored = [rosterRow({ active: false, endedAt: '2026-12-01T08:00:00.000Z' })];
        return result(AFFILIATION_ID, HOSPITAL_ID, 1);
      },
    });
    renderAt('/hospital-admin/staffing');
    expect(
      await screen.findByText('No staff member is affiliated with this hospital.'),
    ).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Affiliate a staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Affiliate a staff member' });
    await userEvent.type(within(dialog).getByLabelText('Staff member ID'), STAFF_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Affiliate' }));

    // The row comes from the server's re-read, not from the write's answer.
    const end = await screen.findByRole('button', { name: 'End affiliation: Sara Haddad' });
    expect(posts(api.requests)[0]?.body).toEqual({ staffId: STAFF_ID, reason: REASON });
    expect(rosterReads(api.requests, 'staff-affiliations').length).toBeGreaterThanOrEqual(2);

    await userEvent.click(end);
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.type(within(confirm).getByLabelText('Reason'), 'Left the hospital in December');
    await userEvent.click(within(confirm).getByRole('button', { name: 'End affiliation' }));

    await waitFor(() =>
      expect(paths(api.requests)).toContain(
        `POST /hospitals/${HOSPITAL_ID}/staff-affiliations/${AFFILIATION_ID}/end`,
      ),
    );
    // Re-read: no longer active, so gone from the active list.
    expect(
      await screen.findByText('No staff member is affiliated with this hospital.'),
    ).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ variant: 'success', title: 'Affiliation ended' }),
    );

    // Among all affiliations it is shown ended, with nothing left to end.
    const roster = screen.getByRole('region', { name: 'Staff affiliations at this hospital' });
    await userEvent.click(within(roster).getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'All' }));
    const row = (await within(roster).findByText(/Sara Haddad/)).closest('tr');
    expect(row).not.toBeNull();
    expect(within(row as HTMLElement).getByText('Ended')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'End affiliation: Sara Haddad' }),
    ).not.toBeInTheDocument();
    expectNoPlatformRoute(api.requests);
  });

  it('keeps the affiliation listed and explains a failed end, without a fake success', async () => {
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: (request) =>
        rosterPage(request, [rosterRow()], 'staffId'),
      [`POST /hospitals/${HOSPITAL_ID}/staff-affiliations/${AFFILIATION_ID}/end`]: () =>
        json({ code: 'conflict' }, 409),
    });
    renderAt('/hospital-admin/staffing');
    await userEvent.click(
      await screen.findByRole('button', { name: 'End affiliation: Sara Haddad' }),
    );
    const confirm = await screen.findByRole('alertdialog');
    await userEvent.type(within(confirm).getByLabelText('Reason'), 'Left the hospital in December');
    await userEvent.click(within(confirm).getByRole('button', { name: 'End affiliation' }));

    await waitFor(() => expect(writes(api.requests)).toHaveLength(1));
    expect(await within(confirm).findByText('Nothing was ended')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    expect(
      screen.getByRole('button', { name: 'End affiliation: Sara Haddad' }),
    ).toBeInTheDocument();
  });

  it('explains a 404 (unknown staff member) and records nothing', async () => {
    const api = stubStaffing({
      [`POST /hospitals/${HOSPITAL_ID}/staff-affiliations`]: () => json({ code: 'not_found' }, 404),
    });
    renderAt('/hospital-admin/staffing');
    await userEvent.click(screen.getByRole('button', { name: 'Affiliate a staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Affiliate a staff member' });
    await userEvent.type(within(dialog).getByLabelText('Staff member ID'), STAFF_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Affiliate' }));

    expect(await within(dialog).findByText('Nothing was saved')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
    expect(paths(writes(api.requests))).toEqual([`POST /hospitals/${HOSPITAL_ID}/staff-affiliations`]);
  });

  it('does not trust an answer for another hospital', async () => {
    stubStaffing({
      [`POST /hospitals/${HOSPITAL_ID}/staff-affiliations`]: () => result(AFFILIATION_ID, OTHER_ID),
    });
    renderAt('/hospital-admin/staffing');
    await userEvent.click(screen.getByRole('button', { name: 'Affiliate a staff member' }));
    const dialog = await screen.findByRole('dialog', { name: 'Affiliate a staff member' });
    await userEvent.type(within(dialog).getByLabelText('Staff member ID'), STAFF_ID);
    await userEvent.type(within(dialog).getByLabelText('Reason'), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Affiliate' }));

    expect(await within(dialog).findByText('Nothing was saved')).toBeInTheDocument();
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('Hospital Admin staffing: the rosters (#200)', () => {
  const EMPLOYED = rosterRow({
    id: EMPLOYMENT_ID,
    subjectId: DOCTOR_ID,
    displayName: 'Dr. Omar Khalil',
    role: 'doctor',
    department: { id: DEPARTMENT_ID, name: 'Cardiology' },
  });

  it('reads both rosters for the session hospital, with the documented query, and shows what the server listed', async () => {
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/doctor-employments`]: (request) =>
        rosterPage(request, [EMPLOYED], 'doctorId'),
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: (request) =>
        rosterPage(request, [rosterRow(), rosterRow({ id: 'a2', subjectId: 's2', displayName: 'Lina Aziz', role: 'courier' })], 'staffId'),
    });
    renderAt('/hospital-admin/staffing');

    const doctors = screen.getByRole('region', { name: 'Doctor employments at this hospital' });
    expect(await within(doctors).findByText(/Dr\. Omar Khalil/)).toBeInTheDocument();
    expect(within(doctors).getByText(/Cardiology/)).toBeInTheDocument();
    expect(
      within(doctors).getByRole('link', { name: 'Open record: Dr. Omar Khalil' }),
    ).toHaveAttribute('href', `/hospital-admin/staffing/doctors/${DOCTOR_ID}`);

    const staff = screen.getByRole('region', { name: 'Staff affiliations at this hospital' });
    expect(await within(staff).findByText(/Sara Haddad/)).toBeInTheDocument();
    expect(within(staff).getByText('Nurse')).toBeInTheDocument();
    expect(within(staff).getAllByText('No department').length).toBeGreaterThan(0);
    // A role this client does not know is shown as the server sent it.
    expect(within(staff).getByText('courier')).toBeInTheDocument();

    for (const kind of ['doctor-employments', 'staff-affiliations']) {
      const [read] = rosterReads(api.requests, kind);
      expect(read?.path).toBe(`/hospitals/${HOSPITAL_ID}/${kind}`);
      expect(read?.query.get('page')).toBe('1');
      expect(read?.query.get('pageSize')).toBe(String(ROSTER_PAGE_SIZE));
      expect(read?.query.get('status')).toBe('active');
      expect(read?.query.has('q')).toBe(false);
    }
    expect(writes(api.requests)).toEqual([]);
    expectNoPlatformRoute(api.requests);
  });

  it('sends the search and the status to the server and starts again at page 1', async () => {
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/doctor-employments`]: (request) =>
        rosterPage(request, [EMPLOYED], 'doctorId', 45),
    });
    renderAt('/hospital-admin/staffing');
    const doctors = screen.getByRole('region', { name: 'Doctor employments at this hospital' });
    await within(doctors).findByText(/Dr\. Omar Khalil/);

    await userEvent.click(within(doctors).getByRole('button', { name: 'Next page' }));
    await waitFor(() =>
      expect(rosterReads(api.requests, 'doctor-employments').at(-1)?.query.get('page')).toBe('2'),
    );

    await userEvent.type(within(doctors).getByRole('searchbox', { name: 'Search doctors by name' }), '  Omar ');
    await waitFor(() =>
      expect(rosterReads(api.requests, 'doctor-employments').at(-1)?.query.get('q')).toBe('Omar'),
    );
    // Every read for the new search asks for page 1: none for the old page.
    const searched = rosterReads(api.requests, 'doctor-employments').filter(
      (read) => read.query.get('q') === 'Omar',
    );
    expect(searched.map((read) => read.query.get('page'))).toEqual(['1']);

    await userEvent.click(within(doctors).getByRole('combobox', { name: 'Status' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Ended' }));
    await waitFor(() =>
      expect(rosterReads(api.requests, 'doctor-employments').at(-1)?.query.get('status')).toBe(
        'ended',
      ),
    );
    expect(await within(doctors).findByText('Nothing matches this search or filter.')).toBeInTheDocument();
  });

  it('shows a 403 as a refusal and re-reads the session scope', async () => {
    stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: () => json({ code: 'forbidden' }, 403),
    });
    renderAt('/hospital-admin/staffing');
    const staff = screen.getByRole('region', { name: 'Staff affiliations at this hospital' });
    expect(await within(staff).findByText('Staff affiliations could not be loaded')).toBeInTheDocument();
    expect(within(staff).queryByRole('button', { name: /retry/i })).not.toBeInTheDocument();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
  });

  it('offers a retry when the server fails, and reads again', async () => {
    let fail = true;
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/doctor-employments`]: (request) =>
        fail ? json({ code: 'internal' }, 500) : rosterPage(request, [EMPLOYED], 'doctorId'),
    });
    renderAt('/hospital-admin/staffing');
    const doctors = screen.getByRole('region', { name: 'Doctor employments at this hospital' });
    const retry = await within(doctors).findByRole('button', { name: /retry/i });
    fail = false;
    await userEvent.click(retry);
    expect(await within(doctors).findByText(/Dr\. Omar Khalil/)).toBeInTheDocument();
    expect(rosterReads(api.requests, 'doctor-employments')).toHaveLength(2);
  });

  it('refuses a malformed roster instead of showing a guess', async () => {
    stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/doctor-employments`]: () =>
        envelope({ items: [{ id: EMPLOYMENT_ID }], page: 1, pageSize: 20, totalItems: 1, totalPages: 1 }),
    });
    renderAt('/hospital-admin/staffing');
    const doctors = screen.getByRole('region', { name: 'Doctor employments at this hospital' });
    expect(await within(doctors).findByText('Doctor employments could not be loaded')).toBeInTheDocument();
    expect(within(doctors).queryByRole('link')).not.toBeInTheDocument();
  });

  it('reads the hospital the session holds now, and never shows the previous hospital’s staff', async () => {
    let releaseOther: () => void = () => undefined;
    const other = new Promise<void>((resolve) => {
      releaseOther = resolve;
    });
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: (request) =>
        rosterPage(request, [rosterRow()], 'staffId'),
    });
    // The second hospital's answer is held, so the switch is seen mid-load.
    const { fetchMock } = api;
    const plain = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((input, init) =>
      String(input).includes(`/hospitals/${OTHER_ID}/staff-affiliations`)
        ? other.then(() => plain(input, init))
        : plain(input, init),
    );
    const { client, rerender } = renderAt('/hospital-admin/staffing');
    const staff = screen.getByRole('region', { name: 'Staff affiliations at this hospital' });
    expect(await within(staff).findByText(/Sara Haddad/)).toBeInTheDocument();

    scope.current = hospitalScope(OTHER_ID, 'Second Hospital');
    rerender(tree(client, '/hospital-admin/staffing'));
    // Asked for, and still unanswered.
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([input]) =>
          String(input).includes(`/hospitals/${OTHER_ID}/staff-affiliations`),
        ),
      ).toBe(true),
    );
    // Queried from the document: the region may be a new element by now.
    expect(screen.queryByText(/Sara Haddad/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End affiliation: Sara Haddad' })).not.toBeInTheDocument();
    releaseOther();
    expect(
      await screen.findByText('No staff member is affiliated with this hospital.'),
    ).toBeInTheDocument();
  });

  it('shows no roster, and no stale rows, once the session holds no hospital', async () => {
    stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: (request) =>
        rosterPage(request, [rosterRow()], 'staffId'),
    });
    const { client, rerender } = renderAt('/hospital-admin/staffing');
    expect(await screen.findByText(/Sara Haddad/)).toBeInTheDocument();
    scope.current = { status: 'ready', scope: null };
    rerender(tree(client, '/hospital-admin/staffing'));
    await waitFor(() => expect(screen.queryByText(/Sara Haddad/)).not.toBeInTheDocument());
    expect(screen.queryByText('No staff member is affiliated with this hospital.')).not.toBeInTheDocument();
  });

  it('sends no q for a blank search', async () => {
    const api = stubStaffing();
    renderAt('/hospital-admin/staffing');
    const staff = screen.getByRole('region', { name: 'Staff affiliations at this hospital' });
    await userEvent.type(within(staff).getByRole('searchbox', { name: 'Search staff by name' }), '   ');
    await new Promise((resolve) => setTimeout(resolve, 450));
    expect(rosterReads(api.requests, 'staff-affiliations').every((r) => !r.query.has('q'))).toBe(true);
  });

  it('steps back to the last page when the page in view empties', async () => {
    let total = 45;
    const api = stubStaffing({
      [`GET /hospitals/${HOSPITAL_ID}/staff-affiliations`]: (request) =>
        rosterPage(request, [rosterRow()], 'staffId', total),
    });
    const { client } = renderAt('/hospital-admin/staffing');
    const staff = screen.getByRole('region', { name: 'Staff affiliations at this hospital' });
    await within(staff).findByText(/Sara Haddad/);
    await userEvent.click(within(staff).getByRole('button', { name: 'Next page' }));
    await userEvent.click(within(staff).getByRole('button', { name: 'Next page' }));
    await waitFor(() =>
      expect(rosterReads(api.requests, 'staff-affiliations').at(-1)?.query.get('page')).toBe('3'),
    );
    total = 21; // two pages now
    await client.invalidateQueries();
    await waitFor(() =>
      expect(rosterReads(api.requests, 'staff-affiliations').at(-1)?.query.get('page')).toBe('2'),
    );
  });
});
