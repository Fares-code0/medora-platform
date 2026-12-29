import type { ComponentProps } from 'react';

import { act, fireEvent, waitFor, within } from '@testing-library/react-native';

import { clearPhiCache } from '@/api/query-client';
import { renderWithProviders } from '@/test/render';

import { CompareHospitalsScreen } from './CompareHospitalsScreen';
import * as location from './location';
import type { DiscoveryRow } from './model';
import { discoveryService } from './service';

/**
 * Compare Hospitals — the screen and its Nearby state machine.
 *
 * `discoveryService.search` is spied and `./location` is mocked, so the
 * tests pin what the screen asks the server, what it shows, and — above
 * all — the location terms: nothing is read or requested on mount, the
 * explanation comes before the OS prompt, "Not now" asks nothing, a
 * blocked permission goes to Settings without a prompt, every refusal
 * leaves the list working, and only a coarse "lat,lng" is ever sent.
 */

jest.mock('./location', () => ({
  readPermission: jest.fn(),
  requestPermission: jest.fn(),
  readCoarsePosition: jest.fn(),
  servicesEnabled: jest.fn(),
  openSettings: jest.fn(),
}));

const loc = location as jest.Mocked<typeof location>;
const FSI = '⁨';
const PDI = '⁩';
const LRI = '⁦';

const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const props = {
  navigation,
  route: { key: 'k', name: 'CompareHospitals' },
} as unknown as ComponentProps<typeof CompareHospitalsScreen>;

const SLOT = { startsAt: '2030-01-01T09:00:00.000Z', timezone: 'Asia/Amman' };

function row(id: string, hospital: string, overrides: Partial<DiscoveryRow> = {}): DiscoveryRow {
  return {
    id,
    hospital: { id: `H-${hospital}`, name: hospital },
    location: { name: 'Main', addressLine1: '1 Street', city: 'Amman' },
    doctorName: `Dr ${id}`,
    specialty: 'Cardiology',
    distanceKm: null,
    nextSlot: SLOT,
    covered: null,
    ...overrides,
  };
}

const answer = (items: DiscoveryRow[]) => ({ items, totalItems: items.length, hasMore: false });

function mockSearch(items: DiscoveryRow[] = [row('D1', 'Alpha'), row('D2', 'Beta')]) {
  return jest.spyOn(discoveryService, 'search').mockResolvedValue(answer(items));
}

function lastCall(spy: jest.SpyInstance) {
  return spy.mock.calls[spy.mock.calls.length - 1]?.[0];
}

function show(locale: 'en' | 'ar' = 'en') {
  return renderWithProviders(<CompareHospitalsScreen {...props} />, { locale });
}

// The Nearby button is found by its accessible name.
const NEARBY = /nearby hospitals/i;
const nearbyButton = (view: ReturnType<typeof show>) => view.getByRole('button', { name: NEARBY });

function nothingAskedOfTheDevice() {
  expect(loc.readPermission).not.toHaveBeenCalled();
  expect(loc.requestPermission).not.toHaveBeenCalled();
  expect(loc.readCoarsePosition).not.toHaveBeenCalled();
}

beforeEach(() => {
  loc.servicesEnabled.mockResolvedValue(true);
});

afterEach(() => {
  jest.restoreAllMocks();
  loc.readPermission.mockReset();
  loc.requestPermission.mockReset();
  loc.readCoarsePosition.mockReset();
  loc.servicesEnabled.mockReset();
  loc.openSettings.mockReset();
});

