import { renderWithProviders } from '@/test/render';
import { isApiError } from '@/types/api';

import { AppointmentCard } from './components/AppointmentCard';
import { httpAppointmentService } from './http-appointment-service';

/**
 * Hospital presentation against the real contract (issues #41, #48).
 *
 * Nothing here is a hand-built `Appointment`: every card is rendered from
 * what the REAL http adapter returns after the REAL zod schemas have parsed
 * a wire payload, so a schema that drops `hospital`, or an adapter that lets
 * the page's platform zone win over the hospital's, fails here and not on a
 * patient's phone.
 */

const INSTANT = '2026-10-01T09:00:00.000Z';

const KIRITIMATI = {
  id: 'hos-east',
  name: 'East Pacific Hospital',
  timezone: 'Pacific/Kiritimati',
}; // UTC+14
const PAGO_PAGO = { id: 'hos-west', name: 'West Pacific Hospital', timezone: 'Pacific/Pago_Pago' }; // UTC-11

function wireAppointment(id: string, hospital: unknown) {
  return {
    id,
    startsAt: INSTANT,
    durationMin: 30,
    status: 'confirmed',
    priority: 'normal',
    reason: 'Check-up',
    isNewPatient: false,
    isFollowUp: false,
    visitType: 'Follow-up',
    departmentName: 'Cardiology',
    doctor: {
      id: '3f1c0000-0000-4000-8000-000000000001',
      fullName: 'Amelia Chen',
      title: 'Dr.',
      specialty: 'Cardiology',
      photoUrl: null,
    },
    ...(hospital === undefined ? {} : { hospital }),
    availableActions: ['cancel'],
  };
}

function stubList(items: unknown[], clinicTimezone: string | null = 'UTC') {
  global.fetch = jest.fn(() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          data: {
            items,
            page: 1,
            pageSize: 20,
            totalItems: items.length,
            totalPages: 1,
            clinicTimezone,
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
}

async function loadCards(items: unknown[], clinicTimezone: string | null = 'UTC') {
  stubList(items, clinicTimezone);
  const page = await httpAppointmentService.list('upcoming');
  return page.items.map((appointment) =>
    renderWithProviders(
      <AppointmentCard appointment={appointment} onPress={jest.fn()} testID="card" />,
    ),
  );
}

function textOf(view: ReturnType<typeof renderWithProviders>, testID: string): string {
  return String(view.getByTestId(testID).props.children);
}

describe('the same instant at two hospitals', () => {
  it('reads as two different local times, each named by its own hospital', async () => {
    const [east, west] = await loadCards([
      wireAppointment('APT-1', KIRITIMATI),
      wireAppointment('APT-2', PAGO_PAGO),
    ]);

    // 09:00Z is 23:00 on 1 Oct at UTC+14 and 22:00 on 30 Sep at UTC-11.
    expect(east?.getByText(/23:00|11:00\s?PM/)).toBeTruthy();
    expect(west?.getByText(/22:00|10:00\s?PM/)).toBeTruthy();
    expect(textOf(east as never, 'card-hospital')).toBe('East Pacific Hospital');
    expect(textOf(west as never, 'card-hospital')).toBe('West Pacific Hospital');
  });

  it("never lets the page's platform zone stand in for a hospital's", async () => {
    // The page says UTC; neither hospital is in UTC, and a card that used
    // the page zone would read 09:00 for both.
    const [east, west] = await loadCards([
      wireAppointment('APT-1', KIRITIMATI),
      wireAppointment('APT-2', PAGO_PAGO),
    ]);
    expect(east?.queryByText(/\b0?9:00/)).toBeNull();
    expect(west?.queryByText(/\b0?9:00/)).toBeNull();
  });

  it("flags a time that is not the phone's own, so the hour is not read as local", async () => {
    const [east, west] = await loadCards([
      wireAppointment('APT-1', KIRITIMATI),
      wireAppointment('APT-2', PAGO_PAGO),
    ]);
    // Neither zone can be the device's, and both say whose clock they are.
    expect(east?.getByTestId('card-zone')).toBeTruthy();
    expect(west?.getByTestId('card-zone')).toBeTruthy();
    expect(east?.getByTestId('card').props.accessibilityLabel).toContain(
      'Shown in the hospital’s time zone.',
    );
  });

  it('names the hospital in the accessible label, isolated from the surrounding text', async () => {
    const [east] = await loadCards([wireAppointment('APT-1', KIRITIMATI)]);
    const label: string = east?.getByTestId('card').props.accessibilityLabel;
    expect(label).toContain('⁨East Pacific Hospital⁩');
  });
});

describe('a legacy appointment with no hospital', () => {
  it('shows no hospital line and no invented one, and uses the page zone', async () => {
    const [legacy] = await loadCards([wireAppointment('APT-3', undefined)], 'Pacific/Kiritimati');
    expect(legacy?.queryByTestId('card-hospital')).toBeNull();
    expect(legacy?.getByText(/23:00|11:00\s?PM/)).toBeTruthy();
  });
});

afterEach(() => jest.restoreAllMocks());

describe('a hospital the contract does not allow', () => {
  it.each([
    ['no timezone', { id: 'hos-x', name: 'No Zone Hospital' }],
    ['no name', { id: 'hos-x', timezone: 'Asia/Amman' }],
  ])('is refused at the seam rather than rendered with %s', async (_label, hospital) => {
    // The adapter logs the contract violation; it is expected here.
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    stubList([wireAppointment('APT-4', hospital)]);
    const failure = await httpAppointmentService.list('upcoming').then(
      () => null,
      (error: unknown) => error,
    );
    expect(failure).not.toBeNull();
    expect(isApiError(failure) || failure instanceof Error).toBe(true);
  });
});
