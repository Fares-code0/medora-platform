import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';
import type * as ProvidersModule from '@/app/providers';
import { doctorNavigation } from '@/layouts/navigation';
import { routes } from '@/routes';
import type { Paginated } from '@/types/api';
import type { Permission } from '@/types/auth';

import { WEEKDAYS, type WeeklyAvailability } from '../model/availability';
import type { PublishedSlot } from '../model/published-slot-service';
import { appointmentsRoutes } from '../routes';
import { availabilityService, publishedSlotService } from '../service';

/**
 * The published-slot page (DR-10), through the feature's real route config,
 * with the ports stubbed per case so each test states what the server
 * answered. The clinic is in Asia/Riyadh (UTC+3, no daylight saving), so a
 * 09:00 clinic slot is 06:00Z.
 */

const LOAD = { timeout: 10_000 };

const granted = { current: new Set<Permission>(['appointments.manageOwn']) };

vi.mock('@/app/providers', async (importOriginal) => {
  const actual = await importOriginal<typeof ProvidersModule>();
  return {
    ...actual,
    useAuth: () => ({ user: { id: 'u-doctor-test' } }),
    useCan: () => (permission: Permission) => granted.current.has(permission),
  };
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
  // Only `Date`: a slot may be at most 90 days ahead, and these are in October 2099.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2099-10-01T08:00:00.000Z') });
  granted.current = new Set<Permission>(['appointments.manageOwn']);
  vi.spyOn(availabilityService, 'get').mockResolvedValue(AVAILABILITY);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const AVAILABILITY: WeeklyAvailability = {
  week: WEEKDAYS.map((weekday) => ({ weekday, open: false, windows: [], breaks: [] })),
  defaultDurationMin: 30,
  bufferMin: 0,
  clinicTimezone: 'Asia/Riyadh',
};

const OPEN: PublishedSlot = {
  id: 'ps-1',
  startsAt: '2099-10-06T06:00:00.000Z',
  durationMin: 30,
  status: 'published',
  appointmentId: null,
  createdAt: '2099-10-01T08:00:00.000Z',
  withdrawnAt: null,
};

const BOOKED: PublishedSlot = {
  ...OPEN,
  id: 'ps-2',
  startsAt: '2099-10-06T07:00:00.000Z',
  durationMin: 45,
  status: 'booked',
  appointmentId: 'APT-4242',
};

const pageOf = (items: readonly PublishedSlot[]): Paginated<PublishedSlot> => ({
  items,
  page: 1,
  pageSize: 20,
  totalItems: items.length,
  totalPages: items.length === 0 ? 0 : 1,
});

function renderPage() {
  const router = createMemoryRouter(
    [
      {
        element: (
          <AppProviders>
            <Outlet />
          </AppProviders>
        ),
        children: [...appointmentsRoutes],
      },
    ],
    { initialEntries: [routes.doctor.publishedSlots] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const findList = () => screen.findByRole('list', { name: 'Your published slots' }, LOAD);

async function fillSeries(values: { date?: string; first?: string; duration?: string }) {
  const date = await screen.findByLabelText(/^Date/, undefined, LOAD);
  fireEvent.change(date, { target: { value: values.date ?? '2099-10-06' } });
  fireEvent.change(screen.getByLabelText(/^Start time/), {
    target: { value: values.first ?? '09:00' },
  });
  if (values.duration !== undefined) {
    fireEvent.change(screen.getByLabelText(/^Duration/), { target: { value: values.duration } });
  }
}

describe('route and navigation', () => {
  it('opens by URL as its own page, not as an appointment id, and names the zone', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    const router = renderPage();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Published slots' }, LOAD),
    ).toBeInTheDocument();
    expect(router.state.matches.at(-1)?.route.path).toBe('/doctor/appointments/published-slots');
    expect(
      await screen.findByText(/Times are in the clinic's time zone/, undefined, LOAD),
    ).toHaveTextContent('Asia/Riyadh');
  });

  it('is refused without appointments.manageOwn, and never asks the server', async () => {
    granted.current = new Set();
    const list = vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([OPEN]));
    renderPage();

    expect(await screen.findByText(/403/, undefined, LOAD)).toBeInTheDocument();
    expect(list).not.toHaveBeenCalled();
  });

  it('has a sidebar entry gated on the API capability', () => {
    const appointments = doctorNavigation.sections
      .flatMap((section) => section.items)
      .find((item) => item.id === 'appointments');
    expect(
      appointments?.children?.find((child) => child.id === 'appointments-published-slots'),
    ).toMatchObject({
      path: routes.doctor.publishedSlots,
      requiredPermission: 'appointments.manageOwn',
    });
  });
});

describe('the list', () => {
  it('shows each slot in clinic time with its duration and state; only an open one can be withdrawn', async () => {
    const list = vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([OPEN, BOOKED]));
    renderPage();

    const rows = within(await findList()).getAllByRole('listitem');
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ page: 1, pageSize: 20 }));
    const query = list.mock.calls[0]?.[0];
    // The window starts at the clinic's midnight: 21:00Z the day before.
    expect(query?.from).toMatch(/T21:00:00\.000Z$/);
    expect(query?.to).toMatch(/T21:00:00\.000Z$/);

    const [open, booked] = rows as [HTMLElement, HTMLElement];
    expect(open).toHaveTextContent(/09:00/);
    expect(open).toHaveTextContent('30 min');
    expect(within(open).getByText('Open')).toBeInTheDocument();
    expect(within(open).getByRole('button', { name: /^Withdraw the slot/ })).toBeInTheDocument();

    expect(booked).toHaveTextContent(/10:00/);
    expect(booked).toHaveTextContent(/45 min · appointment .*APT-4242/);
    expect(within(booked).getByText('Booked')).toBeInTheDocument();
    expect(within(booked).queryByRole('button', { name: /^Withdraw/ })).toBeNull();
  });

  it('shows the empty state', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    renderPage();
    expect(
      await screen.findByRole('heading', { name: 'No slots in these dates' }, LOAD),
    ).toBeInTheDocument();
  });

  it('shows an error state with a retry', async () => {
    const list = vi
      .spyOn(publishedSlotService, 'list')
      .mockRejectedValue(Object.assign(new Error('x'), { kind: 'server', ref: 'ERR-1' }));
    renderPage();

    expect(
      await screen.findByRole('heading', { name: "Couldn't load your slots" }, LOAD),
    ).toBeInTheDocument();
    list.mockResolvedValue(pageOf([]));
    await userEvent.click(screen.getByRole('button', { name: /retry/i }));
    expect(
      await screen.findByRole('heading', { name: 'No slots in these dates' }, LOAD),
    ).toBeInTheDocument();
  });
});

