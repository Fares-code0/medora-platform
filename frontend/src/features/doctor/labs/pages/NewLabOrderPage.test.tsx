import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadCatalogue, setFormatLocale } from '@/i18n';
import { envelope, json, pageOf, stubApi, type StubbedRequest } from '@/test/api-stub';

import { NewLabOrderPage } from './NewLabOrderPage';

/**
 * Ordering a lab in a live build: the form over the HTTP adapter, with only
 * the network stubbed. A second order is a second blood draw, so every case
 * here is about how many orders one intent can become.
 */

vi.mock('../service', async () => {
  const { httpLabService } = await import('../http/http-lab-service');
  return { labService: httpLabService };
});

const toasts: { variant?: string; title: string }[] = [];

/** The signed-in doctor's department; not one of the form's built-in five. */
let department = 'Nephrology';

vi.mock('@/app/providers', () => ({
  useDoctorProfile: () => ({ profile: { fullName: 'Dr. Amelia Chen', department } }),
  useToast: () => ({
    toast: (entry: { variant?: string; title: string }) => {
      toasts.push(entry);
    },
  }),
}));

vi.mock('@/features/doctor/patients/api/usePatientsQuery', () => {
  const data = [
    { id: 'PT-1004', mrn: '4472-90', name: 'Omar Farouk' },
    { id: 'PT-1005', mrn: '5510-12', name: 'Mona Adel' },
  ];
  return { usePatientsQuery: () => ({ data, isPending: false }) };
});

beforeEach(() => {
  toasts.length = 0;
  department = 'Nephrology';
});

afterEach(() => {
  vi.unstubAllGlobals();
  setFormatLocale('en');
});

const CBC = '58410-2';
const LIPID = '57698-3';
const NAMES: Readonly<Record<string, string>> = { [CBC]: 'Blood Count', [LIPID]: 'Lipid Panel' };

function placed(request: StubbedRequest) {
  const { testCode } = request.body as { testCode: string };
  return json(
    envelope({
      id: `LAB-${testCode}`,
      patient: {
        id: 'PT-1004',
        name: 'Omar Farouk',
        mrn: '4472-90',
        age: 60,
        gender: 'male',
        bloodType: 'AB_POSITIVE',
        phone: '',
      },
      testName: NAMES[testCode],
      testCode,
      category: 'Hematology',
      department: 'Cardiology',
      orderedBy: 'Dr. Amelia Chen',
      clinicalIndication: 'Fatigue',
      status: 'ordered',
      priority: 'routine',
      requestedDate: '2026-10-01T08:00:00.000Z',
      collectedDate: null,
      completedDate: null,
      hasCriticalResult: false,
      review: null,
      createdAt: '2026-10-01T08:00:00.000Z',
      updatedAt: '2026-10-01T08:00:00.000Z',
      specimen: null,
      results: [],
      interpretation: null,
      attachments: [],
      timeline: [],
    }),
    201,
  );
}

const lost = () => new Response('Bad gateway', { status: 502 });
const conflict = (code: string) => json({ code, message: 'Conflict', detail: `Server: ${code}` }, 409);

/** The API, answering each `POST /lab-orders` with `answer(testCode, attempt at that test)`. */
function api(answer: (request: StubbedRequest, testCode: string, attempt: number) => Response) {
  const attempts = new Map<string, number>();
  const { requests } = stubApi({
    'GET /lab-tests/catalogue': () =>
      pageOf(
        [CBC, LIPID].map((code) => ({
          code,
          name: NAMES[code],
          category: 'Hematology',
          specimenType: 'Whole blood',
          container: 'EDTA',
          analytes: [],
          active: true,
        })),
      ),
    'POST /lab-orders': (request) => {
      const { testCode } = request.body as { testCode: string };
      const attempt = (attempts.get(testCode) ?? 0) + 1;
      attempts.set(testCode, attempt);
      return answer(request, testCode, attempt);
    },
  });
  /** `[test, key]` of every order sent, in order. */
  return () =>
    requests
      .filter((request) => request.method === 'POST')
      .map((request) => [
        (request.body as { testCode: string }).testCode,
        request.headers['Idempotency-Key'],
      ]);
}

async function choosePatient(user: ReturnType<typeof userEvent.setup>, name: RegExp) {
  await user.click(screen.getByLabelText('Patient'));
  await user.click(await screen.findByRole('option', { name }));
}

