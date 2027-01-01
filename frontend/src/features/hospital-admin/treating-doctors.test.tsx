import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import type { AdminScopeState } from '@/hooks/useAdminScope';
import { LocaleProvider, loadCatalogue, LOCALE_CODES } from '@/i18n';
import { setPreference } from '@/services/preferences';
import { envelope, json, stubApi, type StubbedRequest } from '@/test/api-stub';

import { useStaffingMutations } from './api/staffing-queries';
import { TreatingDoctorsPanel } from './components/TreatingDoctorsPanel';

/**
 * Who treats a patient, and the Hospital Admin's decisions about it (ADR-065),
 * against the API stubbed at `fetch`: what is shown is what the server
 * answered, every change says why, and a refusal leaves everything as it was.
 */

const HOSPITAL_ID = '11111111-1111-4111-8111-111111111111';
const REASON = 'Covers for the primary doctor';
const PATH = '/patients/PT-1001/treating-doctors';
const ROSTER = `/hospitals/${HOSPITAL_ID}/doctor-employments`;

const { scope, permissions, toast, invalidateScope } = vi.hoisted(() => ({
  permissions: { denied: [] as string[] },
  scope: { current: null as unknown as AdminScopeState },
  toast: vi.fn(),
  invalidateScope: vi.fn(),
}));