describe('publishing', () => {
  it('previews a series and refuses more than 100 in one request', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    const publish = vi.spyOn(publishedSlotService, 'publish');
    renderPage();

    await fillSeries({ first: '00:00', duration: '5' });
    await userEvent.click(screen.getByRole('radio', { name: 'A series of a set number' }));
    const count = screen.getByLabelText(/^Number of slots/);

    fireEvent.change(count, { target: { value: '100' } });
    expect(screen.getByText('100 slots will be published:')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Publish 100 slots' })).toBeInTheDocument();

    fireEvent.change(count, { target: { value: '101' } });
    expect(screen.getByText('Too many slots for one request')).toBeInTheDocument();
    expect(
      screen.getByText(/describe 101 slots; one request publishes at most 100/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/will be published/)).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Publish slot' }));
    expect(publish).not.toHaveBeenCalled();
  });

  it('publishes a series in clinic time and re-reads the list', async () => {
    const list = vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    const publish = vi
      .spyOn(publishedSlotService, 'publish')
      .mockImplementation((slots) =>
        Promise.resolve(
          slots.map((slot, index) => ({ ...OPEN, ...slot, id: `n-${String(index)}` })),
        ),
      );
    renderPage();

    await fillSeries({});
    await userEvent.click(screen.getByRole('radio', { name: 'A series until a last start time' }));
    fireEvent.change(screen.getByLabelText(/^Last start time/), { target: { value: '10:00' } });

    const preview = screen.getByRole('region', { name: 'Slots to publish' });
    expect(within(preview).getByText('3 slots will be published:')).toBeInTheDocument();
    expect(within(preview).getAllByRole('listitem')).toHaveLength(3);

    await userEvent.click(screen.getByRole('button', { name: 'Publish 3 slots' }));

    await waitFor(() =>
      expect(publish).toHaveBeenCalledWith(
        [
          { startsAt: '2099-10-06T06:00:00.000Z', durationMin: 30 },
          { startsAt: '2099-10-06T06:30:00.000Z', durationMin: 30 },
          { startsAt: '2099-10-06T07:00:00.000Z', durationMin: 30 },
        ],
        { idempotencyKey: expect.any(String) as string },
      ),
    );
    expect(await screen.findByText('3 slots published', undefined, LOAD)).toBeInTheDocument();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('words a 409 conflict and names the slot it refused', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    vi.spyOn(publishedSlotService, 'publish').mockRejectedValue(
      Object.assign(new Error('conflict'), {
        kind: 'conflict',
        code: 'slot_conflict',
        detail: 'Slot 2: The doctor is unavailable at that time',
        fieldErrors: { reason: ['time_off'], slotIndex: ['1'] },
      }),
    );
    renderPage();

    await fillSeries({});
    await userEvent.click(screen.getByRole('radio', { name: 'A series of a set number' }));
    fireEvent.change(screen.getByLabelText(/^Number of slots/), { target: { value: '2' } });
    await userEvent.click(screen.getByRole('button', { name: 'Publish 2 slots' }));

    const alert = await screen.findByText(/It falls in your time off\./, undefined, LOAD);
    expect(alert).toHaveTextContent(/The slot at .*09:30.*: It falls in your time off\./);
    expect(screen.getByText('Nothing was published')).toBeInTheDocument();
    // The refused slot (0-based `slotIndex` 1) is the one marked in the preview.
    const items = within(screen.getByRole('region', { name: 'Slots to publish' })).getAllByRole(
      'listitem',
    );
    expect(items.map((item) => item.hasAttribute('data-refused'))).toEqual([false, true]);
  });

  it('locks publishing after 409 employment_ended and offers a reload', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    const publish = vi.spyOn(publishedSlotService, 'publish').mockRejectedValue(
      Object.assign(new Error('conflict'), {
        kind: 'conflict',
        code: 'employment_ended',
        detail: 'The slot cannot be published: you have no active employment at this hospital',
        fieldErrors: { reason: ['employment_ended'] },
      }),
    );
    renderPage();

    await fillSeries({});
    await userEvent.click(screen.getByRole('button', { name: 'Publish slot' }));

    expect(
      await screen.findByText(/You have no active employment at this hospital/, undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    // An edit clears the message but not the lock.
    fireEvent.change(screen.getByLabelText(/^Duration/), { target: { value: '45' } });
    expect(screen.getByRole('button', { name: 'Publish slot' })).toBeDisabled();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it('hints at the working hours when the weekly grid is empty', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    renderPage();
    expect(
      await screen.findByText('You have no working hours set', undefined, LOAD),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open working hours' })).toHaveAttribute(
      'href',
      '/doctor/settings/availability',
    );
  });

  it('shows no empty-grid hint once a day has working hours', async () => {
    vi.spyOn(availabilityService, 'get').mockResolvedValue({
      ...AVAILABILITY,
      week: AVAILABILITY.week.map((day, index) =>
        index === 0 ? { ...day, open: true, windows: [{ start: '09:00', end: '17:00' }] } : day,
      ),
    });
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    renderPage();
    await screen.findByLabelText(/^Date/, undefined, LOAD);
    expect(screen.queryByText('You have no working hours set')).toBeNull();
  });

  it('places a 422 on the field it names', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    vi.spyOn(publishedSlotService, 'publish').mockRejectedValue(
      Object.assign(new Error('validation'), {
        kind: 'validation',
        fieldErrors: { startsAt: ['A slot must start in the future'] },
      }),
    );
    renderPage();

    await fillSeries({});
    await userEvent.click(screen.getByRole('button', { name: 'Publish slot' }));

    expect(
      await screen.findByText('A slot must start in the future.', undefined, LOAD),
    ).toBeInTheDocument();
    expect(
      screen.getByText('Some details were refused. They are marked above.'),
    ).toBeInTheDocument();
  });
});

describe('the 90-day limit (#72)', () => {
  it('stops a date past the limit before asking the server', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    const publish = vi.spyOn(publishedSlotService, 'publish');
    renderPage();

    await fillSeries({ date: '2099-12-31' });
    expect(screen.getByLabelText(/^Date/)).toHaveAttribute('max', '2099-12-30');
    // The publish button is off while the form describes no slot; Enter still submits.
    fireEvent.submit(screen.getByLabelText(/^Date/).closest('form')!);

    expect(
      await screen.findByText('A slot can be published at most 90 days ahead.', undefined, LOAD),
    ).toBeInTheDocument();
    expect(publish).not.toHaveBeenCalled();
  });

  it('shows the server refusal on the date', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([]));
    vi.spyOn(publishedSlotService, 'publish').mockRejectedValue(
      Object.assign(new Error('validation'), {
        kind: 'validation',
        code: 'beyond_publishing_horizon',
        fieldErrors: { startsAt: ['A slot can be published at most 90 days ahead'] },
      }),
    );
    renderPage();

    await fillSeries({});
    await userEvent.click(screen.getByRole('button', { name: 'Publish slot' }));

    expect(
      await screen.findByText('A slot can be published at most 90 days ahead.', undefined, LOAD),
    ).toBeInTheDocument();
  });
});

