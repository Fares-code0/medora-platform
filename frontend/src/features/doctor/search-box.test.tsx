import { useLayoutEffect } from 'react';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { AppProviders } from '@/app/providers';

import { AppointmentsPage } from './appointments/pages/AppointmentsPage';
import { LabsPage } from './labs/pages/LabsPage';
import { MedicalRecordsPage } from './medical-records/pages/MedicalRecordsPage';
import { NotificationsPage } from './notifications/pages/NotificationsPage';
import { PatientsPage } from './patients/pages/PatientsPage';
import { PharmacyPage } from './pharmacy/pages/PharmacyPage';

/**
 * The search box of the six doctor lists that keep their search in the URL (#448).
 *
 * The applied search is copied into the box when it changes from outside: a
 * link, Back, "Clear search & filters". It must not be copied back when it is
 * the box's own search arriving, because the box may already say something
 * newer. `LocationProbe` acts at exactly that moment, between the render that
 * applies the search and the effects that follow it.
 */

const LOAD = { timeout: 10_000 };
const CASE_TIMEOUT = 20_000;
/** Notifications calls it "Clear filters", and shows it twice. */
const CLEAR_ALL = /^clear (search & )?filters$/i;

const PAGES = [
  ['appointments', AppointmentsPage],
  ['labs', LabsPage],
  ['medical records', MedicalRecordsPage],
  ['notifications', NotificationsPage],
  ['patients', PatientsPage],
  ['pharmacy', PharmacyPage],
] as const;

let search = '';
let navigate: ReturnType<typeof useNavigate>;
let onApplied: ((query: string) => void) | null = null;

function LocationProbe() {
  const location = useLocation();
  navigate = useNavigate();
  search = location.search;
  useLayoutEffect(() => {
    onApplied?.(new URLSearchParams(location.search).get('q') ?? '');
  }, [location.search]);
  return null;
}

const applied = () => new URLSearchParams(search).get('q') ?? '';
const box = () => screen.getByRole<HTMLInputElement>('searchbox');

/** A plain input event: `userEvent` would wait for the effects to finish. */
function type(value: string) {
  // The prototype's setter: React would not notice a change made through its own.
  Reflect.set(HTMLInputElement.prototype, 'value', value, box());
  box().dispatchEvent(new Event('input', { bubbles: true }));
}

/** Longer than the search debounce, so a late write would have landed. */
const SETTLED_MS = 700;
const settle = () => act(() => new Promise<void>((resolve) => setTimeout(resolve, SETTLED_MS)));

async function renderPage(Page: (typeof PAGES)[number][1], entry = '/') {
  onApplied = null;
  render(
    <MemoryRouter initialEntries={[entry]}>
      <AppProviders>
        <Page />
        <LocationProbe />
      </AppProviders>
    </MemoryRouter>,
  );
  await screen.findByRole('searchbox', undefined, LOAD);
}

/**
 * Applies `first`, and changes the box to `next` the moment it is applied.
 * Runs outside `act`, which would run the effects before `next` is typed; a
 * browser does not.
 */
async function changeAsApplied(first: string, next: string) {
  const env = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  env.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    await new Promise<void>((resolve) => {
      onApplied = (query) => {
        if (query !== first) return;
        onApplied = null;
        // A render over React's 5 ms slice: only then is there a gap before the
        // effects, in which a real keystroke can land.
        const until = performance.now() + 20;
        while (performance.now() < until);
        queueMicrotask(() => {
          type(next);
          resolve();
        });
      };
      type(first);
    });
    await new Promise((resolve) => setTimeout(resolve, SETTLED_MS));
  } finally {
    env.IS_REACT_ACT_ENVIRONMENT = true;
  }
}

/**
 * From here the debounce runs only when `elapse` says so, so "within 300 ms" is
 * certain and not a matter of how fast the runner is.
 */
const holdTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
const elapse = () =>
  act(() => {
    vi.advanceTimersByTime(SETTLED_MS);
  });

afterEach(() => {
  vi.useRealTimers();
});

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

