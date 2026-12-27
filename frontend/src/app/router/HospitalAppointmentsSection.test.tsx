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
 * end over the network stub: candidates are the server's own list for the
 * appointment, never the platform roster (`GET /doctors`) it would be refused.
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
  // `doctors.manage` is not needed: the list is `appointments.reassign`'s own.
  held.permissions = ['appointments.reassign'];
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

function candidate(
  doctorId: string,
  displayName: string,
  overrides: Record<string, unknown> = {},
) {
  return { doctorId, displayName, department: null, availability: 'active', ...overrides };
}

const profile = (id: string, timezone = 'Asia/Riyadh') => ({
  id,
  publicId: 'hsp_a',
  name: 'Al Noor',
  legalName: null,
  status: 'ACTIVE',
  timezone,
  phone: null,
  email: null,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-01T08:00:00.000Z',
});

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

const candidatesPath = (id: string) => `/admin/appointments/${id}/reassignment-candidates`;

/** Khalil holds APT-1. */
function hospitalApi(overrides: Record<string, Parameters<typeof stubApi>[0][string]> = {}) {
  return stubApi({
    'GET /admin/appointments': () =>
      pageOf([
        rowView('APT-1', DOC.khalil, 'Dr. Omar Khalil', 'Cardiology'),
        rowView('APT-2', DOC.ibrahim, 'Dr. Salma Ibrahim', 'Cardiology'),
        rowView('APT-3', DOC.hassan, 'Dr. Amira Hassan', 'Endocrinology'),
      ]),
    'GET /admin/appointments/summary': () => envelope(SUMMARY),
    [`GET /hospitals/${HOSPITAL_A}`]: () => envelope(profile(HOSPITAL_A)),
    [`GET /hospitals/${HOSPITAL_B}`]: () => envelope(profile(HOSPITAL_B)),
    [`GET ${candidatesPath('APT-1')}`]: () =>
      pageOf([
        candidate(DOC.ibrahim, 'Dr. Salma Ibrahim', { availability: 'vacation' }),
        candidate(DOC.said, 'Dr. Hana Said', { department: { id: 'd', name: 'Outpatients' } }),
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
  await user.click(await within(dialog).findByRole('radio', { name }));
  await user.type(
    within(dialog).getByLabelText('Why is this being moved?'),
    'On emergency cover until Thursday.',
  );
  await user.click(within(dialog).getByRole('button', { name: 'Reassign and notify' }));
}

describe('HospitalAppointmentsSection', () => {
  it('offers the server’s list for that appointment, with vacation labelled and selectable', async () => {
    const api = hospitalApi();
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);

    const onVacation = await within(dialog).findByRole('radio', { name: /Dr. Salma Ibrahim/ });
    expect(
      within(dialog).getByText('On vacation · Availability is checked when you confirm'),
    ).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Department: Outpatients · Availability is checked when you confirm',
      ),
    ).toBeInTheDocument();
    await user.click(onVacation);
    expect(within(dialog).getByRole('button', { name: 'Reassign and notify' })).toBeEnabled();

    const reads = api.requests.filter((request) => request.path === candidatesPath('APT-1'));
    expect(reads).toHaveLength(1);
    expect(reads[0]?.query.get('pageSize')).toBe('100');
    expect(api.requests.some((request) => /doctor-employments|^\/doctors/.test(request.path))).toBe(
      false,
    );
  });

  it('shows the book in the hospital’s time zone', async () => {
    hospitalApi({
      'GET /admin/appointments': () =>
        pageOf([
          {
            ...rowView('APT-1', DOC.khalil, 'Dr. Omar Khalil', 'Cardiology'),
            startsAt: new Date(new Date().setUTCHours(6, 5, 0, 0)).toISOString(),
          },
        ]),
      [`GET /hospitals/${HOSPITAL_A}`]: () => envelope(profile(HOSPITAL_A, 'Asia/Kolkata')),
    });
    renderPage();
    // 06:05 UTC; no other zone this suite runs in is at +05:30.
    expect(await screen.findByText(/11:35/, undefined, LOAD)).toBeInTheDocument();
    expect(screen.getByText(/in the hospital’s time zone \(.*Asia\/Kolkata/)).toBeInTheDocument();
  });

  it('keeps the book on screen while a failed hospital profile is read again', async () => {
    let reads = 0;
    let answer: () => void = () => undefined;
    const second = new Promise<void>((resolve) => {
      answer = resolve;
    });
    hospitalApi({
      [`GET /hospitals/${HOSPITAL_A}`]: () => json({ code: 'internal', ref: 'E' }, 500),
    });
    const stubbed = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
      if (String(input).endsWith(`/hospitals/${HOSPITAL_A}`)) {
        reads += 1;
        if (reads === 2) await second;
      }
      return stubbed(input, init);
    });
    const client = newClient();
    render(tree(client));
    await screen.findByRole('button', { name: 'Actions for APT-1' }, LOAD);

    const reread = client.invalidateQueries();
    await waitFor(() => expect(reads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByRole('button', { name: 'Actions for APT-1' })).toBeInTheDocument();
    answer();
    await reread;
    expect(screen.getByRole('button', { name: 'Actions for APT-1' })).toBeInTheDocument();
  });

  it('still shows the book, in this device’s zone, when the hospital profile fails', async () => {
    hospitalApi({
      [`GET /hospitals/${HOSPITAL_A}`]: () => json({ code: 'internal', ref: 'E' }, 500),
    });
    renderPage();
    expect(
      await screen.findByText(/shown in this device’s time zone/, undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actions for APT-1' })).toBeInTheDocument();
  });

  it('sends the candidate’s doctor id, and no hospital', async () => {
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

  it('reads every page of the list, and offers a name search', async () => {
    const many = Array.from({ length: 9 }, (_, index) =>
      candidate(`bbbbbbbb-0000-4000-8000-00000000000${String(index)}`, `Dr. Extra ${String(index)}`),
    );
    const api = hospitalApi({
      [`GET ${candidatesPath('APT-1')}`]: (request) => {
        const page = Number(request.query.get('page'));
        return envelope({
          items: page === 1 ? many : [candidate(DOC.said, 'Dr. Hana Said')],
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
    expect(await within(dialog).findAllByRole('radio')).toHaveLength(10);
    await user.type(within(dialog).getByRole('searchbox', { name: 'Find a doctor' }), 'said');
    expect(within(dialog).getAllByRole('radio')).toHaveLength(1);
    expect(
      api.requests.filter((request) => request.path === candidatesPath('APT-1')),
    ).toHaveLength(2);
  });

  it('says plainly when no doctor qualifies', async () => {
    hospitalApi({ [`GET ${candidatesPath('APT-1')}`]: () => pageOf([]) });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);
    expect(await within(dialog).findByText('No one to move this to')).toBeInTheDocument();
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Reassign and notify' })).toBeDisabled();
  });

  it.each([
    [
      'a closed appointment',
      409,
      { code: 'invalid_status_transition', detail: 'Appointment is cancelled' },
      'This appointment is already closed',
    ],
    ['a missing appointment', 404, { code: 'not_found' }, 'The doctor list could not be loaded'],
  ])('explains %s without a Retry, and re-reads the book', async (_name, status, body, title) => {
    const api = hospitalApi({ [`GET ${candidatesPath('APT-1')}`]: () => json(body, status) });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);
    expect(await within(dialog).findByText(title)).toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(
        api.requests.filter((request) => request.path === '/admin/appointments'),
      ).toHaveLength(2),
    );
  });

  it('rechecks the scope when the list is refused, and keeps the book', async () => {
    hospitalApi({ [`GET ${candidatesPath('APT-1')}`]: () => json({ code: 'forbidden' }, 403) });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);
    expect(
      await within(dialog).findByText('The doctor list could not be loaded'),
    ).toBeInTheDocument();
    await waitFor(() => expect(invalidateScope).toHaveBeenCalled());
    expect(screen.getByText('APT-1')).toBeInTheDocument();
  });

  it('offers a Retry when the list fails, and recovers', async () => {
    let calls = 0;
    hospitalApi({
      [`GET ${candidatesPath('APT-1')}`]: () => {
        calls += 1;
        return calls === 1
          ? json({ code: 'internal', ref: 'E' }, 500)
          : pageOf([candidate(DOC.said, 'Dr. Hana Said')]);
      },
    });
    const user = userEvent.setup();
    renderPage();
    const dialog = await openReassign(user);
    await user.click(await within(dialog).findByRole('button', { name: 'Retry' }));
    expect(
      await within(dialog).findByRole('radio', { name: /Dr. Hana Said/ }),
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
      [`GET ${candidatesPath('APT-9')}`]: () =>
        pageOf([candidate(DOC.ibrahim, 'Dr. Salma Ibrahim')]),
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
    expect(await within(dialog).findAllByRole('radio')).toHaveLength(1);
    expect(within(dialog).getByRole('radio', { name: /Dr. Salma Ibrahim/ })).toBeInTheDocument();
    expect(api.requests.some((request) => request.path === candidatesPath('APT-9'))).toBe(true);
  });

  it('requests nothing while the session holds no hospital', () => {
    scope.current = { status: 'ready', scope: null };
    const api = hospitalApi();
    renderPage();
    expect(api.requests).toHaveLength(0);
  });
});