describe('withdrawing', () => {
  it('withdraws after confirmation and re-reads the list', async () => {
    const list = vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([OPEN]));
    const withdraw = vi
      .spyOn(publishedSlotService, 'withdraw')
      .mockResolvedValue({ ...OPEN, status: 'withdrawn' });
    renderPage();

    const row = within(await findList()).getAllByRole('listitem')[0] as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: /^Withdraw the slot/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Withdraw this slot?' });
    expect(withdraw).not.toHaveBeenCalled();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw slot' }));

    await waitFor(() => expect(withdraw).toHaveBeenCalledWith('ps-1'));
    expect(await screen.findByText('Slot withdrawn', undefined, LOAD)).toBeInTheDocument();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it('explains 409 slot_booked', async () => {
    vi.spyOn(publishedSlotService, 'list').mockResolvedValue(pageOf([OPEN]));
    vi.spyOn(publishedSlotService, 'withdraw').mockRejectedValue(
      Object.assign(new Error('conflict'), {
        kind: 'conflict',
        code: 'slot_booked',
        detail: 'The slot is booked; cancel or reschedule the appointment instead',
      }),
    );
    renderPage();

    const row = within(await findList()).getAllByRole('listitem')[0] as HTMLElement;
    await userEvent.click(within(row).getByRole('button', { name: /^Withdraw the slot/ }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Withdraw this slot?' });
    await userEvent.click(within(dialog).getByRole('button', { name: 'Withdraw slot' }));

    expect(
      await screen.findByText(/A patient has booked this slot/, undefined, LOAD),
    ).toBeInTheDocument();
  });
});