describe('on open', () => {
  it('renders the title and one card per hospital, without touching location', async () => {
    const search = mockSearch([
      row('D1', 'Alpha'),
      row('D2', 'Alpha', { nextSlot: null }),
      row('D3', 'Beta'),
    ]);
    const view = show();

    expect(view.getByText('Compare hospitals')).toBeTruthy();
    expect(await view.findByTestId('compare-hospital-H-Alpha')).toBeTruthy();
    expect(view.getByTestId('compare-hospital-H-Beta')).toBeTruthy();
    expect(view.getByText('Doctors found: 2')).toBeTruthy();
    expect(lastCall(search)).toMatchObject({ sort: 'nextAvailable' });
    expect(lastCall(search).near).toBeUndefined();
    nothingAskedOfTheDevice();
  });

  it("says a next time is the hospital's when the phone is in another zone (#41)", async () => {
    const local = Intl.DateTimeFormat().resolvedOptions().timeZone;
    mockSearch([
      row('D1', 'Alpha', { nextSlot: { ...SLOT, timezone: 'Pacific/Kiritimati' } }),
      row('D2', 'Beta', { nextSlot: { ...SLOT, timezone: local } }),
    ]);
    const view = show();

    const away = await view.findByTestId('compare-hospital-H-Alpha');
    expect(within(away).getByText('Shown in the hospital’s time zone.')).toBeTruthy();
    expect(away.props.accessibilityLabel).toContain('Shown in the hospital’s time zone.');
    expect(view.getByTestId('compare-hospital-H-Beta').props.accessibilityLabel).not.toContain(
      'time zone',
    );
  });

  it('does not offer the Nearest sort until location is on', async () => {
    mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    expect(view.queryByTestId('compare-sort-distance')).toBeNull();
    expect(view.getByTestId('compare-sort-distance-off')).toBeTruthy();
    expect(view.getByTestId('compare-sort-nextAvailable')).toBeTruthy();
    expect(view.getByTestId('compare-sort-name')).toBeTruthy();
  });

  it('opens the hospital when a card is pressed', async () => {
    mockSearch();
    const view = show();

    fireEvent.press(await view.findByTestId('compare-hospital-H-Beta'));

    expect(navigation.navigate).toHaveBeenCalledWith('Hospital', {
      hospitalId: 'H-Beta',
      hospitalName: 'Beta',
    });
  });
});

