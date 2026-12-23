import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { PhiAccessProvider } from '@/features/admin/phi';
import type { AdminScopeState } from '@/hooks/useAdminScope';
import { envelope, json, pageOf, stubApi } from '@/test/api-stub';
import type { Permission } from '@/types/auth';

import { HospitalAppointmentsSection } from './HospitalAppointmentsSection';

/**
 * The Hospital Admin's appointment book with reassignment (#120, #309), end to
 * end over the network stub: candidates are this hospital's active employments,
 * never the platform roster (`GET /doctors`) a Hospital Admin is refused.
 */

const HOSPITAL_A = '11111111-1111-4111-8111-111111111111';
const HOSPITAL_B = '22222222-2222-4222-8222-222222222222';
const DOC = {
  khalil: 'aaaaaaaa-0000-4000-8000-000000000001',
  ibrahim: 'aaaaaaaa-0000-4000-8000-000000000002',
  hassan: 'aaaaaaaa-0000-4000-8000-000000000003',
  said: 'aaaaaaaa-0000-4000-8000-000000000004',
};

const { scope, held, invalidateScope } = vi.hoisted(() => ({
  scope: { current: null as unknown as AdminScopeState },
  held: { permissions: [] as string[] },
  invalidateScope: vi.fn(),
}));

vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => scope.current,
  useInvalidateAdminScope: () => invalidateScope,
}));
vi.mock('@/app/providers', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Hana Admin', email: 'h@medora.health' } }),
  useCan: () => (permission: Permission) => held.permissions.includes(permission),
  useToast: () => ({ toast: () => undefined }),
}));
vi.mock('@/features/admin/appointments/api/service', async () => {
  const { httpOversightService } =
    await import('@/features/admin/appointments/http/http-oversight-service');
  return { oversightService: httpOversightService };
});

const hospitalScope = (id: string): AdminScopeState => ({
  status: 'ready',
  scope: { type: 'hospital', hospital: { id, name: 'Al Noor' } },
});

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
  scope.current = hospitalScope(HOSPITAL_A);
  held.permissions = ['appointments.reassign', 'doctors.manage'];
  invalidateScope.mockReset();
});
afterEach(() => vi.unstubAllGlobals());

const LOAD = { timeout: 5_000 };
const HOUR = 3_600_000;

function rowView(id: string, doctorId: string, doctorName: string, specialty: string) {
  return {
    id,
    reference: id,
    startsAt: new Date(Date.now() + 24 * HOUR).toISOString(),
    durationMin: 30,
    visitType: 'Consultation',
    department: null,
    specialty,
    doctorId,
    doctorName,
    patientId: 'PT-1003',
    status: 'confirmed',
    stateSince: new Date(Date.now() - 2 * HOUR).toISOString(),
    ageInStateHours: 2,
    rescheduleCount: 0,
    lastNudgedAt: null,
    flags: [],
  };
}

function employment(doctorId: string, displayName: string, department: string | null = null) {
  return {
    id: `emp-${doctorId}`,
    doctorId,
    displayName,
    role: 'doctor',
    department: department === null ? null : { id: 'dep-1', name: department },
    startedAt: '2026-10-01T08:00:00.000Z',
    endedAt: null,
    active: true,
  };
}

const SUMMARY = {
  today: 0,
  pending: 0,
  upcoming: 0,
  completedThisWeek: 0,
  pendingOverDay: 0,
  cancellationRate7d: 0,
  noShowRate7d: 0,
  window7dTotal: 0,
};

const employmentsPath = (hospitalId: string) => `/hospitals/${hospitalId}/doctor-employments`;

/** The book names Khalil and Ibrahim (cardiology) and Hassan (endocrinology); Said has no row. */
function hospitalApi(overrides: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  return stubApi({
    'GET /admin/appointments': () =>
      pageOf([
        rowView('APT-1', DOC.khalil, 'Dr. Omar Khalil', 'Cardiology'),
        rowView('APT-2', DOC.ibrahim, 'Dr. Salma Ibrahim', 'Cardiology'),
        rowView('APT-3', DOC.hassan, 'Dr. Amira Hassan', 'Endocrinology'),
      ]),
    'GET /admin/appointments/summary': () => envelope(SUMMARY),
    [`GET ${employmentsPath(HOSPITAL_A)}`]: () =>
      pageOf([
        employment(DOC.said, 'Dr. Hana Said', 'Outpatients'),
        employment(DOC.khalil, 'Dr. Omar Khalil'),
        employment(DOC.ibrahim, 'Dr. Salma Ibrahim'),
        employment(DOC.hassan, 'Dr. Amira Hassan'),
      ]),
    ...overrides,
  });
}