/** Opens the form and fills it in, up to the press of "Place order". */
async function openForm(
  user: ReturnType<typeof userEvent.setup>,
  tests: readonly string[],
  { preset = true } = {},
) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/doctor/labs/new${preset ? '?patient=PT-1004' : ''}`]}>
        <Routes>
          <Route path="/doctor/labs/new" element={<NewLabOrderPage />} />
          <Route path="*" element={<p>The worklist</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  if (!preset) {
    await choosePatient(user, /Omar Farouk/);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
  }
  for (const code of tests) {
    await user.click(await screen.findByRole('checkbox', { name: `${NAMES[code] ?? ''} (${code})` }));
  }
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.type(screen.getByLabelText(/Clinical indication/), 'Fatigue');
  return view;
}

/** Two presses in one tick, before React can render the first one's pending state. */
function pressTwice() {
  const button = screen.getByRole('button', { name: 'Place order' });
  act(() => {
    button.click();
    button.click();
  });
}

const ready = () =>
  waitFor(() => expect(screen.getByRole('button', { name: 'Place order' })).toBeEnabled());

describe('the department an order is filed under', () => {
  function sentBodies() {
    const bodies: Record<string, unknown>[] = [];
    api((request) => {
      bodies.push(request.body as Record<string, unknown>);
      return placed(request);
    });
    return bodies;
  }

  it('is the doctor’s own by default, and the list offers it', async () => {
    const bodies = sentBodies();
    const user = userEvent.setup();
    await openForm(user, [CBC]);

    const select = screen.getByRole('combobox', { name: 'Ordering department' });
    expect(select).toHaveTextContent('Nephrology');
    await user.click(select);
    expect(screen.getByRole('option', { name: 'Nephrology' })).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: 'Nephrology' }));
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    expect(bodies).toEqual([expect.objectContaining({ department: 'Nephrology' })]);
  });

  it('is left to the server when the profile names none, rather than guessed', async () => {
    department = '';
    const bodies = sentBodies();
    await openForm(userEvent.setup(), [CBC]);

    expect(screen.getByRole('combobox', { name: 'Ordering department' })).toHaveTextContent(
      'Choose a department',
    );
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toHaveProperty('department');
  });

  it('does not change under a retry when the profile answers in between', async () => {
    department = '';
    const bodies: unknown[] = [];
    const orders = api((request, _, attempt) => {
      bodies.push(request.body);
      return attempt === 1 ? lost() : placed(request);
    });
    await openForm(userEvent.setup(), [CBC]);
    pressTwice();
    expect(await screen.findByRole('alert')).toHaveTextContent(/not be placed twice/);
    department = 'Nephrology';
    await ready();
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
    expect(orders()[1]).toEqual(orders()[0]);
  });

  it('is the one the doctor chose', async () => {
    const bodies = sentBodies();
    const user = userEvent.setup();
    await openForm(user, [CBC]);
    await user.click(screen.getByRole('combobox', { name: 'Ordering department' }));
    await user.click(screen.getByRole('option', { name: 'Cardiology' }));
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    expect(bodies).toEqual([expect.objectContaining({ department: 'Cardiology' })]);
  });
});

describe('ordering a lab', () => {
  it('places one order for two presses, under a key', async () => {
    const orders = api(placed);
    await openForm(userEvent.setup(), [CBC]);
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    expect(orders()).toEqual([[CBC, expect.stringMatching(/^[\x21-\x7E]{1,128}$/)]]);
    expect(toasts.map((entry) => entry.title)).toEqual(['Order placed']);
  });

  it('retries a lost answer under the same key', async () => {
    const orders = api((request, _, attempt) => (attempt === 1 ? lost() : placed(request)));
    await openForm(userEvent.setup(), [CBC]);
    pressTwice();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The outcome is not known');
    expect(alert).toHaveTextContent(/without changing it.*not be placed twice/);
    await ready();
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    const [first, second, ...more] = orders();
    expect(more).toEqual([]);
    expect(first?.[1]).toBeTruthy();
    expect(second).toEqual(first);
  });

  it('retries a partly placed batch under every test’s own key', async () => {
    const orders = api((request, code, attempt) =>
      code === LIPID && attempt === 1 ? lost() : placed(request),
    );
    await openForm(userEvent.setup(), [CBC, LIPID]);
    pressTwice();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Only part of this order is confirmed');
    expect(alert).toHaveTextContent('Placed: Blood Count.');
    expect(alert).toHaveTextContent('Not confirmed: Lipid Panel.');
    await ready();
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    const sent = orders();
    expect(sent.map(([code]) => code)).toEqual([CBC, LIPID, CBC, LIPID]);
    // The test already placed is replayed by the server, not ordered again.
    expect(sent.slice(2)).toEqual(sent.slice(0, 2));
    expect(new Set(sent.map(([, key]) => key)).size).toBe(2);
    expect(toasts.map((entry) => entry.title)).toEqual(['2 orders placed']);
  });

  it('does not say an order was not placed when an earlier attempt may have placed it', async () => {
    api((_, __, attempt) =>
      attempt === 1 ? lost() : json({ code: 'rate_limited', retryAfterSeconds: 30 }, 429),
    );
    await openForm(userEvent.setup(), [CBC]);
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    pressTwice();

    expect(await screen.findByText(/Too many attempts/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('The outcome is not known');
  });

  it('keeps calling a test unconfirmed when its retry is refused in a partly placed batch', async () => {
    const orders = api((request, code, attempt) => {
      if (code !== LIPID) return placed(request);
      return attempt === 1 ? lost() : json({ code: 'rate_limited', retryAfterSeconds: 30 }, 429);
    });
    await openForm(userEvent.setup(), [CBC, LIPID]);
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    pressTwice();

    await waitFor(() => expect(orders()).toHaveLength(4));
    await ready();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Placed: Blood Count.');
    expect(alert).toHaveTextContent('Not confirmed: Lipid Panel.');
    expect(alert).not.toHaveTextContent(/Not placed|Nothing was changed/);
  });

  it('still names what was placed when the retry is refused at its first test', async () => {
    const orders = api((request, code, attempt) => {
      if (attempt > 1) return json({ code: 'rate_limited', retryAfterSeconds: 30 }, 429);
      return code === LIPID ? lost() : placed(request);
    });
    const user = userEvent.setup();
    await openForm(user, [CBC, LIPID]);
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    pressTwice();

    await screen.findByText(/Too many attempts/);
    await ready();
    await user.type(screen.getByLabelText(/Clinical indication/), ' and pallor');
    const alert = screen.getByRole('alert');
    expect(orders()).toHaveLength(3);
    expect(alert).toHaveTextContent('Placed: Blood Count.');
    expect(alert).toHaveTextContent('Not confirmed: Lipid Panel.');
    expect(alert).toHaveTextContent('Before the order was changed, for Omar Farouk:');
    expect(alert).toHaveTextContent(/new one: remove any test named here for the same patient/);
  });

  it('gives the reason when the retry of an unconfirmed test is refused', async () => {
    api((request, code, attempt) => {
      if (code !== LIPID) return placed(request);
      return attempt === 1 ? lost() : conflict('test_withdrawn');
    });
    await openForm(userEvent.setup(), [CBC, LIPID]);
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    pressTwice();

    expect(await screen.findByText(/Server: test_withdrawn/)).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Placed: Blood Count.');
    expect(alert).toHaveTextContent('Not confirmed: Lipid Panel.');
    expect(alert).toHaveTextContent('The latest attempt at Lipid Panel was refused.');
  });

  it('does not hold an order pressed while offline and send it later', async () => {
    const orders = api(() => {
      throw new TypeError('Failed to fetch');
    });
    const view = await openForm(userEvent.setup(), [CBC]);
    onlineManager.setOnline(false);
    try {
      pressTwice();
      expect(await screen.findByRole('alert')).toHaveTextContent('The outcome is not known');
      expect(orders()).toHaveLength(1);
      view.unmount();
      await act(async () => {
        onlineManager.setOnline(true);
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(orders()).toHaveLength(1);
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it('keeps saying what was placed while the order is edited', async () => {
    api((request, code) => (code === LIPID ? lost() : placed(request)));
    const user = userEvent.setup();
    await openForm(user, [CBC, LIPID]);
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    await user.type(screen.getByLabelText(/Clinical indication/), ' and pallor');

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Placed: Blood Count.');
    expect(alert).toHaveTextContent('Not confirmed: Lipid Panel.');
    expect(alert).toHaveTextContent('Before the order was changed, for Omar Farouk:');
    expect(alert).toHaveTextContent(/new one: remove any test named here for the same patient/);
  });

  const refused = () => json({ code: 'rate_limited', retryAfterSeconds: 30 }, 429);

  /** Blood Count placed and Lipid Panel refused for one patient, then the other patient chosen. */
  async function changePatientAfterPartOfAnOrder(then: () => Response) {
    const orders = api((request, code, attempt) =>
      code === CBC && attempt === 1 ? placed(request) : attempt === 1 ? refused() : then(),
    );
    const user = userEvent.setup();
    await openForm(user, [CBC, LIPID], { preset: false });
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await user.click(screen.getByRole('button', { name: 'Back' }));
    await choosePatient(user, /Mona Adel/);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'An earlier version of this order may have been placedBefore the order was changed, for Omar Farouk: Placed: Blood Count. The changed order',
    );
    pressTwice();
    await waitFor(() => expect(orders()).toHaveLength(3));
    await ready();
    return screen.getByRole('alert');
  }

  it('does not give one patient’s placed test for the next patient’s refused one', async () => {
    const alert = await changePatientAfterPartOfAnOrder(refused);
    expect(alert).toHaveTextContent(
      /^The order was not placedToo many attempts.*Before the order was changed, for Omar Farouk: Placed: Blood Count\./,
    );
  });

  it('says that the next patient’s order is not known when its answer is lost', async () => {
    const alert = await changePatientAfterPartOfAnOrder(lost);
    expect(alert).toHaveTextContent(
      /^The outcome is not known.*Before the order was changed, for Omar Farouk: Placed: Blood Count\./,
    );
  });

  it('does not promise that an edited order repeats nothing', async () => {
    const orders = api((request, code, attempt) =>
      code === CBC && attempt === 1 ? placed(request) : refused(),
    );
    const user = userEvent.setup();
    await openForm(user, [CBC, LIPID]);
    pressTwice();
    expect(await screen.findByRole('alert')).toHaveTextContent(/will not repeat a test/);
    await ready();
    await user.type(screen.getByLabelText(/Clinical indication/), ' and pallor');
    expect(screen.getByRole('alert')).not.toHaveTextContent(/will not repeat/);
    pressTwice();
    await waitFor(() => expect(orders()).toHaveLength(3));
    await ready();

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('The order was not placed');
    expect(alert).toHaveTextContent('for Omar Farouk: Placed: Blood Count.');
    expect(alert).not.toHaveTextContent(/will not repeat/);
  });

  it('drops the notice of a plain refusal once the order is edited', async () => {
    api(() => json({ code: 'rate_limited', retryAfterSeconds: 30 }, 429));
    const user = userEvent.setup();
    await openForm(user, [CBC]);
    pressTwice();
    expect(await screen.findByRole('alert')).toHaveTextContent('The order was not placed');
    await ready();
    await user.type(screen.getByLabelText(/Clinical indication/), ' and pallor');

    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes a new key once the order is edited', async () => {
    const orders = api((request, _, attempt) => (attempt === 1 ? lost() : placed(request)));
    const user = userEvent.setup();
    await openForm(user, [CBC]);
    pressTwice();
    await screen.findByRole('alert');
    await ready();
    await user.type(screen.getByLabelText(/Clinical indication/), ' and pallor');
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    const keys = orders().map(([, key]) => key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('orders again when the same order is made in a newly opened form', async () => {
    const orders = api(placed);
    for (let visit = 0; visit < 2; visit += 1) {
      const view = await openForm(userEvent.setup(), [CBC]);
      pressTwice();
      expect(await screen.findByText('The worklist')).toBeInTheDocument();
      view.unmount();
    }
    const keys = orders().map(([, key]) => key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBeTruthy();
    expect(keys[1]).not.toBe(keys[0]);
  });

  it('counts a test the server already applied as placed, and goes on to the rest', async () => {
    const orders = api((request, code) =>
      code === CBC ? conflict('idempotency_request_committed') : placed(request),
    );
    await openForm(userEvent.setup(), [CBC, LIPID]);
    pressTwice();

    expect(await screen.findByText('The worklist')).toBeInTheDocument();
    expect(orders().map(([code]) => code)).toEqual([CBC, LIPID]);
    expect(toasts.map((entry) => entry.title)).toEqual(['2 orders placed']);
  });

  it('says to wait while the earlier attempt is still being processed', async () => {
    api(() => conflict('idempotency_request_in_progress'));
    await openForm(userEvent.setup(), [CBC]);
    pressTwice();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This order is still being processed');
    expect(alert).toHaveTextContent(/Wait a moment/);
    expect(alert).not.toHaveTextContent(/not placed|Server:/);
  });

  it('does not call the API’s own 500 a refusal: the order may have committed first', async () => {
    api(() => json({ code: 'internal_error', ref: 'a1b2' }, 500));
    await openForm(userEvent.setup(), [CBC]);
    pressTwice();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The outcome is not known');
    expect(alert).not.toHaveTextContent(/Nothing was changed/);
  });

  it('words a partly placed batch in Arabic', async () => {
    await loadCatalogue('ar');
    api((request, code) => (code === LIPID ? lost() : placed(request)));
    await openForm(userEvent.setup(), [CBC, LIPID]);
    setFormatLocale('ar');
    pressTwice();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('لم يتأكد سوى جزء من هذا الطلب');
    expect(alert).not.toHaveTextContent(/Placed|Not confirmed|without changing/);
  });
});