describe('search', () => {
  it('sends the typed query after the debounce, and none when it is empty', async () => {
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');
    expect(lastCall(search).q).toBeUndefined();

    fireEvent.changeText(view.getByTestId('compare-search'), 'heart');
    await waitFor(() => expect(lastCall(search)).toMatchObject({ q: 'heart' }));

    fireEvent.changeText(view.getByTestId('compare-search'), '   ');
    await waitFor(() => expect(lastCall(search).q).toBeUndefined());
  });

  it('waits 300 ms before asking the server', async () => {
    jest.useFakeTimers();
    try {
      const search = mockSearch();
      const view = show();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });
      const before = search.mock.calls.length;

      fireEvent.changeText(view.getByTestId('compare-search'), 'heart');
      await act(async () => {
        await jest.advanceTimersByTimeAsync(299);
      });
      expect(search.mock.calls.length).toBe(before);

      await act(async () => {
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(lastCall(search)).toMatchObject({ q: 'heart' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the empty state for no results', async () => {
    mockSearch([]);
    const view = show();

    expect(await view.findByTestId('compare-list-empty')).toBeTruthy();
    expect(view.getByText('No hospitals to compare')).toBeTruthy();
  });

  it('shows the error state, and Retry asks again', async () => {
    const search = jest
      .spyOn(discoveryService, 'search')
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(answer([row('D1', 'Alpha')]));
    const view = show();

    fireEvent.press(await view.findByTestId('compare-list-error-retry'));

    expect(await view.findByTestId('compare-hospital-H-Alpha')).toBeTruthy();
    expect(search.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe('sorting', () => {
  it('re-queries with sort name and lists hospitals by name', async () => {
    const search = mockSearch([
      row('D1', 'Zeta', { nextSlot: { ...SLOT, startsAt: '2030-01-01T09:00:00.000Z' } }),
      row('D2', 'Alpha', { nextSlot: { ...SLOT, startsAt: '2030-02-01T09:00:00.000Z' } }),
    ]);
    const view = show();
    await view.findByTestId('compare-hospital-H-Zeta');
    const order = () =>
      view.getAllByTestId(/^compare-hospital-H-[A-Za-z]+$/).map((node) => node.props.testID);
    // Next available: Zeta's slot is earlier.
    expect(order()).toEqual(['compare-hospital-H-Zeta', 'compare-hospital-H-Alpha']);

    const calls = search.mock.calls.length;
    fireEvent.press(view.getByTestId('compare-sort-name'));

    await waitFor(() =>
      expect(order()).toEqual(['compare-hospital-H-Alpha', 'compare-hospital-H-Zeta']),
    );
    // Name order is applied here. The server is still asked by next slot,
    // which is what keeps each card's next slot true on every page, so
    // switching between the two sends no new request.
    expect(search.mock.calls.length).toBe(calls);
    expect(lastCall(search)).toMatchObject({ sort: 'nextAvailable' });
  });
});

describe('filters', () => {
  it('"With an available appointment" hides hospitals with no slot', async () => {
    mockSearch([row('D1', 'Alpha'), row('D2', 'Beta', { nextSlot: null })]);
    const view = show();
    await view.findByTestId('compare-hospital-H-Beta');

    fireEvent.press(view.getByTestId('compare-filter-available'));

    await waitFor(() => expect(view.queryByTestId('compare-hospital-H-Beta')).toBeNull());
    expect(view.getByTestId('compare-hospital-H-Alpha')).toBeTruthy();
  });

  it('offers "Covered by my insurance" only when coverage is known, and filters to covered', async () => {
    mockSearch([row('D1', 'Alpha', { covered: true }), row('D2', 'Beta', { covered: false })]);
    const view = show();
    await view.findByTestId('compare-hospital-H-Beta');

    fireEvent.press(view.getByTestId('compare-filter-covered'));

    await waitFor(() => expect(view.queryByTestId('compare-hospital-H-Beta')).toBeNull());
    expect(view.getByTestId('compare-hospital-H-Alpha')).toBeTruthy();
  });

  it('hides the covered chip when no hospital has known coverage', async () => {
    mockSearch([row('D1', 'Alpha'), row('D2', 'Beta')]);
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    expect(view.queryByTestId('compare-filter-covered')).toBeNull();
  });

  it('explains an empty filtered list as a filter problem', async () => {
    mockSearch([row('D1', 'Alpha', { nextSlot: null })]);
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(view.getByTestId('compare-filter-available'));

    expect(await view.findByText('Try a different search, or turn off a filter.')).toBeTruthy();
  });
});

describe('the card', () => {
  it('says no appointment is confirmed when there is no slot, and shows distance only when present', async () => {
    mockSearch([row('D1', 'Alpha', { nextSlot: null }), row('D2', 'Beta', { distanceKm: 4.25 })]);
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    expect(
      within(view.getByTestId('compare-hospital-H-Alpha')).getByText(
        'No available appointment confirmed yet',
      ),
    ).toBeTruthy();
    expect(view.queryByTestId('compare-hospital-H-Alpha-distance')).toBeNull();
    expect(view.getByTestId('compare-hospital-H-Beta-distance')).toBeTruthy();
    expect(view.getByTestId('compare-hospital-H-Beta-next').props.children).toContain(
      'Next available',
    );
  });
});

describe('Nearby', () => {
  it('explains first, and "Not now" requests nothing and returns to off', async () => {
    loc.readPermission.mockResolvedValue('undetermined');
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));

    expect(await view.findByText('Use your location?')).toBeTruthy();
    expect(loc.requestPermission).not.toHaveBeenCalled();

    fireEvent.press(view.getByTestId('compare-nearby-explain-cancel'));

    await waitFor(() => expect(view.queryByText('Use your location?')).toBeNull());
    expect(loc.requestPermission).not.toHaveBeenCalled();
    expect(loc.readCoarsePosition).not.toHaveBeenCalled();
    expect(view.getByText('Nearby hospitals')).toBeTruthy();
    expect(lastCall(search).near).toBeUndefined();
  });

  it('Continue requests, then reads a coarse position and queries by distance', async () => {
    loc.readPermission.mockResolvedValue('undetermined');
    loc.requestPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: '31.96,35.91' });
    const search = mockSearch();
    search.mockImplementation(async (params) =>
      answer([
        row('D1', 'Alpha', { distanceKm: params.near === undefined ? null : 12.34 }),
        row('D2', 'Beta', { distanceKm: params.near === undefined ? null : 3.2 }),
      ]),
    );
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    await view.findByText('Use your location?');
    expect(loc.requestPermission).not.toHaveBeenCalled();
    fireEvent.press(view.getByTestId('compare-nearby-explain-confirm'));

    await waitFor(() =>
      expect(lastCall(search)).toMatchObject({ near: '31.96,35.91', sort: 'distance' }),
    );
    expect(loc.requestPermission).toHaveBeenCalledTimes(1);
    expect(await view.findByTestId('compare-nearby-on')).toBeTruthy();
    // Turning Nearby on asks the server again, with the list loading until it
    // answers: "on" is shown before the distances are.
    expect(await view.findByTestId('compare-hospital-H-Beta-distance')).toBeTruthy();
    expect(view.getByText(`${LRI}3.2${PDI} km away`)).toBeTruthy();
    expect(view.getByTestId('compare-sort-distance').props.accessibilityState).toMatchObject({
      selected: true,
    });
    // Nearest first.
    const order = view
      .getAllByTestId(/^compare-hospital-H-[A-Za-z]+$/)
      .map((node) => node.props.testID);
    expect(order).toEqual(['compare-hospital-H-Beta', 'compare-hospital-H-Alpha']);
  });

  it('skips the explanation when permission is already granted', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: '31.96,35.91' });
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));

    await waitFor(() => expect(lastCall(search)).toMatchObject({ near: '31.96,35.91' }));
    expect(view.queryByText('Use your location?')).toBeNull();
    expect(loc.requestPermission).not.toHaveBeenCalled();
  });

  it('turning it off drops near from the next query and resets the sort', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: '31.96,35.91' });
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');
    fireEvent.press(nearbyButton(view));
    fireEvent.press(await view.findByTestId('compare-nearby-off'));

    await waitFor(() => expect(lastCall(search).near).toBeUndefined());
    expect(lastCall(search)).toMatchObject({ sort: 'nextAvailable' });
    expect(view.queryByTestId('compare-sort-distance')).toBeNull();
    expect(view.getByText('Nearby hospitals')).toBeTruthy();
  });

  it('a denial shows a message, keeps the results, and retry goes back through the explanation', async () => {
    loc.readPermission.mockResolvedValue('undetermined');
    loc.requestPermission.mockResolvedValue('denied');
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    fireEvent.press(await view.findByTestId('compare-nearby-explain-confirm'));

    expect(await view.findByTestId('compare-nearby-denied')).toBeTruthy();
    expect(view.getByTestId('compare-hospital-H-Alpha')).toBeTruthy();
    expect(loc.readCoarsePosition).not.toHaveBeenCalled();
    expect(lastCall(search).near).toBeUndefined();

    expect(view.getByText('Try nearby hospitals again')).toBeTruthy();
    fireEvent.press(nearbyButton(view));
    expect(await view.findByText('Use your location?')).toBeTruthy();
    expect(loc.requestPermission).toHaveBeenCalledTimes(1);
  });

  it('a blocked permission offers Open Settings and never prompts', async () => {
    loc.readPermission.mockResolvedValue('blocked');
    loc.openSettings.mockResolvedValue(undefined);
    mockSearch();
    const view = show();

    fireEvent.press(await view.findByRole('button', { name: NEARBY }));

    expect(await view.findByTestId('compare-nearby-blocked')).toBeTruthy();
    expect(view.queryByText('Use your location?')).toBeNull();
    fireEvent.press(view.getByTestId('compare-nearby-settings'));
    expect(loc.openSettings).toHaveBeenCalledTimes(1);
    expect(loc.requestPermission).not.toHaveBeenCalled();
    expect(loc.readCoarsePosition).not.toHaveBeenCalled();
  });

  it('a blocked answer to the prompt also leads to Settings', async () => {
    loc.readPermission.mockResolvedValue('undetermined');
    loc.requestPermission.mockResolvedValue('blocked');
    mockSearch();
    const view = show();

    fireEvent.press(await view.findByRole('button', { name: NEARBY }));
    fireEvent.press(await view.findByTestId('compare-nearby-explain-confirm'));

    expect(await view.findByTestId('compare-nearby-settings')).toBeTruthy();
  });

  it('a blocked permission can be re-checked after Settings, without a prompt', async () => {
    loc.readPermission.mockResolvedValueOnce('blocked').mockResolvedValueOnce('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: '31.96,35.91' });
    const search = mockSearch();
    const view = show();

    fireEvent.press(await view.findByRole('button', { name: NEARBY }));
    expect(await view.findByTestId('compare-nearby-settings')).toBeTruthy();
    fireEvent.press(view.getByRole('button', { name: /try nearby hospitals again/i }));

    await waitFor(() => expect(lastCall(search)).toMatchObject({ near: '31.96,35.91' }));
    expect(loc.requestPermission).not.toHaveBeenCalled();
  });

  it('a refusal while location services are off says services are off, not Medora', async () => {
    loc.readPermission.mockResolvedValue('blocked');
    loc.servicesEnabled.mockResolvedValue(false);
    mockSearch();
    const view = show();

    fireEvent.press(await view.findByRole('button', { name: NEARBY }));

    expect(await view.findByTestId('compare-nearby-servicesOff')).toBeTruthy();
    expect(view.queryByTestId('compare-nearby-blocked')).toBeNull();
  });

  it('a lookup can be cancelled, and a late position is ignored', async () => {
    loc.readPermission.mockResolvedValue('granted');
    let deliver: (value: { kind: 'ok'; near: string }) => void = () => undefined;
    loc.readCoarsePosition.mockReturnValue(
      new Promise((resolve) => {
        deliver = resolve;
      }),
    );
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    fireEvent.press(await view.findByTestId('compare-nearby-off'));
    await act(async () => {
      deliver({ kind: 'ok', near: '31.96,35.91' });
    });

    expect(view.queryByTestId('compare-nearby-on')).toBeNull();
    expect(search.mock.calls.every(([params]) => params.near === undefined)).toBe(true);
  });

  it('forgets results computed from the position on Stop and on leaving', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: '31.96,35.91' });
    mockSearch();
    const view = show();
    const located = () =>
      view.queryClient
        .getQueryCache()
        .findAll({ queryKey: ['discovery'] })
        .filter((query) => (query.queryKey[2] as { near?: string }).near !== undefined);
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    await view.findByTestId('compare-nearby-on');
    await waitFor(() => expect(located().length).toBeGreaterThan(0));
    fireEvent.press(view.getByTestId('compare-nearby-off'));
    expect(located()).toEqual([]);

    fireEvent.press(nearbyButton(view));
    await view.findByTestId('compare-nearby-on');
    await waitFor(() => expect(located().length).toBeGreaterThan(0));
    view.unmount();
    expect(located()).toEqual([]);
  });

  it('sends the position once, already sorted by distance', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: '31.96,35.91' });
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    await view.findByTestId('compare-nearby-on');

    const withNear = search.mock.calls.filter(([params]) => params.near !== undefined);
    expect(withNear).toHaveLength(1);
    expect(withNear[0]?.[0]).toMatchObject({ sort: 'distance' });
  });

  it('services off shows its message and leaves the list working', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'servicesOff' });
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));

    expect(await view.findByTestId('compare-nearby-servicesOff')).toBeTruthy();
    expect(view.getByTestId('compare-hospital-H-Alpha')).toBeTruthy();
    expect(lastCall(search).near).toBeUndefined();
  });

  it('an unavailable fix shows its message', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'unavailable' });
    mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));

    expect(await view.findByTestId('compare-nearby-unavailable')).toBeTruthy();
    expect(view.getByTestId('compare-hospital-H-Alpha')).toBeTruthy();
  });
});