vi.mock('@/hooks/useAdminScope', () => ({
  useAdminScope: () => scope.current,
  useInvalidateAdminScope: () => invalidateScope,
}));
vi.mock('@/app/providers', () => ({
  useCan: () => (permission: string) => !permissions.denied.includes(permission),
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

const atHospital: AdminScopeState = {
  status: 'ready',
  scope: { type: 'hospital', hospital: { id: HOSPITAL_ID, name: 'Al Noor Hospital' } },
};
scope.current = atHospital;

afterEach(() => {
  scope.current = atHospital;
  permissions.denied = [];
  toast.mockReset();
  invalidateScope.mockReset();
  vi.unstubAllGlobals();
});

const doctorId = (n: number) => `${String(n).repeat(8)}-2222-4222-8222-222222222222`;
const treating = (n: number, name: string, over: Record<string, unknown> = {}) => ({
  id: `${String(n).repeat(8)}-3333-4333-8333-333333333333`,
  doctorId: doctorId(n),
  fullName: name,
  specialty: 'Cardiology',
  role: 'consulting',
  assignedAt: '2026-12-20T08:00:00.000Z',
  availability: 'available',
  ...over,
});
const employed = (n: number, name: string) => ({
  id: `${String(n).repeat(8)}-4444-4444-8444-444444444444`,
  doctorId: doctorId(n),
  displayName: name,
  role: 'doctor',
  department: null,
  startedAt: '2026-10-01T08:00:00.000Z',
  endedAt: null,
  active: true,
});
const roster = (items: readonly unknown[]) =>
  envelope({ items, page: 1, pageSize: 20, totalItems: items.length, totalPages: 1 });

const PRIMARY = treating(1, 'Dr Lina Haddad', { role: 'primary' });
const SECOND = treating(2, 'Dr Samir Aziz');

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
function renderPanel(client = newClient()) {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TreatingDoctorsPanel patientId="PT-1001" subject={<p>A**** H*****</p>} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const writes = (requests: readonly StubbedRequest[]) =>
  requests.filter((request) => request.method !== 'GET');

async function openAssign() {
  await userEvent.click(await screen.findByRole('button', { name: 'Assign a doctor' }));
  return screen.findByRole('dialog', { name: 'Assign a treating doctor' });
}
async function choose(dialog: HTMLElement, name: string) {
  await userEvent.click(within(dialog).getByRole('combobox', { name: /Doctor/ }));
  await userEvent.click(await screen.findByRole('option', { name }));
}
/** The connection is lost: nobody knows whether the server did it. */
const noAnswer = () => {
  throw new TypeError('Failed to fetch');
};
const submit = (dialog: HTMLElement) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Assign doctor' }));

describe('the treating doctors of a patient', () => {
  it('are shown as the server has them, with the primary doctor not to be ended here', async () => {
    const api = stubApi({
      [`GET ${PATH}`]: () =>
        envelope([PRIMARY, treating(2, 'Dr Samir Aziz', { availability: 'on_vacation' })]),
    });
    renderPanel();
    const [first, second] = await screen.findAllByRole('listitem');
    expect(first).toHaveTextContent('Dr Lina Haddad');
    expect(first).toHaveTextContent('Primary doctor');
    expect(within(first!).queryByRole('button')).toBeNull();
    expect(second).toHaveTextContent('On vacation');
    expect(
      within(second!).getByRole('button', { name: /End the assignment of .*Dr Samir Aziz/ }),
    ).toBeInTheDocument();
    expect(screen.queryByText('No treating doctor is available')).toBeNull();
    // The server takes the hospital from the session.
    expect(api.requests.map(({ path, query }) => [path, query.toString()])).toEqual([[PATH, '']]);
  });

  it.each([
    ['there is none', []],
    ['the only one is away', [treating(1, 'Dr Lina Haddad', { availability: 'on_vacation' })]],
    ['the only one cannot treat', [treating(1, 'Dr Lina Haddad', { availability: 'unavailable' })]],
  ])('say so when %s', async (_, rows) => {
    stubApi({ [`GET ${PATH}`]: () => envelope(rows) });
    renderPanel();
    expect(await screen.findByText('No treating doctor is available')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Assign a doctor' })).toBeEnabled();
  });

  it('are not asked for without a hospital, and a failed read can be repeated', async () => {
    scope.current = { status: 'ready', scope: null };
    const idle = stubApi({});
    const { unmount } = renderPanel();
    await screen.findByRole('heading', { name: 'Treating doctors' });
    expect(idle.requests).toEqual([]);
    expect(screen.queryByRole('button')).toBeNull();
    unmount();

    scope.current = atHospital;
    let fails = true;
    stubApi({
      [`GET ${PATH}`]: () => (fails ? json({ code: 'internal_error' }, 500) : envelope([PRIMARY])),
    });
    renderPanel();
    await screen.findByText('The treating doctors could not be loaded');
    expect(screen.queryByRole('button', { name: 'Assign a doctor' })).toBeNull();
    fails = false;
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText(/Dr Lina Haddad/)).toBeInTheDocument();
  });

  it('do not accept an answer that is not what they know', async () => {
    stubApi({ [`GET ${PATH}`]: () => envelope([{ ...PRIMARY, availability: 'asleep' }]) });
    renderPanel();
    expect(await screen.findByText('The treating doctors could not be loaded')).toBeInTheDocument();
  });
});

it('are only shown, with a word about why, to somebody who may not see the staff', async () => {
  permissions.denied = ['doctors.manage'];
  stubApi({ [`GET ${PATH}`]: () => envelope([PRIMARY]) });
  renderPanel();
  await screen.findByText(/Dr Lina Haddad/);
  expect(screen.getByText(/needs the permission to manage doctors/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Assign a doctor' })).toBeNull();
});

it('are read again when somebody starts or stops working at the hospital', async () => {
  const client = newClient();
  const employment = '99999999-4444-4444-8444-444444444444';
  let rows = [PRIMARY, SECOND];
  stubApi({
    [`GET ${PATH}`]: () => envelope(rows),
    [`POST ${ROSTER}/${employment}/end`]: () => {
      rows = [PRIMARY];
      return envelope({ id: employment, hospitalId: HOSPITAL_ID, sessionsRevoked: 1 });
    },
  });
  renderPanel(client);
  await screen.findByText(/Dr Samir Aziz/);
  const { result } = renderHook(() => useStaffingMutations(), {
    wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
  });
  result.current.endEmployment.mutate({ employmentId: employment, input: { reason: REASON } });
  await waitFor(() => expect(screen.queryByText(/Dr Samir Aziz/)).toBeNull());
});

describe('assigning a doctor', () => {
  it('names the patient, and sends nothing when Enter is pressed in the search', async () => {
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () => roster([employed(2, 'Dr Samir Aziz')]),
    });
    renderPanel();
    const dialog = await openAssign();
    expect(dialog).toHaveTextContent('A**** H*****');
    await choose(dialog, 'Dr Samir Aziz');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    await userEvent.type(within(dialog).getByRole('searchbox'), 'samir{Enter}');
    await waitFor(() => expect(api.requests.some(({ query }) => query.get('q') === 'samir')).toBe(true));
    expect(writes(api.requests)).toEqual([]);
  });

  it('is sent once, and the dialog stays until the answer is there', async () => {
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () => roster([employed(2, 'Dr Samir Aziz')]),
    });
    let answer: (response: Response) => void = () => undefined;
    const sent = () => api.fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST');
    renderPanel();
    const dialog = await openAssign();
    await choose(dialog, 'Dr Samir Aziz');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    const form = dialog.querySelector('form')!;
    api.fetchMock.mockImplementationOnce(() => new Promise<Response>((resolve) => (answer = resolve)));
    fireEvent.submit(form);
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled());
    fireEvent.submit(form);
    fireEvent(dialog, new Event('cancel', { cancelable: true }));
    expect(screen.getByRole('dialog', { name: 'Assign a treating doctor' })).toBeInTheDocument();
    expect(sent()).toHaveLength(1);
    answer(json(envelope(SECOND), 201));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(sent()).toHaveLength(1);
  });

  it('does not call it refused when no answer came: it may have been made', async () => {
    stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () => roster([employed(2, 'Dr Samir Aziz')]),
      [`POST ${PATH}`]: noAnswer,
    });
    renderPanel();
    const dialog = await openAssign();
    await choose(dialog, 'Dr Samir Aziz');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    await submit(dialog);
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(/The outcome is not known/);
    expect(alert).not.toHaveTextContent('The doctor was not assigned');
  });

  it('says when the doctors could not be read, and reads them again', async () => {
    let fails = true;
    stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () =>
        fails ? json({ code: 'internal_error' }, 500) : roster([employed(2, 'Dr Samir Aziz')]),
    });
    renderPanel();
    const dialog = await openAssign();
    const retry = await within(dialog).findByRole('button', { name: 'Try again' });
    fails = false;
    await userEvent.click(retry);
    await waitFor(() => expect(within(dialog).queryByRole('alert')).toBeNull());
    await choose(dialog, 'Dr Samir Aziz');
  });

  it('tells two doctors of one name apart, and says when there are more than it shows', async () => {
    const department = (name: string) => ({ id: '77777777-4444-4444-8444-444444444444', name });
    stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () =>
        envelope({
          items: [
            { ...employed(2, 'Dr Samir Aziz'), department: department('Cardiology') },
            { ...employed(3, 'Dr Samir Aziz'), department: department('Oncology') },
          ],
          page: 1, pageSize: 2, totalItems: 5, totalPages: 3,
        }),
    });
    renderPanel();
    const dialog = await openAssign();
    expect(await within(dialog).findByText(/More doctors work here than are listed/)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Doctor/ }));
    expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual([
      'Dr Samir Aziz · Cardiology',
      'Dr Samir Aziz · Oncology',
    ]);
  });

  it('offers the hospital’s doctors who do not treat the patient, and sends the choice with its reason', async () => {
    let rows = [PRIMARY];
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope(rows),
      [`GET ${ROSTER}`]: () => roster([employed(1, 'Dr Lina Haddad'), employed(2, 'Dr Samir Aziz')]),
      [`POST ${PATH}`]: () => {
        rows = [PRIMARY, SECOND];
        return json(envelope(SECOND), 201);
      },
    });
    renderPanel();
    const dialog = await openAssign();
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Doctor/ }));
    expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual([
      'Dr Samir Aziz',
    ]);
    await userEvent.click(screen.getByRole('option', { name: 'Dr Samir Aziz' }));
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), `  ${REASON} `);
    await submit(dialog);

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Doctor assigned' }),
    );
    expect(writes(api.requests).map(({ path, body }) => [path, body])).toEqual([
      [PATH, { doctorId: doctorId(2), reason: REASON }],
    ]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText(/Dr Samir Aziz/)).toBeInTheDocument();
    expect(api.unmatched).toEqual([]);
  });

  it('asks who and why before it sends anything', async () => {
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () => roster([employed(2, 'Dr Samir Aziz')]),
    });
    renderPanel();
    const dialog = await openAssign();
    await submit(dialog);
    expect(within(dialog).getAllByText('Enter a value.')).toHaveLength(2);
    await choose(dialog, 'Dr Samir Aziz');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), 'short');
    await submit(dialog);
    expect(within(dialog).getByText('Use at least 12 characters.')).toBeInTheDocument();
    expect(writes(api.requests)).toEqual([]);
  });

  it('searches on the server and keeps the choice', async () => {
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: ({ query }) =>
        roster(query.get('q') === 'omar' ? [employed(3, 'Dr Omar Nasser')] : [employed(2, 'Dr Samir Aziz')]),
    });
    renderPanel();
    const dialog = await openAssign();
    await choose(dialog, 'Dr Samir Aziz');
    await userEvent.type(within(dialog).getByRole('searchbox'), 'omar');
    await waitFor(() =>
      expect(api.requests.some(({ query }) => query.get('q') === 'omar')).toBe(true),
    );
    for (const { query } of api.requests.filter(({ path }) => path === ROSTER)) {
      expect(query.get('status')).toBe('active');
    }
    await userEvent.click(within(dialog).getByRole('combobox', { name: /Doctor/ }));
    await waitFor(() =>
      expect(screen.getAllByRole('option').map(({ textContent }) => textContent)).toEqual([
        'Dr Samir Aziz',
        'Dr Omar Nasser',
      ]),
    );
  });

  it.each([
    [422, 'doctor_not_eligible', /cannot treat patients at your hospital today/],
    [409, 'already_assigned', /treats the patient already/],
    [404, 'not_found', /./],
  ])('keeps the draft and says what to do when the server answers %s %s', async (status, code, text) => {
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY]),
      [`GET ${ROSTER}`]: () => roster([employed(2, 'Dr Samir Aziz')]),
      [`POST ${PATH}`]: () => json({ code, message: 'English from the server' }, status),
    });
    renderPanel();
    const dialog = await openAssign();
    await choose(dialog, 'Dr Samir Aziz');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    await submit(dialog);

    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent('The doctor was not assigned');
    expect(alert).toHaveTextContent(text);
    expect(alert).not.toHaveTextContent('English from the server');
    expect(within(dialog).getByRole('textbox', { name: /Reason/ })).toHaveValue(REASON);
    expect(within(dialog).getByRole('combobox', { name: /Doctor/ })).toHaveTextContent('Dr Samir Aziz');
    expect(toast).not.toHaveBeenCalled();
    // Somebody else may have been first: what is shown is read again.
    await waitFor(() =>
      expect(api.requests.filter(({ method, path }) => method === 'GET' && path === PATH)).toHaveLength(2),
    );
  });
});

