import { useLayoutEffect } from 'react';

import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { beforeAll, describe, expect, it } from 'vitest';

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

beforeAll(() => {
  const proto = window.HTMLDialogElement.prototype as unknown as Record<string, unknown>;
  proto['showModal'] ??= function showModal(this: HTMLDialogElement) {
    this.open = true;
  };
  proto['close'] ??= function close(this: HTMLDialogElement) {
    this.open = false;
  };
});

describe.each(PAGES)('the search box on %s', (_name, Page) => {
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
});