describe.each(PAGES)('the search box on %s', (name, Page) => {
  it('stays empty when it is cleared just as the search is applied', async () => {
    await renderPage(Page);
    await changeAsApplied('zzz', '');

    expect(box()).toHaveValue('');
    expect(applied()).toBe('');
  }, CASE_TIMEOUT);

  it('keeps what was typed just as the search is applied', async () => {
    await renderPage(Page);
    await changeAsApplied('zzz', 'zzzy');

    expect(box()).toHaveValue('zzzy');
    expect(applied()).toBe('zzzy');
  }, CASE_TIMEOUT);

  it('follows a search that changes from outside, again after its own search', async () => {
    await renderPage(Page, '/?q=alpha');
    expect(box()).toHaveValue('alpha');

    act(() => type('bravo'));
    await waitFor(() => expect(applied()).toBe('bravo'), LOAD);
    await settle();

    act(() => navigate('/?q=charlie'));
    await waitFor(() => expect(box()).toHaveValue('charlie'), LOAD);

    // At once, before the box has reported 'charlie' as its own search.
    act(() => navigate(-1));
    await waitFor(() => expect(box()).toHaveValue('bravo'), LOAD);
    await settle();
    expect(applied()).toBe('bravo');
  }, CASE_TIMEOUT);

  it('empties the box and the search on "Clear search & filters"', async () => {
    await renderPage(Page, '/?q=zzzzzz');
    const [clear] = await screen.findAllByRole('button', { name: CLEAR_ALL }, LOAD);
    fireEvent.click(clear!);
    await settle();

    expect(box()).toHaveValue('');
    expect(applied()).toBe('');
  }, CASE_TIMEOUT);

  it(
    'applies a clear made before the debounce has seen a linked search',
    async () => {
      await renderPage(Page);
      await settle();
      holdTimers();

      act(() => void navigate('/?q=bravo'));
      expect(box()).toHaveValue('bravo');
      act(() => type(''));
      elapse();

      expect(box()).toHaveValue('');
      expect(applied()).toBe('');
    },
    CASE_TIMEOUT,
  );

  it(
    'applies a clear made before the debounce has seen a search restored by Back',
    async () => {
      await renderPage(Page, '/?q=bravo');
      act(() => void navigate('/'));
      await settle();
      holdTimers();

      act(() => void navigate(-1));
      expect(box()).toHaveValue('bravo');
      act(() => type(''));
      elapse();

      expect(box()).toHaveValue('');
      expect(applied()).toBe('');
    },
    CASE_TIMEOUT,
  );

  it(
    'keeps the page number of a linked search',
    async () => {
      await renderPage(Page);
      await settle();
      holdTimers();

      act(() => void navigate('/?q=bravo&page=2'));
      elapse();

      expect(search).toBe('?q=bravo&page=2');
    },
    CASE_TIMEOUT,
  );

  it(
    'drops the search and the filters from the URL in one step, and Back restores them',
    async () => {
      await renderPage(Page, '/?q=zzzzzz&from=2026-01-01&category=lab&status=active');
      const [clear] = await screen.findAllByRole('button', { name: CLEAR_ALL }, LOAD);
      holdTimers();

      fireEvent.click(clear!);
      // Before any timer has run.
      expect(applied()).toBe('');
      expect(box()).toHaveValue('');
      // Patients has no `from`; on notifications `status` is the view, which stays.
      expect(new URLSearchParams(search).has(name === 'patients' ? 'status' : 'from')).toBe(false);
      elapse();
      expect(applied()).toBe('');

      act(() => void navigate(-1));
      elapse();
      expect(box()).toHaveValue('zzzzzz');
      expect(applied()).toBe('zzzzzz');
    },
    CASE_TIMEOUT,
  );

  it(
    'does not apply an abandoned search over one that arrived by link',
    async () => {
      await renderPage(Page);
      await settle();
      holdTimers();

      act(() => type('zzz'));
      act(() => void navigate('/?q=bravo'));
      elapse();

      expect(box()).toHaveValue('bravo');
      expect(applied()).toBe('bravo');
    },
    CASE_TIMEOUT,
  );
});

describe('the search box on notifications', () => {
  it(
    'keeps the search when the tab is switched before it is applied',
    async () => {
      await renderPage(NotificationsPage);
      await settle();
      const [inbox, messages] = screen.getAllByRole('tab');
      holdTimers();

      act(() => type('zzz'));
      fireEvent.click(messages!);
      expect(new URLSearchParams(search).get('tab')).toBe('messages');
      elapse();
      expect(search).toBe('?tab=messages&q=zzz');

      fireEvent.click(inbox!);
      expect(box()).toHaveValue('zzz');
      expect(applied()).toBe('zzz');
    },
    CASE_TIMEOUT,
  );
});