describe('in Arabic', () => {
  it('reads in Arabic, isolating a Latin hospital name and the distance number', async () => {
    mockSearch([row('D1', 'Medora North', { distanceKm: 7.5, nextSlot: null })]);
    const view = show('ar');

    expect(view.getByText('مقارنة المستشفيات')).toBeTruthy();
    const card = await view.findByTestId('compare-hospital-H-Medora North');

    expect(within(card).getByText('لا يوجد موعد متاح مؤكد بعد')).toBeTruthy();
    const label: string = card.props.accessibilityLabel;
    expect(label).toContain(`${FSI}Medora North${PDI}`);
    expect(label).toContain(`على بُعد ${LRI}7.5${PDI} كم`);
  });
});

/**
 * How long the position lives (patient app `docs/STORE_PRIVACY.md` §6).
 *
 * The coarse "lat,lng" exists in two places on the phone: `useNearby`'s
 * state, and the keys of the cached searches made with it. Each test below
 * ends a different way — Stop, a replaced search, a new position, a failed
 * search, sign-out, leaving mid-lookup — and then looks in the cache, and at
 * what was sent afterwards, for any trace of it.
 */
describe('the position is kept no longer than Nearby is on', () => {
  const FIRST = '31.96,35.91';
  const SECOND = '32.01,35.87';

  /** Every cached discovery search whose key carries a position. */
  function cachedPositions(view: ReturnType<typeof show>): string[] {
    return view.queryClient
      .getQueryCache()
      .findAll({ queryKey: ['discovery'] })
      .map((query) => (query.queryKey[2] as { near?: string } | undefined)?.near)
      .filter((near): near is string => near !== undefined);
  }

  async function turnOn(view: ReturnType<typeof show>) {
    fireEvent.press(nearbyButton(view));
    await view.findByTestId('compare-nearby-on');
    await waitFor(() => expect(cachedPositions(view).length).toBeGreaterThan(0));
  }

  it('a search replaced while Nearby is on leaves nothing behind once it is off', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: FIRST });
    const search = mockSearch();
    const view = show();
    // The app keeps an unobserved search for five minutes (`query-client.ts`);
    // the test client keeps none, which would hide the one being replaced.
    view.queryClient.setQueryDefaults(['discovery'], { gcTime: 5 * 60_000 });
    await view.findByTestId('compare-hospital-H-Alpha');
    await turnOn(view);

    fireEvent.changeText(view.getByTestId('compare-search'), 'heart');
    await waitFor(() => expect(lastCall(search)).toMatchObject({ q: 'heart', near: FIRST }));
    // Two searches were made with the position: before and after typing.
    expect(cachedPositions(view)).toEqual([FIRST, FIRST]);

    fireEvent.press(view.getByTestId('compare-nearby-off'));

    expect(cachedPositions(view)).toEqual([]);
    await waitFor(() => expect(lastCall(search)).toMatchObject({ q: 'heart' }));
    expect(lastCall(search).near).toBeUndefined();
  });

  it('a new position replaces the old one, which is never sent again', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition
      .mockResolvedValueOnce({ kind: 'ok', near: FIRST })
      .mockResolvedValueOnce({ kind: 'ok', near: SECOND });
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');
    await turnOn(view);
    fireEvent.press(view.getByTestId('compare-nearby-off'));
    const sentBefore = search.mock.calls.length;

    await turnOn(view);

    expect(cachedPositions(view)).toEqual([SECOND]);
    const sentAfter = search.mock.calls.slice(sentBefore).map(([params]) => params.near);
    expect(sentAfter).not.toContain(FIRST);
    expect(sentAfter).toContain(SECOND);
  });

  it('a failed search with the position keeps the list usable and nothing once off', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: FIRST });
    const search = jest
      .spyOn(discoveryService, 'search')
      .mockImplementation((params) =>
        params.near === undefined
          ? Promise.resolve(answer([row('D1', 'Alpha')]))
          : Promise.reject(new Error('boom')),
      );
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    expect(await view.findByTestId('compare-list-error')).toBeTruthy();

    fireEvent.press(view.getByTestId('compare-nearby-off'));

    expect(cachedPositions(view)).toEqual([]);
    expect(await view.findByTestId('compare-hospital-H-Alpha')).toBeTruthy();
    expect(lastCall(search).near).toBeUndefined();
  });

  it('sign-out clears it from the cache, and nothing is asked with it afterwards', async () => {
    loc.readPermission.mockResolvedValue('granted');
    loc.readCoarsePosition.mockResolvedValue({ kind: 'ok', near: FIRST });
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');
    await turnOn(view);

    // What signing out does (`SessionProvider` → `clearPhiCache`), and the
    // navigator then unmounts the signed-in tree, this screen with it.
    clearPhiCache(view.queryClient);
    const sent = search.mock.calls.length;
    view.unmount();

    expect(cachedPositions(view)).toEqual([]);
    expect(search.mock.calls.length).toBe(sent);
  });

  it('leaving during the lookup drops a position that arrives later', async () => {
    loc.readPermission.mockResolvedValue('granted');
    let deliver: (value: { kind: 'ok'; near: string }) => void = () => undefined;
    loc.readCoarsePosition.mockReturnValue(
      new Promise((resolve) => {
        deliver = resolve;
      }),
    );
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');
    fireEvent.press(nearbyButton(view));
    await view.findByTestId('compare-nearby-locating');

    view.unmount();
    await act(async () => {
      deliver({ kind: 'ok', near: FIRST });
    });

    expect(search.mock.calls.every(([params]) => params.near === undefined)).toBe(true);
    expect(cachedPositions(view)).toEqual([]);
  });

  it('a denial leaves no position and the comparison keeps working', async () => {
    loc.readPermission.mockResolvedValue('undetermined');
    loc.requestPermission.mockResolvedValue('denied');
    const search = mockSearch();
    const view = show();
    await view.findByTestId('compare-hospital-H-Alpha');

    fireEvent.press(nearbyButton(view));
    await view.findByText('Use your location?');
    fireEvent.press(view.getByTestId('compare-nearby-explain-confirm'));
    await view.findByTestId('compare-nearby-denied');
    fireEvent.changeText(view.getByTestId('compare-search'), 'heart');

    await waitFor(() => expect(lastCall(search)).toMatchObject({ q: 'heart' }));
    expect(loc.readCoarsePosition).not.toHaveBeenCalled();
    expect(search.mock.calls.every(([params]) => params.near === undefined)).toBe(true);
    expect(cachedPositions(view)).toEqual([]);
  });
});