describe('ending an assignment', () => {
  it('says what it does, asks why, and shows the list as it is afterwards', async () => {
    let rows = [PRIMARY, SECOND];
    const api = stubApi({
      [`GET ${PATH}`]: () => envelope(rows),
      [`POST ${PATH}/${SECOND.id}/end`]: () => {
        rows = [PRIMARY];
        return envelope({ id: SECOND.id, endedAt: '2026-12-31T10:00:00.000Z' });
      },
    });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /End the assignment of/ }));
    const dialog = await screen.findByRole('alertdialog', { name: /End this doctor’s assignment/ });
    expect(dialog).toHaveTextContent(/still open the chart/);
    // Whose, and for whom.
    expect(dialog).toHaveTextContent('Dr Samir Aziz');
    expect(dialog).toHaveTextContent('A**** H*****');
    await userEvent.click(within(dialog).getByRole('button', { name: 'End assignment' }));
    expect(writes(api.requests)).toEqual([]);
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'End assignment' }));

    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith({ variant: 'success', title: 'Assignment ended' }),
    );
    expect(writes(api.requests).map(({ path, body }) => [path, body])).toEqual([
      [`${PATH}/${SECOND.id}/end`, { reason: REASON }],
    ]);
    await waitFor(() => expect(screen.queryByText(/Dr Samir Aziz/, { selector: 'li *' })).toBeNull());
    expect(api.unmatched).toEqual([]);
  });

  it('does not call it refused when no answer came', async () => {
    stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY, SECOND]),
      [`POST ${PATH}/${SECOND.id}/end`]: noAnswer,
    });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /End the assignment of/ }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'End assignment' }));
    expect(await within(dialog).findByText(/The outcome is not known/)).toBeInTheDocument();
    expect(within(dialog).queryByText('The assignment was not ended')).toBeNull();
  });

  it('re-reads the scope when the server withdrew it', async () => {
    stubApi({
      [`GET ${PATH}`]: () => envelope([PRIMARY, SECOND]),
      [`POST ${PATH}/${SECOND.id}/end`]: () => json({ code: 'hospital_scope_required' }, 403),
    });
    renderPanel();
    await userEvent.click(await screen.findByRole('button', { name: /End the assignment of/ }));
    const dialog = await screen.findByRole('alertdialog');
    await userEvent.type(within(dialog).getByRole('textbox', { name: /Reason/ }), REASON);
    await userEvent.click(within(dialog).getByRole('button', { name: 'End assignment' }));
    expect(await within(dialog).findByText('The assignment was not ended')).toBeInTheDocument();
    expect(invalidateScope).toHaveBeenCalled();
  });
});

it('has its texts in every language', async () => {
  for (const locale of LOCALE_CODES) {
    await loadCatalogue(locale);
    setPreference('locale', locale);
    stubApi({ [`GET ${PATH}`]: () => envelope([PRIMARY]) });
    const { unmount } = render(
      <LocaleProvider>
        <QueryClientProvider client={new QueryClient()}>
          <TreatingDoctorsPanel patientId="PT-1001" />
        </QueryClientProvider>
      </LocaleProvider>,
    );
    await screen.findByText(/Dr Lina Haddad/);
    const heading = screen.getByRole('heading', { level: 2 }).textContent;
    if (locale === 'en') expect(heading).toBe('Treating doctors');
    else expect(heading).not.toBe('Treating doctors');
    unmount();
  }
  setPreference('locale', 'en');
});