function tree(client: QueryClient) {
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PhiAccessProvider>
          <HospitalAppointmentsSection />
        </PhiAccessProvider>
      </MemoryRouter>
    </QueryClientProvider>
  );
}
const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
const renderPage = () => render(tree(newClient()));

async function openReassign(user: ReturnType<typeof userEvent.setup>, reference = 'APT-1') {
  await user.click(
    await screen.findByRole('button', { name: `Actions for ${reference}` }, LOAD),
  );
  await user.click(await screen.findByRole('menuitem', { name: 'Reassign' }));
  return screen.findByRole('dialog', undefined, LOAD);
}

async function submitTo(
  user: ReturnType<typeof userEvent.setup>,
  dialog: HTMLElement,
  name: RegExp,
) {
  await user.click(within(dialog).getByRole('radio', { name }));
  await user.type(
    within(dialog).getByLabelText('Why is this being moved?'),
    'On emergency cover until Thursday.',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Reassign and notify' }));
}

describe('HospitalAppointmentsSection', () => {
  it('offers this hospital’s doctors: known matches first, unknown specialties labelled', async () => {
    const api = hospitalApi();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);

    const names = within(dialog)
      .getAllByRole('radio')
      .map((radio) => (radio as HTMLInputElement).value);
    // Khalil holds it; Hassan is a known mismatch.
    expect(names).toEqual([DOC.ibrahim, DOC.said]);
    expect(within(dialog).getByText(/^Cardiology · capacity checked/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Department: Outpatients · Specialty and availability are checked when you confirm',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getByText(/does not include specialties/)).toBeInTheDocument();

    const roster = api.requests.filter((request) => request.path === employmentsPath(HOSPITAL_A));
    expect(roster).toHaveLength(1);
    expect(roster[0]?.query.get('status')).toBe('active');
    expect(api.requests.some((request) => request.path === '/doctors')).toBe(false);
  });

  it('sends the employment’s doctor id, and no hospital', async () => {
    const api = hospitalApi({
      'POST /admin/appointments/APT-1/reassign': () =>
        envelope(rowView('APT-1', DOC.said, 'Dr. Hana Said', 'Cardiology')),
    });
    const user = userEvent.setup();
    renderPage();
    await submitTo(user, await openReassign(user), /Dr. Hana Said/);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(api.requests.find((request) => request.method === 'POST')?.body).toEqual({
      doctorId: DOC.said,
      reason: 'On emergency cover until Thursday.',
    });
  });

  it.each([
    [
      'specialty_mismatch',
      422,
      { fieldErrors: { doctorId: ['The receiving doctor is in a different specialty'] } },
      /different specialty from this appointment\. Choose another doctor/,
    ],
    [
      'cross_hospital_reassignment',
      422,
      { fieldErrors: { doctorId: ['The receiving doctor does not practise here'] } },
      /cannot receive appointments at this hospital/,
    ],
    [
      'slot_conflict',
      409,
      { detail: 'The receiving doctor is already booked at that time' },
      /not available at this time\. The receiving doctor is already booked at that time\./,
    ],
  ] as const)('keeps the dialog and the reason on %s', async (code, status, body, words) => {
    hospitalApi({
      'POST /admin/appointments/APT-1/reassign': () =>
        json({ code, message: 'Refused', ...body }, status),
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);
    await submitTo(user, dialog, /Dr. Hana Said/);

    expect(await within(dialog).findByText(words)).toBeInTheDocument();
    expect(within(dialog).getByText('Nothing was changed')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Why is this being moved?')).toHaveValue(
      'On emergency cover until Thursday.',
    );
    expect(within(dialog).getByRole('radio', { name: /Dr. Salma Ibrahim/ })).toBeEnabled();
  });

  it('reads every page of the employment list, and offers a name search', async () => {
    const many = Array.from({ length: 9 }, (_, index) =>
      employment(`bbbbbbbb-0000-4000-8000-00000000000${String(index)}`, `Dr. Extra ${String(index)}`),
    );
    const api = hospitalApi({
      [`GET ${employmentsPath(HOSPITAL_A)}`]: (request) => {
        const page = Number(request.query.get('page'));
        return envelope({
          items: page === 1 ? many : [employment(DOC.said, 'Dr. Hana Said')],
          page,
          pageSize: 100,
          totalItems: 10,
          totalPages: 2,
        });
      },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);
    expect(within(dialog).getAllByRole('radio')).toHaveLength(10);
    await user.type(within(dialog).getByRole('searchbox', { name: 'Find a doctor' }), 'said');
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1);
    expect(
      api.requests.filter((request) => request.path === employmentsPath(HOSPITAL_A)),
    ).toHaveLength(2);
  });

  it('says why nobody can take it, claiming a specialty only when it is known', async () => {
    hospitalApi({
      [`GET ${employmentsPath(HOSPITAL_A)}`]: () =>
        pageOf([employment(DOC.khalil, 'Dr. Omar Khalil')]),
    });
    const user = userEvent.setup();
    const first = renderPage();
    let dialog = await openReassign(user);
    expect(within(dialog).getByText(/No other doctor is actively employed/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/specialty/)).not.toBeInTheDocument();
    first.unmount();

    hospitalApi({
      [`GET ${employmentsPath(HOSPITAL_A)}`]: () =>
        pageOf([
          employment(DOC.khalil, 'Dr. Omar Khalil'),
          employment(DOC.hassan, 'Dr. Amira Hassan'),
        ]),
    });
    renderPage();
    dialog = await openReassign(user);
    expect(
      within(dialog).getByText(/Every other doctor at this hospital is in a different specialty/),
    ).toBeInTheDocument();
  });

  it('withholds reassign without doctors.manage, and requests no roster', async () => {
    held.permissions = ['appointments.reassign'];
    const api = hospitalApi();
    const user = userEvent.setup();
    renderPage();

    await user.click(await screen.findByRole('button', { name: 'Actions for APT-1' }, LOAD));
    expect(screen.queryByRole('menuitem', { name: 'Reassign' })).not.toBeInTheDocument();
    expect(screen.getByText('Reassignment is not available here')).toBeInTheDocument();
    expect(api.requests.some((request) => /doctor/.test(request.path))).toBe(false);
  });

  it('keeps the book when the roster is refused, and rechecks the scope', async () => {
    hospitalApi({
      [`GET ${employmentsPath(HOSPITAL_A)}`]: () => json({ code: 'forbidden' }, 403),
    });
    renderPage();
    expect(
      await screen.findByText('Reassignment is not available here', undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for APT-1' })).toBeInTheDocument();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
  });

  it('keeps the book when the roster fails, and offers reassign after a retry', async () => {
    let calls = 0;
    hospitalApi({
      [`GET ${employmentsPath(HOSPITAL_A)}`]: () => {
        calls += 1;
        return calls === 1
          ? json({ code: 'internal', ref: 'E' }, 500)
          : pageOf([employment(DOC.said, 'Dr. Hana Said')]);
      },
    });
    const user = userEvent.setup();
    renderPage();
    expect(
      await screen.findByText('The doctor list could not be loaded', undefined, LOAD),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.queryByText('The doctor list could not be loaded')).not.toBeInTheDocument(),
    );
    expect(
      within(await openReassign(user)).getByRole('radio', { name: /Dr. Hana Said/ }),
    ).toBeInTheDocument();
  });

  it('never shows one hospital’s book or doctors after the scope moves to another', async () => {
    let current = 'A';
    const api = hospitalApi({
      'GET /admin/appointments': () =>
        pageOf([
          current === 'A'
            ? rowView('APT-1', DOC.khalil, 'Dr. Omar Khalil', 'Cardiology')
            : rowView('APT-9', DOC.hassan, 'Dr. Amira Hassan', 'Endocrinology'),
        ]),
      [`GET ${employmentsPath(HOSPITAL_B)}`]: () =>
        pageOf([employment(DOC.ibrahim, 'Dr. Salma Ibrahim')]),
    });
    const user = userEvent.setup();
    const client = newClient();
    const view = render(tree(client));
    await openReassign(user);

    current = 'B';
    scope.current = hospitalScope(HOSPITAL_B);
    view.rerender(tree(client));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByText('APT-1')).not.toBeInTheDocument();

    const dialog = await openReassign(user, 'APT-9');
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1);
    expect(within(dialog).getByRole('radio', { name: /Dr. Salma Ibrahim/ })).toBeInTheDocument();
    expect(api.requests.some((request) => request.path === employmentsPath(HOSPITAL_B))).toBe(true);
  });

  it('requests nothing while the session holds no hospital', () => {
    scope.current = { status: 'ready', scope: null };
    const api = hospitalApi();
    renderPage();
    expect(api.requests).toHaveLength(0);
  });
});
